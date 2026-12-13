use anchor_lang::prelude::*;

pub const CONFIG_SEED: &[u8] = b"config";
pub const OUTFIT_CLAIM_SEED: &[u8] = b"outfit_claim";
pub const MATCH_SEED: &[u8] = b"match";
pub const VAULT_SEED: &[u8] = b"vault";

/// Maximum platform fee in basis points (`500` bps = `5.0%`). Prototype starts at `0` bps.
pub const MAX_FEE_BPS: u16 = 500;

/// Minimum non-zero wager (`0.001 SOL` = `1_000_000` lamports) so the 0-byte escrow vault PDA
/// always exceeds Solana's rent-exempt minimum while active.
pub const MIN_NON_ZERO_WAGER_LAMPORTS: u64 = 1_000_000;

pub const MIN_TIMEOUT_SECS: u32 = 15;
pub const MAX_TIMEOUT_SECS: u32 = 86_400; // 24 hours

/// Official Metaplex Core program ID (`CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d`).
pub const MPL_CORE_PROGRAM_ID: Pubkey = pubkey!("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");

/// Cosmetic starter outfit catalog (`style_id = 0` is Default Classic appearance).
pub const OUTFIT_NONE: u8 = 0;
pub const OUTFIT_CHEF_TOQUE: u8 = 1;
pub const OUTFIT_BANDIT_BANDANA: u8 = 2;
pub const OUTFIT_COZY_NIGHTCAP: u8 = 3;

/// Public metadata base URL (override at build time via `CAT_MOUSE_METADATA_BASE_URL`).
pub const DEFAULT_METADATA_BASE_URL: &str = match option_env!("CAT_MOUSE_METADATA_BASE_URL") {
    Some(url) => url,
    None => "https://rasty-sketch.github.io/cat-mouse-game/metadata",
};

pub fn starter_outfit_metadata(style_id: u8) -> Option<(&'static str, String)> {
    let (name, file) = match style_id {
        OUTFIT_CHEF_TOQUE => ("Kitchen Tabletop: Chef Toque", "chef-toque.json"),
        OUTFIT_BANDIT_BANDANA => ("Kitchen Tabletop: Bandit Bandana", "bandit-bandana.json"),
        OUTFIT_COZY_NIGHTCAP => ("Kitchen Tabletop: Cozy Nightcap", "cozy-nightcap.json"),
        _ => return None,
    };
    let base = DEFAULT_METADATA_BASE_URL.trim_end_matches('/');
    Some((name, format!("{base}/{file}")))
}
