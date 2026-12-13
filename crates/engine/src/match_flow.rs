use crate::{
    action::TurnPlan,
    board::Role,
    error::EngineError,
    pipeline::{resolve_and_apply_turn, RoundState, TurnResolution},
    ruleset::{GameModePreset, Ruleset},
};

#[cfg(feature = "anchor")]
use anchor_lang::prelude::{AnchorDeserialize, AnchorSerialize, InitSpace};
#[cfg(not(feature = "anchor"))]
use borsh::{BorshDeserialize, BorshSerialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(tag = "result", rename_all = "snake_case")
)]
pub enum MatchOutcome {
    InProgress,
    Winner { winning_seat: u8 },
    Draw,
}

/// Full two-round match state machine shared between Anchor and WASM.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct EngineMatchState {
    pub round_number: u8,
    pub cat_scores_by_seat: [u8; 2],
    pub round: RoundState,
    pub outcome: MatchOutcome,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct MatchTurnResult {
    pub completed_round_number: u8,
    pub round_transitioned_to_two: bool,
    pub match_outcome: MatchOutcome,
    pub turn_resolution: TurnResolution,
}

impl EngineMatchState {
    pub fn new(ruleset: &Ruleset) -> Result<Self, EngineError> {
        let round = RoundState::from_ruleset(ruleset)?;
        Ok(Self {
            round_number: 1,
            cat_scores_by_seat: [0, 0],
            round,
            outcome: MatchOutcome::InProgress,
        })
    }

    pub fn new_with_random_spawns(
        ruleset: &Ruleset,
        spawn_seed: u64,
    ) -> Result<Self, EngineError> {
        let mut round = RoundState::from_ruleset(ruleset)?;
        let (cat_sp, mouse_sp) = ruleset.pick_random_spawns(spawn_seed);
        round.cat_pos = cat_sp;
        round.mouse_pos = mouse_sp;
        Ok(Self {
            round_number: 1,
            cat_scores_by_seat: [0, 0],
            round,
            outcome: MatchOutcome::InProgress,
        })
    }

    pub const fn role_for_seat(&self, seat: u8) -> Role {
        match (self.round_number, seat) {
            (1, 0) => Role::Cat,
            (1, _) => Role::Mouse,
            (_, 0) => Role::Mouse,
            (_, _) => Role::Cat,
        }
    }

    pub const fn cat_seat(&self) -> u8 {
        if self.round_number == 1 {
            0
        } else {
            1
        }
    }

    /// Resolves one simultaneous turn given Seat 0's and Seat 1's plans plus `spin_seed_byte`,
    /// automatically swapping roles into Round 2 (with fresh random spawns!) or computing the final match outcome.
    pub fn play_turn(
        &mut self,
        ruleset: &Ruleset,
        seat_zero_plan: &TurnPlan,
        seat_one_plan: &TurnPlan,
        spin_seed_byte: u8,
    ) -> Result<MatchTurnResult, EngineError> {
        if self.outcome != MatchOutcome::InProgress {
            return Err(EngineError::MatchAlreadyFinished);
        }

        let (cat_plan, mouse_plan) = if self.round_number == 1 {
            (seat_zero_plan, seat_one_plan)
        } else {
            (seat_one_plan, seat_zero_plan)
        };

        let completed_round_number = self.round_number;
        let turn_resolution = resolve_and_apply_turn(
            &mut self.round,
            ruleset,
            cat_plan,
            mouse_plan,
            spin_seed_byte,
        )?;
        let mut round_transitioned_to_two = false;

        if let Some(score) = self.round.completed_score() {
            let active_cat_seat = usize::from(self.cat_seat());
            self.cat_scores_by_seat[active_cat_seat] = score;

            if self.round_number == 1 {
                let r1_end_cat = self.round.cat_pos;
                let r1_end_mouse = self.round.mouse_pos;
                self.round_number = 2;
                let mut next_round = RoundState::from_ruleset(ruleset)?;
                if ruleset.preset != GameModePreset::Custom {
                    let round2_seed = (u64::from(spin_seed_byte) << 24)
                        ^ (u64::from(score) << 16)
                        ^ (u64::from(r1_end_cat.row) << 12)
                        ^ (u64::from(r1_end_cat.col) << 8)
                        ^ (u64::from(r1_end_mouse.row) << 4)
                        ^ u64::from(r1_end_mouse.col)
                        ^ 0xD1B5_4A32_D192_ED03;
                    let (cat_sp, mouse_sp) = ruleset.pick_random_spawns(round2_seed);
                    next_round.cat_pos = cat_sp;
                    next_round.mouse_pos = mouse_sp;
                }
                self.round = next_round;
                round_transitioned_to_two = true;
            } else {
                let s0 = self.cat_scores_by_seat[0];
                let s1 = self.cat_scores_by_seat[1];
                self.outcome = if s0 < s1 {
                    MatchOutcome::Winner { winning_seat: 0 }
                } else if s1 < s0 {
                    MatchOutcome::Winner { winning_seat: 1 }
                } else {
                    MatchOutcome::Draw
                };
            }
        }

        Ok(MatchTurnResult {
            completed_round_number,
            round_transitioned_to_two,
            match_outcome: self.outcome,
            turn_resolution,
        })
    }
}
