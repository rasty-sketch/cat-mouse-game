use anchor_lang::prelude::*;
use cat_mouse_engine::{EngineMatchState, Ruleset, TurnPlan};

/// Match-scoped session key delegated during `create_match` or `join_match`.
/// Authorized ONLY to sign `lock` and `reveal` turns for this single match until `expires_at`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq, InitSpace)]
pub struct SessionAuth {
    pub key: Pubkey,
    pub expires_at: i64,
}

impl SessionAuth {
    pub fn is_valid_signer(&self, signer: Pubkey, now: i64) -> bool {
        self.key != Pubkey::default() && self.key == signer && now <= self.expires_at
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum MatchLifecycle {
    WaitingForOpponent,
    Active,
    Settled,
    Cancelled,
    ClosedByTimeout,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq, InitSpace)]
pub enum CommitRevealPhase {
    AwaitingLocks,
    AwaitingReveals,
}

/// Authoritative on-chain state for a single 2-player Cat & Mouse match (`UC-03`–`UC-08`).
#[account]
#[derive(InitSpace)]
pub struct MatchAccount {
    pub match_id: u64,
    pub lifecycle: MatchLifecycle,
    pub phase: CommitRevealPhase,

    /// `[creator (seat 0), opponent (seat 1)]`
    pub players: [Pubkey; 2],
    pub session_keys: [SessionAuth; 2],
    pub equipped_outfits: [u8; 2],

    /// Snapshotted financial & deadline terms (`UC-01` immutability guarantee)
    pub wager_lamports: u64,
    pub fee_bps_snapshot: u16,
    pub treasury_snapshot: Pubkey,
    pub turn_timeout_secs: u32,
    pub join_deadline: i64,
    pub turn_deadline: i64,

    /// Commit-reveal slots for the active turn
    pub commits: [[u8; 32]; 2],
    pub has_committed: [bool; 2],
    pub revealed_plans: [Option<TurnPlan>; 2],
    pub revealed_salts: [[u8; 32]; 2],

    /// Snapshotted ruleset + live pure-Rust engine match state
    pub ruleset: Ruleset,
    pub engine: EngineMatchState,

    pub settled: bool,
    pub bump: u8,
    pub vault_bump: u8,
}

impl MatchAccount {
    /// Checks whether `signer` is authorized to submit gameplay actions for `seat` (`0` or `1`).
    /// Both the seat's main wallet AND its non-expired match session key are accepted.
    pub fn verify_seat_gameplay_signer(&self, seat: usize, signer: Pubkey, now: i64) -> bool {
        if seat >= 2 {
            return false;
        }
        self.players[seat] == signer || self.session_keys[seat].is_valid_signer(signer, now)
    }

    pub fn reset_turn_commit_reveal(&mut self, now: i64) {
        self.phase = CommitRevealPhase::AwaitingLocks;
        self.commits = [[0u8; 32]; 2];
        self.has_committed = [false; 2];
        self.revealed_plans = [None, None];
        self.revealed_salts = [[0u8; 32]; 2];
        self.turn_deadline = now.saturating_add(i64::from(self.turn_timeout_secs));
    }
}
