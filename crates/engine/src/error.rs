use thiserror::Error;

/// Domain-level rule validation and simulation errors.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum EngineError {
    #[error("board dimensions must be between 4x4 and 9x9")]
    InvalidBoardDimensions,

    #[error("turn limit must be between 4 and 32")]
    InvalidTurnLimit,

    #[error("coordinate lies outside the active board")]
    OutOfBounds,

    #[error("cat and mouse spawns must be distinct, empty, and at least 3 tiles apart")]
    InvalidSpawnLayout,

    #[error("round has already finished")]
    RoundNotActive,

    #[error("match has already finished")]
    MatchAlreadyFinished,

    #[error("movement path cannot be empty unless executing a valid stay")]
    EmptyMovementPath,

    #[error("movement path exceeds the actor's allowed steps for this turn")]
    MovementExceedsBudget,

    #[error("cannot combine Stay with directional steps in the same turn")]
    InvalidStayCombination,

    #[error("diagonal movement is only permitted for the Mouse when enabled in the ruleset")]
    DiagonalMovementNotAllowed,

    #[error("movement path attempts to enter a tile that is already blocked")]
    PathBlockedByExistingWall,

    #[error("this role is not allowed to use Cat abilities")]
    AbilityNotPermittedForRole,

    #[error("no charges of this ability are available in the Cat's tray")]
    NoAbilityChargesRemaining,

    #[error("cannot place an obstacle or hazard on an occupied or non-empty square")]
    InvalidTilePlacementTarget,

    #[error("target square is outside the shoe snipe's valid Manhattan range")]
    InvalidSnipeRange,

    #[error("rolling pin must be bowled in a cardinal direction (Up, Down, Left, or Right)")]
    InvalidRollingPinDirection,
}
