use anchor_lang::{
    prelude::*,
    system_program::{transfer, Transfer},
};
use cat_mouse_engine::{
    compute_turn_commitment, derive_spin_byte, validate_turn_plan, MatchOutcome, TurnPlan,
};

use crate::{
    constants::{MATCH_SEED, VAULT_SEED},
    errors::CatMouseError,
    events::{MatchSettledEvent, MoveLockedEvent, TurnResolvedEvent},
    state::{CommitRevealPhase, MatchAccount, MatchLifecycle},
};

#[derive(Accounts)]
pub struct LockTurn<'info> {
    /// Either the seat's player wallet OR its authorized match session key.
    pub signer: Signer<'info>,

    #[account(
        mut,
        seeds = [MATCH_SEED, match_account.players[0].as_ref(), &match_account.match_id.to_le_bytes()],
        bump = match_account.bump,
    )]
    pub match_account: Box<Account<'info, MatchAccount>>,
}

#[derive(Accounts)]
pub struct BatchLockTurns<'info> {
    /// Coordinator (or either player) paying the base network fee for the shared batch tx.
    #[account(mut)]
    pub fee_payer: Signer<'info>,

    pub seat_zero_signer: Signer<'info>,
    pub seat_one_signer: Signer<'info>,

    #[account(
        mut,
        seeds = [MATCH_SEED, match_account.players[0].as_ref(), &match_account.match_id.to_le_bytes()],
        bump = match_account.bump,
    )]
    pub match_account: Box<Account<'info, MatchAccount>>,
}

#[derive(Accounts)]
pub struct RevealTurn<'info> {
    pub signer: Signer<'info>,

    #[account(
        mut,
        seeds = [MATCH_SEED, match_account.players[0].as_ref(), &match_account.match_id.to_le_bytes()],
        bump = match_account.bump,
    )]
    pub match_account: Box<Account<'info, MatchAccount>>,

    #[account(
        mut,
        seeds = [VAULT_SEED, match_account.key().as_ref()],
        bump = match_account.vault_bump,
    )]
    pub vault: SystemAccount<'info>,

    /// CHECK: Verified against `match_account.players[0]`.
    #[account(mut, address = match_account.players[0] @ CatMouseError::InvalidPayoutAccount)]
    pub creator_wallet: UncheckedAccount<'info>,

    /// CHECK: Verified against `match_account.players[1]`.
    #[account(mut, address = match_account.players[1] @ CatMouseError::InvalidPayoutAccount)]
    pub opponent_wallet: UncheckedAccount<'info>,

    /// CHECK: Verified against `match_account.treasury_snapshot`.
    #[account(mut, address = match_account.treasury_snapshot @ CatMouseError::InvalidPayoutAccount)]
    pub treasury: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct BatchRevealTurns<'info> {
    #[account(mut)]
    pub fee_payer: Signer<'info>,

    pub seat_zero_signer: Signer<'info>,
    pub seat_one_signer: Signer<'info>,

    #[account(
        mut,
        seeds = [MATCH_SEED, match_account.players[0].as_ref(), &match_account.match_id.to_le_bytes()],
        bump = match_account.bump,
    )]
    pub match_account: Box<Account<'info, MatchAccount>>,

    #[account(
        mut,
        seeds = [VAULT_SEED, match_account.key().as_ref()],
        bump = match_account.vault_bump,
    )]
    pub vault: SystemAccount<'info>,

    /// CHECK: Verified against `match_account.players[0]`.
    #[account(mut, address = match_account.players[0] @ CatMouseError::InvalidPayoutAccount)]
    pub creator_wallet: UncheckedAccount<'info>,

    /// CHECK: Verified against `match_account.players[1]`.
    #[account(mut, address = match_account.players[1] @ CatMouseError::InvalidPayoutAccount)]
    pub opponent_wallet: UncheckedAccount<'info>,

    /// CHECK: Verified against `match_account.treasury_snapshot`.
    #[account(mut, address = match_account.treasury_snapshot @ CatMouseError::InvalidPayoutAccount)]
    pub treasury: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handle_lock_turn(ctx: Context<LockTurn>, seat: u8, commitment: [u8; 32]) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let m = &mut ctx.accounts.match_account;

    require!(m.lifecycle == MatchLifecycle::Active && !m.settled, CatMouseError::MatchNotActive);
    require!(m.phase == CommitRevealPhase::AwaitingLocks, CatMouseError::NotAwaitingLocks);

    let seat_idx = usize::from(seat);
    require!(seat_idx < 2, CatMouseError::InvalidSeat);
    require!(
        m.verify_seat_gameplay_signer(seat_idx, ctx.accounts.signer.key(), now),
        CatMouseError::UnauthorizedTurnSigner
    );
    require!(!m.has_committed[seat_idx], CatMouseError::AlreadyCommittedThisTurn);

    m.commits[seat_idx] = commitment;
    m.has_committed[seat_idx] = true;

    let both_locked = m.has_committed[0] && m.has_committed[1];
    if both_locked {
        m.phase = CommitRevealPhase::AwaitingReveals;
        m.turn_deadline = now.saturating_add(i64::from(m.turn_timeout_secs));
    }

    emit!(MoveLockedEvent {
        match_pubkey: m.key(),
        round_number: m.engine.round_number,
        turn_number: m.engine.round.turn_number,
        seat,
        both_locked,
    });

    Ok(())
}

pub fn handle_batch_lock_turns(
    ctx: Context<BatchLockTurns>,
    commitment_zero: [u8; 32],
    commitment_one: [u8; 32],
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let m = &mut ctx.accounts.match_account;

    require!(m.lifecycle == MatchLifecycle::Active && !m.settled, CatMouseError::MatchNotActive);
    require!(m.phase == CommitRevealPhase::AwaitingLocks, CatMouseError::NotAwaitingLocks);
    require!(
        m.verify_seat_gameplay_signer(0, ctx.accounts.seat_zero_signer.key(), now),
        CatMouseError::UnauthorizedTurnSigner
    );
    require!(
        m.verify_seat_gameplay_signer(1, ctx.accounts.seat_one_signer.key(), now),
        CatMouseError::UnauthorizedTurnSigner
    );

    if !m.has_committed[0] {
        m.commits[0] = commitment_zero;
        m.has_committed[0] = true;
    } else {
        require!(m.commits[0] == commitment_zero, CatMouseError::AlreadyCommittedThisTurn);
    }

    if !m.has_committed[1] {
        m.commits[1] = commitment_one;
        m.has_committed[1] = true;
    } else {
        require!(m.commits[1] == commitment_one, CatMouseError::AlreadyCommittedThisTurn);
    }

    m.phase = CommitRevealPhase::AwaitingReveals;
    m.turn_deadline = now.saturating_add(i64::from(m.turn_timeout_secs));

    emit!(MoveLockedEvent {
        match_pubkey: m.key(),
        round_number: m.engine.round_number,
        turn_number: m.engine.round.turn_number,
        seat: 2, // Indicates batched lock across both seats
        both_locked: true,
    });

    Ok(())
}

fn verify_and_record_reveal(
    m: &mut MatchAccount,
    match_key: Pubkey,
    seat: u8,
    plan: TurnPlan,
    salt: [u8; 32],
) -> Result<()> {
    let seat_idx = usize::from(seat);
    require!(m.revealed_plans[seat_idx].is_none(), CatMouseError::AlreadyRevealedThisTurn);

    let expected_hash = compute_turn_commitment(
        &match_key.to_bytes(),
        m.engine.round_number,
        m.engine.round.turn_number,
        seat,
        &plan,
        &salt,
    );
    require!(expected_hash == m.commits[seat_idx], CatMouseError::CommitmentMismatch);

    let role = m.engine.role_for_seat(seat);
    validate_turn_plan(&m.engine.round, &m.ruleset, role, &plan)
        .map_err(|_| error!(CatMouseError::IllegalTurnPlan))?;

    m.revealed_plans[seat_idx] = Some(plan);
    m.revealed_salts[seat_idx] = salt;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn resolve_if_both_revealed<'info>(
    m: &mut Account<'info, MatchAccount>,
    vault: &AccountInfo<'info>,
    creator_wallet: &AccountInfo<'info>,
    opponent_wallet: &AccountInfo<'info>,
    treasury: &AccountInfo<'info>,
    system_program: &AccountInfo<'info>,
    now: i64,
) -> Result<()> {
    let (Some(plan0), Some(plan1)) = (m.revealed_plans[0].clone(), m.revealed_plans[1].clone())
    else {
        return Ok(());
    };

    let match_key = m.key();
    let spin_seed_byte = derive_spin_byte(
        &match_key.to_bytes(),
        m.engine.round_number,
        m.engine.round.turn_number,
        &m.revealed_salts[0],
        &m.revealed_salts[1],
    );
    let ruleset = m.ruleset;
    let turn_result = m
        .engine
        .play_turn(&ruleset, &plan0, &plan1, spin_seed_byte)
        .map_err(|_| error!(CatMouseError::IllegalTurnPlan))?;

    emit!(TurnResolvedEvent {
        match_pubkey: match_key,
        completed_round_number: turn_result.completed_round_number,
        resolved_turn: turn_result.turn_resolution.resolved_turn,
        round_status: turn_result.turn_resolution.round_status,
        round_transitioned_to_two: turn_result.round_transitioned_to_two,
        match_outcome: turn_result.match_outcome,
        cat_scores_by_seat: m.engine.cat_scores_by_seat,
        replay_events: turn_result.turn_resolution.events,
    });

    if turn_result.match_outcome == MatchOutcome::InProgress {
        m.reset_turn_commit_reveal(now);
        return Ok(());
    }

    // Match concluded — settle pot automatically inside this final reveal (`UC-06`, `RT-07`)!
    require!(!m.settled, CatMouseError::MatchAlreadyClosed);
    m.settled = true;
    m.lifecycle = MatchLifecycle::Settled;

    let mut winner_pubkey: Option<Pubkey> = None;
    let mut winner_payout: u64 = 0;
    let mut fee_lamports: u64 = 0;

    let pot = vault.lamports();
    if pot > 0 {
        let vault_bump = m.vault_bump;
        let signer_seeds: &[&[u8]] = &[VAULT_SEED, match_key.as_ref(), &[vault_bump]];

        match turn_result.match_outcome {
            MatchOutcome::Winner { winning_seat } => {
                fee_lamports = u64::try_from(
                    u128::from(pot)
                        .saturating_mul(u128::from(m.fee_bps_snapshot))
                        / 10_000u128,
                )
                .unwrap_or(0);
                winner_payout = pot.saturating_sub(fee_lamports);

                let dest = if winning_seat == 0 {
                    winner_pubkey = Some(m.players[0]);
                    creator_wallet
                } else {
                    winner_pubkey = Some(m.players[1]);
                    opponent_wallet
                };

                if winner_payout > 0 {
                    transfer(
                        CpiContext::new_with_signer(
                            system_program.key(),
                            Transfer {
                                from: vault.clone(),
                                to: dest.clone(),
                            },
                            &[signer_seeds],
                        ),
                        winner_payout,
                    )?;
                }
                if fee_lamports > 0 {
                    transfer(
                        CpiContext::new_with_signer(
                            system_program.key(),
                            Transfer {
                                from: vault.clone(),
                                to: treasury.clone(),
                            },
                            &[signer_seeds],
                        ),
                        fee_lamports,
                    )?;
                }
            }
            MatchOutcome::Draw => {
                // Draws refund both stakes equally with zero platform fee (`LOI-ready.md`).
                let half = pot / 2;
                let rem = pot.saturating_sub(half);
                if half > 0 {
                    transfer(
                        CpiContext::new_with_signer(
                            system_program.key(),
                            Transfer {
                                from: vault.clone(),
                                to: creator_wallet.clone(),
                            },
                            &[signer_seeds],
                        ),
                        half,
                    )?;
                }
                if rem > 0 {
                    transfer(
                        CpiContext::new_with_signer(
                            system_program.key(),
                            Transfer {
                                from: vault.clone(),
                                to: opponent_wallet.clone(),
                            },
                            &[signer_seeds],
                        ),
                        rem,
                    )?;
                }
            }
            MatchOutcome::InProgress => {}
        }
    } else if let MatchOutcome::Winner { winning_seat } = turn_result.match_outcome {
        winner_pubkey = Some(m.players[usize::from(winning_seat)]);
    }

    emit!(MatchSettledEvent {
        match_pubkey: match_key,
        outcome: turn_result.match_outcome,
        winner: winner_pubkey,
        winner_payout_lamports: winner_payout,
        fee_lamports,
    });

    Ok(())
}

pub fn handle_reveal_turn(
    ctx: Context<RevealTurn>,
    seat: u8,
    plan: TurnPlan,
    salt: [u8; 32],
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let match_key = ctx.accounts.match_account.key();
    let m = &mut ctx.accounts.match_account;

    require!(m.lifecycle == MatchLifecycle::Active && !m.settled, CatMouseError::MatchNotActive);
    require!(
        m.phase == CommitRevealPhase::AwaitingReveals && m.has_committed[0] && m.has_committed[1],
        CatMouseError::BothLocksRequiredBeforeReveal
    );

    let seat_idx = usize::from(seat);
    require!(seat_idx < 2, CatMouseError::InvalidSeat);
    require!(
        m.verify_seat_gameplay_signer(seat_idx, ctx.accounts.signer.key(), now),
        CatMouseError::UnauthorizedTurnSigner
    );

    verify_and_record_reveal(m, match_key, seat, plan, salt)?;

    resolve_if_both_revealed(
        m,
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.creator_wallet.to_account_info(),
        &ctx.accounts.opponent_wallet.to_account_info(),
        &ctx.accounts.treasury.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        now,
    )
}

pub fn handle_batch_reveal_turns(
    ctx: Context<BatchRevealTurns>,
    plan_zero: TurnPlan,
    salt_zero: [u8; 32],
    plan_one: TurnPlan,
    salt_one: [u8; 32],
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let match_key = ctx.accounts.match_account.key();
    let m = &mut ctx.accounts.match_account;

    require!(m.lifecycle == MatchLifecycle::Active && !m.settled, CatMouseError::MatchNotActive);
    require!(
        m.phase == CommitRevealPhase::AwaitingReveals && m.has_committed[0] && m.has_committed[1],
        CatMouseError::BothLocksRequiredBeforeReveal
    );
    require!(
        m.verify_seat_gameplay_signer(0, ctx.accounts.seat_zero_signer.key(), now),
        CatMouseError::UnauthorizedTurnSigner
    );
    require!(
        m.verify_seat_gameplay_signer(1, ctx.accounts.seat_one_signer.key(), now),
        CatMouseError::UnauthorizedTurnSigner
    );

    if m.revealed_plans[0].is_none() {
        verify_and_record_reveal(m, match_key, 0, plan_zero, salt_zero)?;
    }
    if m.revealed_plans[1].is_none() {
        verify_and_record_reveal(m, match_key, 1, plan_one, salt_one)?;
    }

    resolve_if_both_revealed(
        m,
        &ctx.accounts.vault.to_account_info(),
        &ctx.accounts.creator_wallet.to_account_info(),
        &ctx.accounts.opponent_wallet.to_account_info(),
        &ctx.accounts.treasury.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        now,
    )
}
