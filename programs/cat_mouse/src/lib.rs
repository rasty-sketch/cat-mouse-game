pub mod constants;
pub mod cpi;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;

use anchor_lang::prelude::*;
use cat_mouse_engine::TurnPlan;
use instructions::*;

declare_id!("BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v");

#[program]
pub mod cat_mouse {
    use super::*;

    /// UC-01: Publishes initial game settings and creates the official `mpl-core` outfit collection.
    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        args: InitializeConfigArgs,
    ) -> Result<()> {
        instructions::config::handle_initialize_config(ctx, args)
    }

    /// UC-01: Updates future default terms without altering already-created matches.
    pub fn update_config(ctx: Context<UpdateConfig>, args: UpdateConfigArgs) -> Result<()> {
        instructions::config::handle_update_config(ctx, args)
    }

    /// UC-02: Mints one optional cosmetic starter outfit NFT (`mpl-core`) per wallet.
    pub fn claim_starter_outfit(ctx: Context<ClaimStarterOutfit>, style_id: u8) -> Result<()> {
        instructions::outfit::handle_claim_starter_outfit(ctx, style_id)
    }

    /// UC-03: Creates an invited or matchmaking challenge with snapshotted terms, optional SOL wager,
    /// optional equipped `mpl-core` outfit, and a match-scoped session key.
    pub fn create_match(ctx: Context<CreateMatch>, args: CreateMatchArgs) -> Result<()> {
        instructions::entry::handle_create_match(ctx, args)
    }

    /// UC-04: Joins an open challenge, deposits matching wager if applicable, and begins Round 1.
    pub fn join_match(ctx: Context<JoinMatch>, args: JoinMatchArgs) -> Result<()> {
        instructions::entry::handle_join_match(ctx, args)
    }

    /// UC-05 (Individual Fallback): Commits a hidden SHA-256 move hash for one seat.
    pub fn lock_turn(ctx: Context<LockTurn>, seat: u8, commitment: [u8; 32]) -> Result<()> {
        instructions::gameplay::handle_lock_turn(ctx, seat, commitment)
    }

    /// UC-05 (Coordinator Batched): Commits both players' hidden move hashes in one shared transaction.
    pub fn batch_lock_turns(
        ctx: Context<BatchLockTurns>,
        commitment_zero: [u8; 32],
        commitment_one: [u8; 32],
    ) -> Result<()> {
        instructions::gameplay::handle_batch_lock_turns(ctx, commitment_zero, commitment_one)
    }

    /// UC-06 (Individual Fallback): Reveals one seat's committed `TurnPlan`, resolving the turn
    /// (and settling payouts on the final turn) once both reveals are present.
    pub fn reveal_turn(
        ctx: Context<RevealTurn>,
        seat: u8,
        plan: TurnPlan,
        salt: [u8; 32],
    ) -> Result<()> {
        instructions::gameplay::handle_reveal_turn(ctx, seat, plan, salt)
    }

    /// UC-06 (Coordinator Batched): Verifies both players' reveals, advances the engine, and
    /// automatically settles payouts on the final reveal in one shared transaction.
    pub fn batch_reveal_turns(
        ctx: Context<BatchRevealTurns>,
        plan_zero: TurnPlan,
        salt_zero: [u8; 32],
        plan_one: TurnPlan,
        salt_one: [u8; 32],
    ) -> Result<()> {
        instructions::gameplay::handle_batch_reveal_turns(
            ctx, plan_zero, salt_zero, plan_one, salt_one,
        )
    }

    /// UC-07: Cancels an unmatched challenge before an opponent joins, refunding 100% of stake.
    pub fn cancel_match(ctx: Context<CancelMatch>) -> Result<()> {
        instructions::recovery::handle_cancel_match(ctx)
    }

    /// UC-08: Recovers funds from an expired unmatched challenge or stalled live match.
    pub fn claim_timeout(ctx: Context<ClaimTimeout>) -> Result<()> {
        instructions::recovery::handle_claim_timeout(ctx)
    }
}
