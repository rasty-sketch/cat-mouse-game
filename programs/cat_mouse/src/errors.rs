use anchor_lang::prelude::*;

#[error_code]
pub enum CatMouseError {
    #[msg("Platform fee basis points exceed the allowed maximum (500 bps)")]
    FeeTooHigh,

    #[msg("Timeout duration is outside allowed bounds (15s to 86400s)")]
    InvalidTimeoutBounds,

    #[msg("Program match creation is currently paused by the administrator")]
    ProgramPaused,

    #[msg("Invalid Metaplex Core program account")]
    InvalidMplCoreProgram,

    #[msg("Unknown starter outfit style ID")]
    InvalidOutfitStyle,

    #[msg("Supplied outfit asset is not owned by the player or not part of the game collection")]
    InvalidOutfitOwnership,

    #[msg("Non-zero wager must be at least 0.001 SOL (1,000,000 lamports)")]
    WagerBelowMinimum,

    #[msg("Match ruleset failed engine validation")]
    InvalidRuleset,

    #[msg("Session key expiry must be in the future")]
    ExpiredSessionKey,

    #[msg("Match is not waiting for an opponent")]
    MatchNotOpenForJoin,

    #[msg("Creator cannot join their own match as the opponent")]
    CannotPlayAgainstSelf,

    #[msg("Challenge join deadline has already passed")]
    JoinDeadlineExpired,

    #[msg("Match is not currently active")]
    MatchNotActive,

    #[msg("Signer is neither the seat's player wallet nor an active match-scoped session key")]
    UnauthorizedTurnSigner,

    #[msg("Invalid player seat index (must be 0 or 1)")]
    InvalidSeat,

    #[msg("Turn is not currently accepting move commitments")]
    NotAwaitingLocks,

    #[msg("Player has already locked a commitment for this turn")]
    AlreadyCommittedThisTurn,

    #[msg("Both players must lock their commitments before either move can be revealed")]
    BothLocksRequiredBeforeReveal,

    #[msg("Player has already revealed their move for this turn")]
    AlreadyRevealedThisTurn,

    #[msg("Revealed turn plan and salt do not match the recorded SHA-256 commitment")]
    CommitmentMismatch,

    #[msg("Submitted turn plan violates game engine rules")]
    IllegalTurnPlan,

    #[msg("Supplied treasury or player payout account does not match the match snapshot")]
    InvalidPayoutAccount,

    #[msg("Match has already been settled or closed")]
    MatchAlreadyClosed,

    #[msg("Match deadline has not expired yet")]
    DeadlineNotYetExpired,
}
