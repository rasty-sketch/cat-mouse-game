use anchor_lang::{
    prelude::*,
    system_program::{transfer, Transfer},
};

use crate::{
    constants::{MATCH_SEED, VAULT_SEED},
    errors::CatMouseError,
    events::MatchClosedByRecoveryEvent,
    state::{CommitRevealPhase, MatchAccount, MatchLifecycle},
};

#[derive(Accounts)]
pub struct CancelMatch<'info> {
    #[account(
        mut,
        address = match_account.players[0] @ CatMouseError::UnauthorizedTurnSigner,
    )]
    pub creator: Signer<'info>,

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

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimTimeout<'info> {
    pub caller: Signer<'info>,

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

    /// CHECK: Verified against `match_account.players[1]` when match is active.
    #[account(mut)]
    pub opponent_wallet: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

/// Cancels an unmatched challenge before an opponent joins, returning 100% of stake (`UC-07`).
pub fn handle_cancel_match(ctx: Context<CancelMatch>) -> Result<()> {
    let m = &mut ctx.accounts.match_account;
    require!(!m.settled, CatMouseError::MatchAlreadyClosed);
    require!(
        m.lifecycle == MatchLifecycle::WaitingForOpponent,
        CatMouseError::MatchNotOpenForJoin
    );

    m.settled = true;
    m.lifecycle = MatchLifecycle::Cancelled;

    let match_key = m.key();
    let refund = ctx.accounts.vault.lamports();
    if refund > 0 {
        let signer_seeds: &[&[u8]] = &[VAULT_SEED, match_key.as_ref(), &[m.vault_bump]];
        transfer(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.key(),
                Transfer {
                    from: ctx.accounts.vault.to_account_info(),
                    to: ctx.accounts.creator.to_account_info(),
                },
                &[signer_seeds],
            ),
            refund,
        )?;
    }

    emit!(MatchClosedByRecoveryEvent {
        match_pubkey: match_key,
        reason: "cancelled_before_join".to_owned(),
        forfeited_winner: None,
        refunded_each_lamports: refund,
    });

    Ok(())
}

/// Closes an expired unmatched challenge or an inactive live match under deadline rules (`UC-08`).
/// Zero platform fee is charged on timeout closures.
pub fn handle_claim_timeout(ctx: Context<ClaimTimeout>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let m = &mut ctx.accounts.match_account;
    require!(!m.settled, CatMouseError::MatchAlreadyClosed);

    let caller_key = ctx.accounts.caller.key();
    require!(
        caller_key == m.players[0] || (m.players[1] != Pubkey::default() && caller_key == m.players[1]),
        CatMouseError::UnauthorizedTurnSigner
    );

    let match_key = m.key();
    let vault_bump = m.vault_bump;
    let signer_seeds: &[&[u8]] = &[VAULT_SEED, match_key.as_ref(), &[vault_bump]];
    let pot = ctx.accounts.vault.lamports();

    match m.lifecycle {
        MatchLifecycle::WaitingForOpponent => {
            require!(now > m.join_deadline, CatMouseError::DeadlineNotYetExpired);
            m.settled = true;
            m.lifecycle = MatchLifecycle::ClosedByTimeout;

            if pot > 0 {
                transfer(
                    CpiContext::new_with_signer(
                        ctx.accounts.system_program.key(),
                        Transfer {
                            from: ctx.accounts.vault.to_account_info(),
                            to: ctx.accounts.creator_wallet.to_account_info(),
                        },
                        &[signer_seeds],
                    ),
                    pot,
                )?;
            }

            emit!(MatchClosedByRecoveryEvent {
                match_pubkey: match_key,
                reason: "join_deadline_expired".to_owned(),
                forfeited_winner: None,
                refunded_each_lamports: pot,
            });
            Ok(())
        }
        MatchLifecycle::Active => {
            require!(now > m.turn_deadline, CatMouseError::DeadlineNotYetExpired);
            require_keys_eq!(
                ctx.accounts.opponent_wallet.key(),
                m.players[1],
                CatMouseError::InvalidPayoutAccount
            );

            let (seat0_acted, seat1_acted) = match m.phase {
                CommitRevealPhase::AwaitingLocks => (m.has_committed[0], m.has_committed[1]),
                CommitRevealPhase::AwaitingReveals => {
                    (m.revealed_plans[0].is_some(), m.revealed_plans[1].is_some())
                }
            };

            m.settled = true;
            m.lifecycle = MatchLifecycle::ClosedByTimeout;

            match (seat0_acted, seat1_acted) {
                (true, false) => {
                    if pot > 0 {
                        transfer(
                            CpiContext::new_with_signer(
                                ctx.accounts.system_program.key(),
                                Transfer {
                                    from: ctx.accounts.vault.to_account_info(),
                                    to: ctx.accounts.creator_wallet.to_account_info(),
                                },
                                &[signer_seeds],
                            ),
                            pot,
                        )?;
                    }
                    emit!(MatchClosedByRecoveryEvent {
                        match_pubkey: match_key,
                        reason: "forfeit_seat_1_missed_deadline".to_owned(),
                        forfeited_winner: Some(m.players[0]),
                        refunded_each_lamports: 0,
                    });
                }
                (false, true) => {
                    if pot > 0 {
                        transfer(
                            CpiContext::new_with_signer(
                                ctx.accounts.system_program.key(),
                                Transfer {
                                    from: ctx.accounts.vault.to_account_info(),
                                    to: ctx.accounts.opponent_wallet.to_account_info(),
                                },
                                &[signer_seeds],
                            ),
                            pot,
                        )?;
                    }
                    emit!(MatchClosedByRecoveryEvent {
                        match_pubkey: match_key,
                        reason: "forfeit_seat_0_missed_deadline".to_owned(),
                        forfeited_winner: Some(m.players[1]),
                        refunded_each_lamports: 0,
                    });
                }
                _ => {
                    // Neither player completed the step in time — refund both stakes equally.
                    let half = pot / 2;
                    let rem = pot.saturating_sub(half);
                    if half > 0 {
                        transfer(
                            CpiContext::new_with_signer(
                                ctx.accounts.system_program.key(),
                                Transfer {
                                    from: ctx.accounts.vault.to_account_info(),
                                    to: ctx.accounts.creator_wallet.to_account_info(),
                                },
                                &[signer_seeds],
                            ),
                            half,
                        )?;
                    }
                    if rem > 0 {
                        transfer(
                            CpiContext::new_with_signer(
                                ctx.accounts.system_program.key(),
                                Transfer {
                                    from: ctx.accounts.vault.to_account_info(),
                                    to: ctx.accounts.opponent_wallet.to_account_info(),
                                },
                                &[signer_seeds],
                            ),
                            rem,
                        )?;
                    }
                    emit!(MatchClosedByRecoveryEvent {
                        match_pubkey: match_key,
                        reason: "mutual_inactivity_refund".to_owned(),
                        forfeited_winner: None,
                        refunded_each_lamports: half,
                    });
                }
            }
            Ok(())
        }
        _ => Err(error!(CatMouseError::MatchAlreadyClosed)),
    }
}
