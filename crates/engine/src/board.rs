use crate::error::EngineError;

#[cfg(feature = "anchor")]
use anchor_lang::prelude::{AnchorDeserialize, AnchorSerialize, InitSpace};
#[cfg(not(feature = "anchor"))]
use borsh::{BorshDeserialize, BorshSerialize};

pub const MIN_BOARD_DIM: u8 = 4;
pub const MAX_BOARD_DIM: u8 = 9;
pub const MAX_BOARD_CELLS: usize = (MAX_BOARD_DIM as usize) * (MAX_BOARD_DIM as usize); // 81

/// 2D grid coordinate (`row` from top `0..height`, `col` from left `0..width`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Coord {
    pub row: u8,
    pub col: u8,
}

impl Coord {
    pub const fn new(row: u8, col: u8) -> Self {
        Self { row, col }
    }

    pub const fn manhattan_distance(self, other: Self) -> u8 {
        self.row.abs_diff(other.row) + self.col.abs_diff(other.col)
    }

    pub fn chebyshev_distance(self, other: Self) -> u8 {
        self.row.abs_diff(other.row).max(self.col.abs_diff(other.col))
    }
}

/// Cardinal steps, diagonal steps (for Mouse), or intentional hold (`Stay`).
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
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
    UpLeft,
    UpRight,
    DownLeft,
    DownRight,
    Stay,
}

impl Direction {
    pub const fn is_diagonal(self) -> bool {
        matches!(
            self,
            Self::UpLeft | Self::UpRight | Self::DownLeft | Self::DownRight
        )
    }

    pub const fn is_cardinal(self) -> bool {
        matches!(self, Self::Up | Self::Down | Self::Left | Self::Right)
    }

    pub const fn delta(self) -> (i8, i8) {
        match self {
            Self::Up => (-1, 0),
            Self::Down => (1, 0),
            Self::Left => (0, -1),
            Self::Right => (0, 1),
            Self::UpLeft => (-1, -1),
            Self::UpRight => (-1, 1),
            Self::DownLeft => (1, -1),
            Self::DownRight => (1, 1),
            Self::Stay => (0, 0),
        }
    }
}

/// Player role in a given round (roles swap between Round 1 and Round 2).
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
pub enum Role {
    Cat,
    Mouse,
}

impl Role {
    pub const fn swapped(self) -> Self {
        match self {
            Self::Cat => Self::Mouse,
            Self::Mouse => Self::Cat,
        }
    }
}

/// State of an individual tile on the kitchen board.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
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
pub enum CellState {
    #[default]
    Empty,
    /// Cheese-Crate wall blocking entry.
    Blocked {
        remaining_turns: u8,
    },
    /// Melted butter puddle causing the Mouse to slide further in its step direction.
    Butter {
        remaining_turns: u8,
    },
    /// Spring-loaded mousetrap that snaps and catches the Mouse if stepped or slid onto.
    MouseTrap {
        remaining_turns: u8,
    },
}

impl CellState {
    pub const fn is_empty(self) -> bool {
        matches!(self, Self::Empty)
    }

    pub const fn is_blocked(self) -> bool {
        matches!(self, Self::Blocked { .. })
    }

    pub const fn is_butter(self) -> bool {
        matches!(self, Self::Butter { .. })
    }

    pub const fn is_trap(self) -> bool {
        matches!(self, Self::MouseTrap { .. })
    }
}

/// Dynamic `width x height` board backed by a bounded `Vec<CellState>` (`<= 81` cells).
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Board {
    pub width: u8,
    pub height: u8,
    #[cfg_attr(feature = "anchor", max_len(81))]
    pub cells: Vec<CellState>,
}

impl Board {
    pub fn new(width: u8, height: u8) -> Result<Self, EngineError> {
        if !(MIN_BOARD_DIM..=MAX_BOARD_DIM).contains(&width)
            || !(MIN_BOARD_DIM..=MAX_BOARD_DIM).contains(&height)
        {
            return Err(EngineError::InvalidBoardDimensions);
        }
        let len = usize::from(width) * usize::from(height);
        Ok(Self {
            width,
            height,
            cells: vec![CellState::Empty; len],
        })
    }

    pub fn is_in_bounds(&self, coord: Coord) -> bool {
        coord.row < self.height && coord.col < self.width
    }

    fn index(&self, coord: Coord) -> Result<usize, EngineError> {
        if !self.is_in_bounds(coord) {
            return Err(EngineError::OutOfBounds);
        }
        Ok(usize::from(coord.row) * usize::from(self.width) + usize::from(coord.col))
    }

    pub fn cell(&self, coord: Coord) -> Result<CellState, EngineError> {
        let idx = self.index(coord)?;
        Ok(self.cells[idx])
    }

    pub fn set_cell(&mut self, coord: Coord, state: CellState) -> Result<(), EngineError> {
        let idx = self.index(coord)?;
        self.cells[idx] = state;
        Ok(())
    }

    /// Applies one directional step (cardinal, diagonal, or stay) inside the board's bounds.
    pub fn step_coord(&self, from: Coord, dir: Direction) -> Result<Coord, EngineError> {
        if !self.is_in_bounds(from) {
            return Err(EngineError::OutOfBounds);
        }
        let (dr, dc) = dir.delta();
        let nr = i16::from(from.row) + i16::from(dr);
        let nc = i16::from(from.col) + i16::from(dc);
        if nr < 0 || nr >= i16::from(self.height) || nc < 0 || nc >= i16::from(self.width) {
            return Err(EngineError::OutOfBounds);
        }
        Ok(Coord::new(nr as u8, nc as u8))
    }

    /// Ticks down temporary walls, butter puddles, and mousetraps at the end of a turn.
    pub fn tick_hazards_and_obstacles(&mut self) -> Vec<Coord> {
        let mut expired = Vec::new();
        for row in 0..self.height {
            for col in 0..self.width {
                let coord = Coord::new(row, col);
                let idx = usize::from(row) * usize::from(self.width) + usize::from(col);
                let next = match self.cells[idx] {
                    CellState::Empty => CellState::Empty,
                    CellState::Blocked { remaining_turns } => {
                        if remaining_turns == 1 {
                            expired.push(coord);
                            CellState::Empty
                        } else if remaining_turns > 1 {
                            CellState::Blocked {
                                remaining_turns: remaining_turns - 1,
                            }
                        } else {
                            CellState::Blocked { remaining_turns }
                        }
                    }
                    CellState::Butter { remaining_turns } => {
                        if remaining_turns <= 1 {
                            expired.push(coord);
                            CellState::Empty
                        } else {
                            CellState::Butter {
                                remaining_turns: remaining_turns - 1,
                            }
                        }
                    }
                    CellState::MouseTrap { remaining_turns } => {
                        if remaining_turns <= 1 {
                            expired.push(coord);
                            CellState::Empty
                        } else {
                            CellState::MouseTrap {
                                remaining_turns: remaining_turns - 1,
                            }
                        }
                    }
                };
                self.cells[idx] = next;
            }
        }
        expired
    }
}
