pub mod butter_slick;
pub mod mouse_trap;
pub mod place_wall;
pub mod rolling_pin;
pub mod shoe_snipe;

use crate::{
    action::{AbilityAction, AbilityKind, ABILITY_POOL_COUNT},
    board::{Board, Coord, Role},
    error::EngineError,
    replay::{CatchReason, ReplayEvent},
    ruleset::Ruleset,
};

#[cfg(feature = "anchor")]
use anchor_lang::prelude::{AnchorDeserialize, AnchorSerialize, InitSpace};
#[cfg(not(feature = "anchor"))]
use borsh::{BorshDeserialize, BorshSerialize};

/// Execution phase within the 4-stage turn pipeline.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AbilityPhase {
    PreMove,
    PostMove,
}

/// Holds the Cat's spun Kitchen Power charges (`[crate, snipe, pin, butter, trap, espresso]`).
/// Starts empty (`[0; 6]`) at Turn 1 and grows randomly via Kitchen Spins!
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct CatAbilityState {
    pub charges: [u8; ABILITY_POOL_COUNT],
}

impl CatAbilityState {
    pub const fn empty() -> Self {
        Self {
            charges: [0; ABILITY_POOL_COUNT],
        }
    }

    pub const fn charges_of(&self, kind: AbilityKind) -> u8 {
        self.charges[kind.index()]
    }

    pub fn grant(&mut self, kind: AbilityKind, amount: u8) -> u8 {
        let idx = kind.index();
        self.charges[idx] = self.charges[idx].saturating_add(amount);
        self.charges[idx]
    }

    pub fn consume_one(&mut self, kind: AbilityKind) -> Result<(), EngineError> {
        let idx = kind.index();
        if self.charges[idx] == 0 {
            return Err(EngineError::NoAbilityChargesRemaining);
        }
        self.charges[idx] -= 1;
        Ok(())
    }
}

pub const fn ability_phase(action: &AbilityAction) -> AbilityPhase {
    match action {
        AbilityAction::PlaceWall { .. }
        | AbilityAction::ButterSlick { .. }
        | AbilityAction::PlaceTrap { .. }
        | AbilityAction::EspressoDash => AbilityPhase::PreMove,
        AbilityAction::ShoeSnipe { .. } | AbilityAction::RollingPin { .. } => {
            AbilityPhase::PostMove
        }
    }
}

/// Validates an ability before simulation mutates any round state.
#[allow(clippy::too_many_arguments)]
pub fn validate_ability(
    action: &AbilityAction,
    actor: Role,
    ruleset: &Ruleset,
    board: &Board,
    ability_state: &CatAbilityState,
    current_cat: Coord,
    current_mouse: Coord,
    projected_cat_end: Coord,
) -> Result<(), EngineError> {
    if actor != Role::Cat {
        return Err(EngineError::AbilityNotPermittedForRole);
    }
    if ability_state.charges_of(action.kind()) == 0 {
        return Err(EngineError::NoAbilityChargesRemaining);
    }

    match action {
        AbilityAction::PlaceWall { target } => {
            place_wall::validate(*target, board, current_cat, current_mouse)
        }
        AbilityAction::ButterSlick { target } => {
            butter_slick::validate(*target, board, current_cat, current_mouse)
        }
        AbilityAction::PlaceTrap { target } => {
            mouse_trap::validate(*target, board, current_cat, current_mouse)
        }
        AbilityAction::EspressoDash => Ok(()),
        AbilityAction::ShoeSnipe { target } => {
            shoe_snipe::validate(*target, ruleset, board, projected_cat_end)
        }
        AbilityAction::RollingPin { direction } => rolling_pin::validate(*direction),
    }
}

/// Executes a `PreMove` ability, consuming 1 charge from the Cat's inventory.
pub fn execute_pre_move_ability(
    action: &AbilityAction,
    ruleset: &Ruleset,
    base_cat_speed: u8,
    board: &mut Board,
    ability_state: &mut CatAbilityState,
    events: &mut Vec<ReplayEvent>,
) -> Result<(), EngineError> {
    ability_state.consume_one(action.kind())?;
    match action {
        AbilityAction::PlaceWall { target } => {
            place_wall::execute(*target, ruleset, board, events)?;
        }
        AbilityAction::ButterSlick { target } => {
            butter_slick::execute(*target, ruleset, board, events)?;
        }
        AbilityAction::PlaceTrap { target } => {
            mouse_trap::execute(*target, ruleset, board, events)?;
        }
        AbilityAction::EspressoDash => {
            events.push(ReplayEvent::EspressoActivated {
                boosted_speed: base_cat_speed.saturating_add(ruleset.espresso_bonus_steps),
            });
        }
        AbilityAction::ShoeSnipe { .. } | AbilityAction::RollingPin { .. } => {}
    }
    Ok(())
}

/// Executes a `PostMove` ability, consuming 1 charge and returning `Some((coord, reason))` on catch.
pub fn execute_post_move_ability(
    action: &AbilityAction,
    ruleset: &Ruleset,
    board: &mut Board,
    ability_state: &mut CatAbilityState,
    cat_pos: Coord,
    mouse_pos: Coord,
    events: &mut Vec<ReplayEvent>,
) -> Result<Option<(Coord, CatchReason)>, EngineError> {
    ability_state.consume_one(action.kind())?;
    let _ = ruleset;
    let outcome = match action {
        AbilityAction::ShoeSnipe { target } => shoe_snipe::execute(*target, cat_pos, mouse_pos, events),
        AbilityAction::RollingPin { direction } => {
            rolling_pin::execute(*direction, board, cat_pos, mouse_pos, events)
        }
        _ => None,
    };
    Ok(outcome)
}
