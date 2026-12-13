use crate::{
    board::{Coord, MAX_BOARD_DIM, MIN_BOARD_DIM},
    error::EngineError,
};

#[cfg(feature = "anchor")]
use anchor_lang::prelude::{AnchorDeserialize, AnchorSerialize, InitSpace};
#[cfg(not(feature = "anchor"))]
use borsh::{BorshDeserialize, BorshSerialize};

pub const MIN_SPAWN_MANHATTAN_DISTANCE: u8 = 3;
pub const STANDARD_BOARD_DIM: u8 = 7;

fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
    x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    x ^ (x >> 31)
}

/// Named preset selector for matchmaking buckets and quick lobby creation.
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
pub enum GameModePreset {
    /// Classic mind-game baseline: 7x7 standard, cardinal only, Cat speed 1->2->3, Mouse speed 1, no spin wheel.
    Classic,
    /// Full Kitchen Tabletop mode: 7x7 standard, 8-direction Mouse, uncapped Stay stamina bank, and
    /// random Cat "Kitchen Spin" powers every 3 turns + right before the final turn!
    KitchenChaos,
    /// Custom per-field configuration.
    Custom,
}

/// Complete, snapshot-friendly ruleset stored directly inside each `MatchAccount`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Ruleset {
    pub preset: GameModePreset,
    pub board_width: u8,
    pub board_height: u8,
    pub max_turns: u8,
    pub crossing_is_catch: bool,
    pub cat_spawn: Coord,
    pub mouse_spawn: Coord,

    /// Allows the Mouse to step diagonally (`UpLeft`, `UpRight`, `DownLeft`, `DownRight`) in addition to cardinal + `Stay`.
    pub mouse_diagonal_movement: bool,
    /// Every `Stay` banks `+1` uncapped step that persists across turns until spent!
    pub mouse_stay_stamina: bool,

    /// Cat gets 1 random spin from the 6-power Kitchen Wheel every `spin_interval_turns`
    /// (`0` disables spins), plus an automatic clutch spin right before `max_turns` when `spin_before_final_turn` is true!
    pub spin_interval_turns: u8,
    pub spin_before_final_turn: bool,

    /// Tunable parameters for the 6 Kitchen Powers
    pub wall_ttl_turns: u8,
    pub butter_ttl_turns: u8,
    pub trap_ttl_turns: u8,
    pub snipe_min_range: u8,
    pub snipe_max_range: u8,
    pub espresso_bonus_steps: u8,
}

impl Default for Ruleset {
    fn default() -> Self {
        Self::kitchen_chaos()
    }
}

impl Ruleset {
    /// Classic baseline on the standard `7x7` tabletop without random spins or diagonal/banked movement.
    pub const fn classic() -> Self {
        Self {
            preset: GameModePreset::Classic,
            board_width: STANDARD_BOARD_DIM,
            board_height: STANDARD_BOARD_DIM,
            max_turns: 12,
            crossing_is_catch: true,
            cat_spawn: Coord::new(1, 1),
            mouse_spawn: Coord::new(5, 5),
            mouse_diagonal_movement: false,
            mouse_stay_stamina: false,
            spin_interval_turns: 0,
            spin_before_final_turn: false,
            wall_ttl_turns: 3,
            butter_ttl_turns: 3,
            trap_ttl_turns: 4,
            snipe_min_range: 2,
            snipe_max_range: 4,
            espresso_bonus_steps: 2,
        }
    }

    /// Signature `7x7` Kitchen Tabletop ruleset:
    /// - Random non-corner-locked spawning across any square with guaranteed safe separation
    /// - Mouse moves in 8 directions + uncapped persistent Stay stamina bank
    /// - Cat starts with 0 abilities, ramps speed 1 -> 2 -> 3, and spins the 6-power Kitchen Wheel
    ///   every 3 turns (after Turns 3, 6, 9) AND right before the final turn (after Turn 11 -> for Turn 12)!
    pub const fn kitchen_chaos() -> Self {
        Self {
            preset: GameModePreset::KitchenChaos,
            board_width: STANDARD_BOARD_DIM,
            board_height: STANDARD_BOARD_DIM,
            max_turns: 12,
            crossing_is_catch: true,
            cat_spawn: Coord::new(1, 1),
            mouse_spawn: Coord::new(5, 5),
            mouse_diagonal_movement: true,
            mouse_stay_stamina: true,
            spin_interval_turns: 3,
            spin_before_final_turn: true,
            wall_ttl_turns: 3,
            butter_ttl_turns: 3,
            trap_ttl_turns: 4,
            snipe_min_range: 2,
            snipe_max_range: 4,
            espresso_bonus_steps: 2,
        }
    }

    pub fn with_board_size(mut self, width: u8, height: u8) -> Result<Self, EngineError> {
        if !(MIN_BOARD_DIM..=MAX_BOARD_DIM).contains(&width)
            || !(MIN_BOARD_DIM..=MAX_BOARD_DIM).contains(&height)
        {
            return Err(EngineError::InvalidBoardDimensions);
        }
        self.board_width = width;
        self.board_height = height;
        let (cat_sp, mouse_sp) = self.pick_random_spawns(0xC47_A110_5EED_u64);
        self.cat_spawn = cat_sp;
        self.mouse_spawn = mouse_sp;
        self.validate()?;
        Ok(self)
    }

    /// Guaranteed minimum `(manhattan, chebyshev)` distance for random spawns on this board.
    /// Allows BOTH Cat and Mouse to spawn on ANY square (interior, edge, or corner) while
    /// ensuring they never spawn too close together!
    pub fn min_spawn_separation(&self) -> (u8, u8) {
        let min_manhattan = ((self.board_width + self.board_height) / 2)
            .saturating_sub(2)
            .max(MIN_SPAWN_MANHATTAN_DISTANCE);
        let min_chebyshev = (self.board_width.min(self.board_height) / 2).clamp(2, 3);
        (min_manhattan, min_chebyshev)
    }

    /// Deterministically picks a random `(cat_spawn, mouse_spawn)` pair from `entropy_seed`
    /// across ALL squares of the board (`0..height`, `0..width`) satisfying `min_spawn_separation()`.
    pub fn pick_random_spawns(&self, entropy_seed: u64) -> (Coord, Coord) {
        let (min_man, min_cheb) = self.min_spawn_separation();
        let mut valid_pairs = Vec::new();

        for r1 in 0..self.board_height {
            for c1 in 0..self.board_width {
                let a = Coord::new(r1, c1);
                for r2 in 0..self.board_height {
                    for c2 in 0..self.board_width {
                        let b = Coord::new(r2, c2);
                        if a != b
                            && a.manhattan_distance(b) >= min_man
                            && a.chebyshev_distance(b) >= min_cheb
                        {
                            valid_pairs.push((a, b));
                        }
                    }
                }
            }
        }

        if valid_pairs.is_empty() {
            return (
                Coord::new(0, 0),
                Coord::new(
                    self.board_height.saturating_sub(1),
                    self.board_width.saturating_sub(1),
                ),
            );
        }

        let rnd = splitmix64(entropy_seed);
        valid_pairs[(rnd as usize) % valid_pairs.len()]
    }

    pub fn with_randomized_spawns(mut self, entropy_seed: u64) -> Self {
        let (cat_sp, mouse_sp) = self.pick_random_spawns(entropy_seed);
        self.cat_spawn = cat_sp;
        self.mouse_spawn = mouse_sp;
        self
    }

    pub fn validate(&self) -> Result<(), EngineError> {
        if !(MIN_BOARD_DIM..=MAX_BOARD_DIM).contains(&self.board_width)
            || !(MIN_BOARD_DIM..=MAX_BOARD_DIM).contains(&self.board_height)
        {
            return Err(EngineError::InvalidBoardDimensions);
        }
        if !(4..=32).contains(&self.max_turns) {
            return Err(EngineError::InvalidTurnLimit);
        }
        if self.cat_spawn.row >= self.board_height
            || self.cat_spawn.col >= self.board_width
            || self.mouse_spawn.row >= self.board_height
            || self.mouse_spawn.col >= self.board_width
            || self.cat_spawn == self.mouse_spawn
            || self.cat_spawn.manhattan_distance(self.mouse_spawn) < MIN_SPAWN_MANHATTAN_DISTANCE
        {
            return Err(EngineError::InvalidSpawnLayout);
        }
        if self.spin_interval_turns > 0
            && (self.snipe_min_range == 0 || self.snipe_min_range > self.snipe_max_range)
        {
            return Err(EngineError::InvalidSnipeRange);
        }
        Ok(())
    }

    /// Cat speed progression (`1` on turns 1-2, `2` on turns 3-4, `3` from turn 5+).
    pub const fn cat_speed_for_turn(&self, turn_number: u8) -> u8 {
        match turn_number {
            0..=2 => 1,
            3..=4 => 2,
            _ => 3,
        }
    }

    /// Determines whether the Cat earns a random Kitchen Spin after `completed_turn` finishes
    /// (heading into `next_turn = completed_turn + 1`).
    pub const fn should_grant_spin_after_turn(&self, completed_turn: u8) -> bool {
        if self.spin_interval_turns == 0 || completed_turn >= self.max_turns {
            return false;
        }
        let next_turn = completed_turn + 1;
        let on_interval = completed_turn % self.spin_interval_turns == 0;
        let before_last = self.spin_before_final_turn && next_turn == self.max_turns;
        on_interval || before_last
    }
}
