use anchor_lang::prelude::*;

/// One-per-wallet starter outfit claim receipt PDA (`UC-02`).
#[account]
#[derive(InitSpace)]
pub struct OutfitClaimReceipt {
    pub player: Pubkey,
    pub asset: Pubkey,
    pub style_id: u8,
    pub claimed_at: i64,
    pub bump: u8,
}
