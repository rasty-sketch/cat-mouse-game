use anchor_lang::prelude::*;
use cat_mouse_engine::{MatchOutcome, ReplayEvent, RoundStatus, Ruleset};

#[event]
pub struct ConfigUpdatedEvent {
    pub admin: Pubkey,
    pub treasury: Pubkey,
    pub outfit_collection: Pubkey,
    pub fee_bps: u16,
    pub paused: bool,
}

#[event]
pub struct OutfitClaimedEvent {
    pub player: Pubkey,
    pub asset: Pubkey,
    pub style_id: u8,
}

#[event]
pub struct MatchCreatedEvent {
    pub match_pubkey: Pubkey,
    pub creator: Pubkey,
    pub match_id: u64,
    pub wager_lamports: u64,
    pub join_deadline: i64,
    pub ruleset: Ruleset,
}

#[event]
pub struct MatchStartedEvent {
    pub match_pubkey: Pubkey,
    pub creator: Pubkey,
    pub opponent: Pubkey,
    pub wager_lamports: u64,
    pub turn_deadline: i64,
}

#[event]
pub struct MoveLockedEvent {
    pub match_pubkey: Pubkey,
    pub round_number: u8,
    pub turn_number: u8,
    pub seat: u8,
    pub both_locked: bool,
}

#[event]
pub struct TurnResolvedEvent {
    pub match_pubkey: Pubkey,
    pub completed_round_number: u8,
    pub resolved_turn: u8,
    pub round_status: RoundStatus,
    pub round_transitioned_to_two: bool,
    pub match_outcome: MatchOutcome,
    pub cat_scores_by_seat: [u8; 2],
    pub replay_events: Vec<ReplayEvent>,
}

#[event]
pub struct MatchSettledEvent {
    pub match_pubkey: Pubkey,
    pub outcome: MatchOutcome,
    pub winner: Option<Pubkey>,
    pub winner_payout_lamports: u64,
    pub fee_lamports: u64,
}

#[event]
pub struct MatchClosedByRecoveryEvent {
    pub match_pubkey: Pubkey,
    pub reason: String,
    pub forfeited_winner: Option<Pubkey>,
    pub refunded_each_lamports: u64,
}
