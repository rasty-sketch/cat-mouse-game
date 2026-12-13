use anchor_lang::prelude::*;

use crate::{
    constants::{CONFIG_SEED, MAX_FEE_BPS, MAX_TIMEOUT_SECS, MIN_TIMEOUT_SECS},
    cpi::mpl_core::create_outfit_collection,
    errors::CatMouseError,
    events::ConfigUpdatedEvent,
    state::GlobalConfig,
};

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct InitializeConfigArgs {
    pub fee_bps: u16,
    pub default_join_timeout_secs: u32,
    pub default_turn_timeout_secs: u32,
    pub collection_name: String,
    pub collection_uri: String,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct UpdateConfigArgs {
    pub treasury: Pubkey,
    pub fee_bps: u16,
    pub default_join_timeout_secs: u32,
    pub default_turn_timeout_secs: u32,
    pub paused: bool,
}

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    /// CHECK: Treasury account that receives future disclosed platform fees.
    pub treasury: UncheckedAccount<'info>,

    #[account(
        init,
        payer = admin,
        space = 8 + GlobalConfig::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    /// New Metaplex Core Collection keypair for game cosmetic outfits.
    #[account(mut)]
    pub outfit_collection: Signer<'info>,

    /// CHECK: Verified against `MPL_CORE_PROGRAM_ID` inside CPI helper.
    pub mpl_core_program: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,

    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin,
    )]
    pub config: Account<'info, GlobalConfig>,
}

fn validate_config_params(fee_bps: u16, join_timeout: u32, turn_timeout: u32) -> Result<()> {
    require!(fee_bps <= MAX_FEE_BPS, CatMouseError::FeeTooHigh);
    require!(
        (MIN_TIMEOUT_SECS..=MAX_TIMEOUT_SECS).contains(&join_timeout)
            && (MIN_TIMEOUT_SECS..=MAX_TIMEOUT_SECS).contains(&turn_timeout),
        CatMouseError::InvalidTimeoutBounds
    );
    Ok(())
}

pub fn handle_initialize_config(
    ctx: Context<InitializeConfig>,
    args: InitializeConfigArgs,
) -> Result<()> {
    validate_config_params(
        args.fee_bps,
        args.default_join_timeout_secs,
        args.default_turn_timeout_secs,
    )?;

    create_outfit_collection(
        &ctx.accounts.mpl_core_program.to_account_info(),
        &ctx.accounts.outfit_collection.to_account_info(),
        &ctx.accounts.config.to_account_info(),
        &ctx.accounts.admin.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        &args.collection_name,
        &args.collection_uri,
    )?;

    let config = &mut ctx.accounts.config;
    config.admin = ctx.accounts.admin.key();
    config.treasury = ctx.accounts.treasury.key();
    config.outfit_collection = ctx.accounts.outfit_collection.key();
    config.fee_bps = args.fee_bps;
    config.default_join_timeout_secs = args.default_join_timeout_secs;
    config.default_turn_timeout_secs = args.default_turn_timeout_secs;
    config.paused = false;
    config.bump = ctx.bumps.config;

    emit!(ConfigUpdatedEvent {
        admin: config.admin,
        treasury: config.treasury,
        outfit_collection: config.outfit_collection,
        fee_bps: config.fee_bps,
        paused: config.paused,
    });

    Ok(())
}

pub fn handle_update_config(ctx: Context<UpdateConfig>, args: UpdateConfigArgs) -> Result<()> {
    validate_config_params(
        args.fee_bps,
        args.default_join_timeout_secs,
        args.default_turn_timeout_secs,
    )?;

    let config = &mut ctx.accounts.config;
    config.treasury = args.treasury;
    config.fee_bps = args.fee_bps;
    config.default_join_timeout_secs = args.default_join_timeout_secs;
    config.default_turn_timeout_secs = args.default_turn_timeout_secs;
    config.paused = args.paused;

    emit!(ConfigUpdatedEvent {
        admin: config.admin,
        treasury: config.treasury,
        outfit_collection: config.outfit_collection,
        fee_bps: config.fee_bps,
        paused: config.paused,
    });

    Ok(())
}
