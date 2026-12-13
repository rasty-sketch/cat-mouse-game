use crate::{
    action::AbilityKind,
    board::{Coord, Direction, Role},
};

#[cfg(feature = "anchor")]
use anchor_lang::prelude::{AnchorDeserialize, AnchorSerialize, InitSpace};
#[cfg(not(feature = "anchor"))]
use borsh::{BorshDeserialize, BorshSerialize};

/// Why a catch occurred, allowing the UI to play bespoke impact animations.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "snake_case")
)]
pub enum CatchReason {
    DirectCollision,
    CrossedPaths,
    ShoeSnipe,
    RollingPin,
    MouseTrap,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "snake_case")
)]
pub enum ProjectileKind {
    BlueSlipper,
}

/// Ordered, deterministic beat-by-beat event log emitted by `resolve_and_apply_turn`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(tag = "event", rename_all = "snake_case")
)]
pub enum ReplayEvent {
    EspressoActivated {
        boosted_speed: u8,
    },
    WallPlaced {
        target: Coord,
        ttl_turns: u8,
    },
    ButterSlickPlaced {
        target: Coord,
        ttl_turns: u8,
    },
    MouseTrapPlaced {
        target: Coord,
        ttl_turns: u8,
    },
    BonkedWall {
        role: Role,
        from: Coord,
        blocked_tile: Coord,
    },
    StepMoved {
        step_index: u8,
        cat: Coord,
        mouse: Coord,
    },
    SlippedOnButter {
        from: Coord,
        to: Coord,
    },
    TrapSnapped {
        at: Coord,
    },
    ProjectileThrown {
        projectile: ProjectileKind,
        from: Coord,
        target: Coord,
        hit: bool,
    },
    RollingPinBowled {
        direction: Direction,
        from: Coord,
        to: Coord,
        smashed_crate: Option<Coord>,
        hit: bool,
    },
    Caught {
        at: Coord,
        reason: CatchReason,
    },
    TileHazardExpired {
        target: Coord,
    },
    StaminaBanked {
        role: Role,
        bonus_moves: u8,
    },
    KitchenSpinAwarded {
        power: AbilityKind,
        new_charges: u8,
    },
    MouseEscaped {
        surviving_turn: u8,
    },
}
