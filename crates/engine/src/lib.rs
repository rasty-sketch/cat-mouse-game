//! `cat_mouse_engine` — Pure, modular, deterministic game engine for Cat & Mouse.

pub mod abilities;
pub mod action;
pub mod board;
pub mod bot;
pub mod commitment;
pub mod error;
pub mod match_flow;
pub mod pipeline;
pub mod replay;
pub mod ruleset;

pub use abilities::{AbilityPhase, CatAbilityState};
pub use action::{AbilityAction, AbilityKind, TurnPlan, ABILITY_POOL_COUNT, MAX_STEPS_PER_TURN};
pub use board::{
    Board, CellState, Coord, Direction, Role, MAX_BOARD_CELLS, MAX_BOARD_DIM, MIN_BOARD_DIM,
};
pub use bot::choose_tactical_bot_plan;
pub use commitment::{
    compute_turn_commitment, derive_spawn_seed, derive_spin_byte, COMMITMENT_DOMAIN,
    SPAWN_ENTROPY_DOMAIN, SPIN_ENTROPY_DOMAIN,
};
pub use error::EngineError;
pub use match_flow::{EngineMatchState, MatchOutcome, MatchTurnResult};
pub use pipeline::{
    resolve_and_apply_turn, validate_turn_plan, RoundState, RoundStatus, TurnResolution,
};
pub use replay::{CatchReason, ProjectileKind, ReplayEvent};
pub use ruleset::{
    GameModePreset, Ruleset, MIN_SPAWN_MANHATTAN_DISTANCE, STANDARD_BOARD_DIM,
};

#[cfg(test)]
mod tests;
