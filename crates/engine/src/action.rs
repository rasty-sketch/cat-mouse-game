use crate::board::{Coord, Direction};

#[cfg(feature = "anchor")]
use anchor_lang::prelude::{AnchorDeserialize, AnchorSerialize, InitSpace};
#[cfg(not(feature = "anchor"))]
use borsh::{BorshDeserialize, BorshSerialize};

/// Upper bound solely for deterministic Solana Anchor account allocation (`16` steps > full 12-turn bank).
pub const MAX_STEPS_PER_TURN: usize = 16;
pub const ABILITY_POOL_COUNT: usize = 6;

/// Identifies each of the 6 powers on the random Kitchen Spin wheel.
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
pub enum AbilityKind {
    CheeseCrate,
    ShoeSnipe,
    RollingPin,
    ButterSlick,
    MouseTrap,
    EspressoDash,
}

impl AbilityKind {
    pub const ALL: [Self; ABILITY_POOL_COUNT] = [
        Self::CheeseCrate,
        Self::ShoeSnipe,
        Self::RollingPin,
        Self::ButterSlick,
        Self::MouseTrap,
        Self::EspressoDash,
    ];

    pub const fn index(self) -> usize {
        match self {
            Self::CheeseCrate => 0,
            Self::ShoeSnipe => 1,
            Self::RollingPin => 2,
            Self::ButterSlick => 3,
            Self::MouseTrap => 4,
            Self::EspressoDash => 5,
        }
    }

    pub const fn from_spin_byte(b: u8) -> Self {
        Self::ALL[(b as usize) % ABILITY_POOL_COUNT]
    }
}

/// Concrete tactical power invoked by the Cat on a turn (costs 1 spun token of its `AbilityKind`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(tag = "kind", rename_all = "snake_case")
)]
pub enum AbilityAction {
    /// PreMove: Drops a temporary cheese-crate barrier on an empty tile.
    PlaceWall { target: Coord },
    /// PostMove: Hurls a checkered slipper (`2..=4` Manhattan range) onto `target`.
    ShoeSnipe { target: Coord },
    /// PostMove: Bowls a wooden rolling pin straight down a cardinal row/column until frame or crate.
    RollingPin { direction: Direction },
    /// PreMove: Splashes melted yellow butter on an empty tile causing uncontrolled sliding.
    ButterSlick { target: Coord },
    /// PreMove: Sets a visible spring-loaded mousetrap on an empty tile.
    PlaceTrap { target: Coord },
    /// Self-Buff: Grants `+2` extra movement steps for this single turn.
    EspressoDash,
}

impl AbilityAction {
    pub const fn kind(&self) -> AbilityKind {
        match self {
            Self::PlaceWall { .. } => AbilityKind::CheeseCrate,
            Self::ShoeSnipe { .. } => AbilityKind::ShoeSnipe,
            Self::RollingPin { .. } => AbilityKind::RollingPin,
            Self::ButterSlick { .. } => AbilityKind::ButterSlick,
            Self::PlaceTrap { .. } => AbilityKind::MouseTrap,
            Self::EspressoDash => AbilityKind::EspressoDash,
        }
    }
}

/// A player's complete secret plan for one turn: movement steps + optional spun Kitchen Power.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct TurnPlan {
    #[cfg_attr(feature = "anchor", max_len(16))]
    pub steps: Vec<Direction>,
    pub ability: Option<AbilityAction>,
}

impl TurnPlan {
    pub fn move_only(steps: Vec<Direction>) -> Self {
        Self {
            steps,
            ability: None,
        }
    }

    pub fn stay() -> Self {
        Self {
            steps: vec![Direction::Stay],
            ability: None,
        }
    }

    pub fn with_ability(steps: Vec<Direction>, ability: AbilityAction) -> Self {
        Self {
            steps,
            ability: Some(ability),
        }
    }
}
