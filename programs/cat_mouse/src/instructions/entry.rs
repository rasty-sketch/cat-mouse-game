use anchor_lang::{
    prelude::*,
    system_program::{transfer, Transfer},
};
use cat_mouse_engine::{derive_spawn_seed, EngineMatchState, GameModePreset, Ruleset};

use crate::{
    constants::{
        starter_outfit_metadata, CONFIG_SEED, MATCH_SEED, MIN_NON_ZERO_WAGER_LAMPORTS, OUTFIT_NONE,
        VAULT_SEED,
    },
    cpi::mpl_core::verify_player_owns_collection_outfit,
    errors::CatMouseError,
    events::{MatchCreatedEvent, MatchStartedEvent},
    state::{CommitRevealPhase, GlobalConfig, MatchAccount, MatchLifecycle, SessionAuth},
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct CreateMatchArgs {
    pub match_id: u64,
    pub wager_lamports: u64,
    pub ruleset: Ruleset,
    pub session_key: Pubkey,
    pub session_expires_at: i64,
    pub equipped_outfit: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct JoinMatchArgs {
    pub session_key: Pubkey,
    pub session_expires_at: i64,
    pub equipped_outfit: u8,
}

#[derive(Accounts)]
#[instruction(args: CreateMatchArgs)]
pub struct CreateMatch<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,

    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Box<Account<'info, GlobalConfig>>,

    #[account(
        init,
        payer = creator,
        space = 8 + MatchAccount::INIT_SPACE,
        seeds = [MATCH_SEED, creator.key().as_ref(), &args.match_id.to_le_bytes()],
        bump,
    )]
    pub match_account: Box<Account<'info, MatchAccount>>,

    /// System-owned 0-byte escrow vault PDA holding player wagers cleanly separate from data rent.
    #[account(
        mut,
        seeds = [VAULT_SEED, match_account.key().as_ref()],
        bump,
    )]
    pub vault: SystemAccount<'info>,

    /// Optional `mpl-core` cosmetic asset account when `equipped_outfit != 0`.
    /// CHECK: Verified via `verify_player_owns_collection_outfit` when equipped.
    pub outfit_asset: Option<UncheckedAccount<'info>>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct JoinMatch<'info> {
    #[account(mut)]
    pub opponent: Signer<'info>,

    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Box<Account<'info, GlobalConfig>>,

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

    /// CHECK: Verified via `verify_player_owns_collection_outfit` when equipped.
    pub outfit_asset: Option<UncheckedAccount<'info>>,

    pub system_program: Program<'info, System>,
}

fn validate_optional_outfit(
    style_id: u8,
    asset: &Option<UncheckedAccount>,
    player: Pubkey,
    collection: Pubkey,
) -> Result<()> {
    if style_id == OUTFIT_NONE {
        return Ok(());
    }
    let (expected_name, _) = starter_outfit_metadata(style_id)
        .ok_or_else(|| error!(CatMouseError::InvalidOutfitOwnership))?;
    let asset_acc = asset
        .as_ref()
        .ok_or_else(|| error!(CatMouseError::InvalidOutfitOwnership))?;
    verify_player_owns_collection_outfit(
        &asset_acc.to_account_info(),
        player,
        collection,
        expected_name,
    )
}

fn validate_session_auth(session_key: Pubkey, expires_at: i64, now: i64) -> Result<SessionAuth> {
    if session_key != Pubkey::default() {
        require!(expires_at > now, CatMouseError::ExpiredSessionKey);
    }
    Ok(SessionAuth {
        key: session_key,
        expires_at,
    })
}

pub fn handle_create_match(ctx: Context<CreateMatch>, args: CreateMatchArgs) -> Result<()> {
    let config = &ctx.accounts.config;
    require!(!config.paused, CatMouseError::ProgramPaused);

    if args.wager_lamports > 0 {
        require!(
            args.wager_lamports >= MIN_NON_ZERO_WAGER_LAMPORTS,
            CatMouseError::WagerBelowMinimum
        );
    }

    let engine =
        EngineMatchState::new(&args.ruleset).map_err(|_| error!(CatMouseError::InvalidRuleset))?;

    let now = Clock::get()?.unix_timestamp;
    let creator_session =
        validate_session_auth(args.session_key, args.session_expires_at, now)?;
    validate_optional_outfit(
        args.equipped_outfit,
        &ctx.accounts.outfit_asset,
        ctx.accounts.creator.key(),
        config.outfit_collection,
    )?;

    if args.wager_lamports > 0 {
        transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                Transfer {
                    from: ctx.accounts.creator.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                },
            ),
            args.wager_lamports,
        )?;
    }

    let join_deadline = now.saturating_add(i64::from(config.default_join_timeout_secs));
    let match_key = ctx.accounts.match_account.key();

    let m = &mut ctx.accounts.match_account;
    m.match_id = args.match_id;
    m.lifecycle = MatchLifecycle::WaitingForOpponent;
    m.phase = CommitRevealPhase::AwaitingLocks;
    m.players = [ctx.accounts.creator.key(), Pubkey::default()];
    m.session_keys = [creator_session, SessionAuth::default()];
    m.equipped_outfits = [args.equipped_outfit, OUTFIT_NONE];
    m.wager_lamports = args.wager_lamports;
    m.fee_bps_snapshot = config.fee_bps;
    m.treasury_snapshot = config.treasury;
    m.turn_timeout_secs = config.default_turn_timeout_secs;
    m.join_deadline = join_deadline;
    m.turn_deadline = 0;
    m.commits = [[0u8; 32]; 2];
    m.has_committed = [false; 2];
    m.revealed_plans = [None, None];
    m.revealed_salts = [[0u8; 32]; 2];
    m.ruleset = args.ruleset;
    m.engine = engine;
    m.settled = false;
    m.bump = ctx.bumps.match_account;
    m.vault_bump = ctx.bumps.vault;

    emit!(MatchCreatedEvent {
        match_pubkey: match_key,
        creator: ctx.accounts.creator.key(),
        match_id: args.match_id,
        wager_lamports: args.wager_lamports,
        join_deadline,
        ruleset: args.ruleset,
    });

    Ok(())
}

pub fn handle_join_match(ctx: Context<JoinMatch>, args: JoinMatchArgs) -> Result<()> {
    let clock = Clock::get()?;
    let now = clock.unix_timestamp;
    let match_key = ctx.accounts.match_account.key();
    let m = &mut ctx.accounts.match_account;

    require!(
        m.lifecycle == MatchLifecycle::WaitingForOpponent && !m.settled,
        CatMouseError::MatchNotOpenForJoin
    );
    require_keys_neq!(
        ctx.accounts.opponent.key(),
        m.players[0],
        CatMouseError::CannotPlayAgainstSelf
    );
    require!(now <= m.join_deadline, CatMouseError::JoinDeadlineExpired);

    let opponent_session =
        validate_session_auth(args.session_key, args.session_expires_at, now)?;
    validate_optional_outfit(
        args.equipped_outfit,
        &ctx.accounts.outfit_asset,
        ctx.accounts.opponent.key(),
        ctx.accounts.config.outfit_collection,
    )?;

    if m.wager_lamports > 0 {
        transfer(
            CpiContext::new(
                ctx.accounts.system_program.key(),
                Transfer {
                    from: ctx.accounts.opponent.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                },
            ),
            m.wager_lamports,
        )?;
    }

    m.players[1] = ctx.accounts.opponent.key();
    m.session_keys[1] = opponent_session;
    m.equipped_outfits[1] = args.equipped_outfit;

    // Randomize Round 1 spawn positions on join (so neither player can pre-pick corners or rig spawns!)
    if m.ruleset.preset != GameModePreset::Custom {
        let mut entropy = Vec::with_capacity(80);
        entropy.extend_from_slice(&m.players[0].to_bytes());
        entropy.extend_from_slice(&m.players[1].to_bytes());
        entropy.extend_from_slice(&clock.slot.to_le_bytes());
        entropy.extend_from_slice(&now.to_le_bytes());
        let seed = derive_spawn_seed(&match_key.to_bytes(), 1, &entropy);
        m.ruleset = m.ruleset.with_randomized_spawns(seed);
        m.engine = EngineMatchState::new(&m.ruleset)
            .map_err(|_| error!(CatMouseError::InvalidRuleset))?;
    }

    m.lifecycle = MatchLifecycle::Active;
    m.reset_turn_commit_reveal(now);

    emit!(MatchStartedEvent {
        match_pubkey: match_key,
        creator: m.players[0],
        opponent: m.players[1],
        wager_lamports: m.wager_lamports,
        turn_deadline: m.turn_deadline,
    });

    Ok(())
}
