use sha2::{Digest, Sha256};

use crate::action::TurnPlan;

pub const COMMITMENT_DOMAIN: &[u8] = b"CAT_MOUSE_TURN_COMMIT_V1";
pub const SPIN_ENTROPY_DOMAIN: &[u8] = b"CAT_MOUSE_KITCHEN_SPIN_V1";
pub const SPAWN_ENTROPY_DOMAIN: &[u8] = b"CAT_MOUSE_SPAWN_SEED_V1";

/// Computes the canonical 32-byte SHA-256 commitment hash for a player's `TurnPlan`.
pub fn compute_turn_commitment(
    match_pubkey: &[u8; 32],
    round_number: u8,
    turn_number: u8,
    seat: u8,
    plan: &TurnPlan,
    salt: &[u8; 32],
) -> [u8; 32] {
    let plan_bytes = borsh::to_vec(plan).expect("TurnPlan serialization is infallible");

    let mut hasher = Sha256::new();
    hasher.update(COMMITMENT_DOMAIN);
    hasher.update(match_pubkey);
    hasher.update([round_number, turn_number, seat]);
    hasher.update(&plan_bytes);
    hasher.update(salt);

    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

/// Derives provably fair, un-manipulable randomness for the Cat's Kitchen Spin wheel
/// from both players' secretly committed 32-byte turn salts!
pub fn derive_spin_byte(
    match_pubkey: &[u8; 32],
    round_number: u8,
    turn_number: u8,
    salt_zero: &[u8; 32],
    salt_one: &[u8; 32],
) -> u8 {
    let mut hasher = Sha256::new();
    hasher.update(SPIN_ENTROPY_DOMAIN);
    hasher.update(match_pubkey);
    hasher.update([round_number, turn_number]);
    hasher.update(salt_zero);
    hasher.update(salt_one);
    let digest = hasher.finalize();
    digest[0]
}

/// Derives a 64-bit random spawn seed so Cat & Mouse spawn unpredictably on any valid tile pair.
pub fn derive_spawn_seed(
    match_pubkey: &[u8; 32],
    round_number: u8,
    extra_entropy: &[u8],
) -> u64 {
    let mut hasher = Sha256::new();
    hasher.update(SPAWN_ENTROPY_DOMAIN);
    hasher.update(match_pubkey);
    hasher.update([round_number]);
    hasher.update(extra_entropy);
    let digest = hasher.finalize();
    let mut bytes = [0u8; 8];
    bytes.copy_from_slice(&digest[..8]);
    u64::from_le_bytes(bytes)
}
