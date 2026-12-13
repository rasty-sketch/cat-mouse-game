use anchor_lang::prelude::*;

/// Global protocol configuration published by the administrator (`UC-01`).
/// Active matches snapshot fee and timeout values on creation so later updates
/// never mutate terms agreed to by players already in a match.
#[account]
#[derive(InitSpace)]
pub struct GlobalConfig {
    pub admin: Pubkey,
    pub treasury: Pubkey,
    pub outfit_collection: Pubkey,
    pub fee_bps: u16,
    pub default_join_timeout_secs: u32,
    pub default_turn_timeout_secs: u32,
    pub paused: bool,
    pub bump: u8,
}
