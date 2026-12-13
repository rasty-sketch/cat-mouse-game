use anchor_lang::prelude::*;

use crate::{
    constants::{starter_outfit_metadata, CONFIG_SEED, OUTFIT_CLAIM_SEED},
    cpi::mpl_core::mint_collection_outfit_asset,
    errors::CatMouseError,
    events::OutfitClaimedEvent,
    state::{GlobalConfig, OutfitClaimReceipt},
};

#[derive(Accounts)]
pub struct ClaimStarterOutfit<'info> {
    #[account(mut)]
    pub player: Signer<'info>,

    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
    )]
    pub config: Account<'info, GlobalConfig>,

    #[account(
        init,
        payer = player,
        space = 8 + OutfitClaimReceipt::INIT_SPACE,
        seeds = [OUTFIT_CLAIM_SEED, player.key().as_ref()],
        bump,
    )]
    pub claim_receipt: Account<'info, OutfitClaimReceipt>,

    /// Fresh asset keypair for the player's new `mpl-core` cosmetic outfit NFT.
    #[account(mut)]
    pub outfit_asset: Signer<'info>,

    /// CHECK: Verified against `config.outfit_collection`.
    #[account(
        mut,
        address = config.outfit_collection,
    )]
    pub outfit_collection: UncheckedAccount<'info>,

    /// CHECK: Verified against `MPL_CORE_PROGRAM_ID` inside CPI helper.
    pub mpl_core_program: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn handle_claim_starter_outfit(ctx: Context<ClaimStarterOutfit>, style_id: u8) -> Result<()> {
    let (name, uri) =
        starter_outfit_metadata(style_id).ok_or_else(|| error!(CatMouseError::InvalidOutfitStyle))?;

    let bump = ctx.accounts.config.bump;
    let signer_seeds: &[&[u8]] = &[CONFIG_SEED, &[bump]];

    mint_collection_outfit_asset(
        &ctx.accounts.mpl_core_program.to_account_info(),
        &ctx.accounts.outfit_asset.to_account_info(),
        &ctx.accounts.outfit_collection.to_account_info(),
        &ctx.accounts.config.to_account_info(),
        &ctx.accounts.player.to_account_info(),
        &ctx.accounts.player.to_account_info(),
        &ctx.accounts.system_program.to_account_info(),
        signer_seeds,
        name,
        &uri,
    )?;

    let clock = Clock::get()?;
    let receipt = &mut ctx.accounts.claim_receipt;
    receipt.player = ctx.accounts.player.key();
    receipt.asset = ctx.accounts.outfit_asset.key();
    receipt.style_id = style_id;
    receipt.claimed_at = clock.unix_timestamp;
    receipt.bump = ctx.bumps.claim_receipt;

    emit!(OutfitClaimedEvent {
        player: receipt.player,
        asset: receipt.asset,
        style_id,
    });

    Ok(())
}
