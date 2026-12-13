use crate::{
    abilities::{
        ability_phase, execute_post_move_ability, execute_pre_move_ability, validate_ability,
        AbilityPhase, CatAbilityState,
    },
    action::{AbilityAction, AbilityKind, TurnPlan, MAX_STEPS_PER_TURN},
    board::{Board, CellState, Coord, Direction, Role, MAX_BOARD_DIM},
    error::EngineError,
    replay::{CatchReason, ReplayEvent},
    ruleset::Ruleset,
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
    serde(tag = "state", rename_all = "snake_case")
)]
pub enum RoundStatus {
    Active,
    CatCaughtMouse {
        turn: u8,
        reason: CatchReason,
    },
    MouseEscaped {
        score: u8,
    },
}

/// Complete state of a single Cat-vs-Mouse chase round.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct RoundState {
    pub turn_number: u8,
    pub cat_speed: u8,
    pub cat_pos: Coord,
    pub mouse_pos: Coord,
    /// Uncapped persistent stamina bank earned by `Stay`ing (`1` free base step + `mouse_bonus_moves`).
    pub mouse_bonus_moves: u8,
    /// Spun Kitchen Power tokens owned by the Cat in this round.
    pub cat_abilities: CatAbilityState,
    pub board: Board,
    pub status: RoundStatus,
}

impl RoundState {
    pub fn from_ruleset(ruleset: &Ruleset) -> Result<Self, EngineError> {
        ruleset.validate()?;
        let board = Board::new(ruleset.board_width, ruleset.board_height)?;
        Ok(Self {
            turn_number: 1,
            cat_speed: ruleset.cat_speed_for_turn(1),
            cat_pos: ruleset.cat_spawn,
            mouse_pos: ruleset.mouse_spawn,
            mouse_bonus_moves: 0,
            cat_abilities: CatAbilityState::empty(),
            board,
            status: RoundStatus::Active,
        })
    }

    pub const fn movement_budget(&self, role: Role) -> u8 {
        match role {
            Role::Cat => self.cat_speed,
            Role::Mouse => 1u8.saturating_add(self.mouse_bonus_moves),
        }
    }

    pub const fn completed_score(&self) -> Option<u8> {
        match self.status {
            RoundStatus::Active => None,
            RoundStatus::CatCaughtMouse { turn, .. } => Some(turn),
            RoundStatus::MouseEscaped { score } => Some(score),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "anchor",
    derive(AnchorSerialize, AnchorDeserialize, InitSpace)
)]
#[cfg_attr(not(feature = "anchor"), derive(BorshSerialize, BorshDeserialize))]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct TurnResolution {
    pub resolved_turn: u8,
    pub cat_end: Coord,
    pub mouse_end: Coord,
    pub round_status: RoundStatus,
    #[cfg_attr(feature = "anchor", max_len(32))]
    pub events: Vec<ReplayEvent>,
}

/// Pure, side-effect-free validation of a player's `TurnPlan`.
pub fn validate_turn_plan(
    round: &RoundState,
    ruleset: &Ruleset,
    role: Role,
    plan: &TurnPlan,
) -> Result<Coord, EngineError> {
    if round.status != RoundStatus::Active {
        return Err(EngineError::RoundNotActive);
    }
    if plan.steps.is_empty() {
        return Err(EngineError::EmptyMovementPath);
    }

    let espresso_boost = if role == Role::Cat
        && matches!(plan.ability, Some(AbilityAction::EspressoDash))
    {
        ruleset.espresso_bonus_steps
    } else {
        0
    };
    let budget = usize::from(round.movement_budget(role).saturating_add(espresso_boost))
        .min(MAX_STEPS_PER_TURN);

    if plan.steps.len() > budget {
        return Err(EngineError::MovementExceedsBudget);
    }

    let has_stay = plan.steps.contains(&Direction::Stay);
    if has_stay && plan.steps.len() > 1 {
        return Err(EngineError::InvalidStayCombination);
    }

    let self_placed_wall = match (role, &plan.ability) {
        (Role::Cat, Some(AbilityAction::PlaceWall { target })) => Some(*target),
        _ => None,
    };

    let mut cursor = match role {
        Role::Cat => round.cat_pos,
        Role::Mouse => round.mouse_pos,
    };

    for dir in &plan.steps {
        if dir.is_diagonal() && (role != Role::Mouse || !ruleset.mouse_diagonal_movement) {
            return Err(EngineError::DiagonalMovementNotAllowed);
        }
        let next = round.board.step_coord(cursor, *dir)?;
        if *dir != Direction::Stay
            && (round.board.cell(next)?.is_blocked() || self_placed_wall == Some(next))
        {
            return Err(EngineError::PathBlockedByExistingWall);
        }
        cursor = next;
    }

    if let Some(ability) = &plan.ability {
        validate_ability(
            ability,
            role,
            ruleset,
            &round.board,
            &round.cat_abilities,
            round.cat_pos,
            round.mouse_pos,
            cursor,
        )?;
    }

    Ok(cursor)
}

/// Executes the deterministic 4-stage turn pipeline (`PreMove -> Movement -> PostMove -> EndOfTurn`)
/// including Mouse 8-direction movement, Butter sliding, Mousetraps, Rolling Pin crate-smashing,
/// uncapped partial-spend Mouse stamina, and the periodic Kitchen Spin wheel!
pub fn resolve_and_apply_turn(
    round: &mut RoundState,
    ruleset: &Ruleset,
    cat_plan: &TurnPlan,
    mouse_plan: &TurnPlan,
    spin_seed_byte: u8,
) -> Result<TurnResolution, EngineError> {
    validate_turn_plan(round, ruleset, Role::Cat, cat_plan)?;
    validate_turn_plan(round, ruleset, Role::Mouse, mouse_plan)?;

    let resolved_turn = round.turn_number;
    let mouse_chose_stay = mouse_plan.steps.as_slice() == [Direction::Stay];
    let mut events = Vec::new();

    // --- Stage 1: PreMove Abilities (Crate, Butter, Trap, Espresso) ---
    if let Some(ability) = &cat_plan.ability {
        if ability_phase(ability) == AbilityPhase::PreMove {
            execute_pre_move_ability(
                ability,
                ruleset,
                round.cat_speed,
                &mut round.board,
                &mut round.cat_abilities,
                &mut events,
            )?;
        }
    }

    // --- Stage 2: Simultaneous Step-by-Step Movement (with Butter Slide & Trap Snap) ---
    let mut cat_pos = round.cat_pos;
    let mut mouse_pos = round.mouse_pos;
    let mut catch: Option<(Coord, CatchReason)> = None;

    let max_steps = cat_plan.steps.len().max(mouse_plan.steps.len());
    for step_idx in 0..max_steps {
        let cat_step_dir = cat_plan.steps.get(step_idx).copied();
        let mouse_step_dir = mouse_plan.steps.get(step_idx).copied();

        let mut next_cat = if let Some(dir) = cat_step_dir {
            round.board.step_coord(cat_pos, dir).unwrap_or(cat_pos)
        } else {
            cat_pos
        };

        let mut next_mouse = if let Some(dir) = mouse_step_dir {
            round.board.step_coord(mouse_pos, dir).unwrap_or(mouse_pos)
        } else {
            mouse_pos
        };

        if next_mouse != mouse_pos && round.board.cell(next_mouse)?.is_blocked() {
            events.push(ReplayEvent::BonkedWall {
                role: Role::Mouse,
                from: mouse_pos,
                blocked_tile: next_mouse,
            });
            next_mouse = mouse_pos;
        }
        if next_cat != cat_pos && round.board.cell(next_cat)?.is_blocked() {
            events.push(ReplayEvent::BonkedWall {
                role: Role::Cat,
                from: cat_pos,
                blocked_tile: next_cat,
            });
            next_cat = cat_pos;
        }

        // Same-Tile Collision
        if next_cat == next_mouse {
            cat_pos = next_cat;
            mouse_pos = next_mouse;
            events.push(ReplayEvent::StepMoved {
                step_index: step_idx as u8,
                cat: cat_pos,
                mouse: mouse_pos,
            });
            events.push(ReplayEvent::Caught {
                at: cat_pos,
                reason: CatchReason::DirectCollision,
            });
            catch = Some((cat_pos, CatchReason::DirectCollision));
            break;
        }

        // Crossing-Paths Swap
        let crossed = next_cat == mouse_pos && next_mouse == cat_pos;
        if crossed {
            if ruleset.crossing_is_catch {
                cat_pos = next_cat;
                mouse_pos = next_mouse;
                events.push(ReplayEvent::StepMoved {
                    step_index: step_idx as u8,
                    cat: cat_pos,
                    mouse: mouse_pos,
                });
                events.push(ReplayEvent::Caught {
                    at: cat_pos,
                    reason: CatchReason::CrossedPaths,
                });
                catch = Some((cat_pos, CatchReason::CrossedPaths));
                break;
            } else {
                next_cat = cat_pos;
                next_mouse = mouse_pos;
            }
        }

        let mouse_actually_entered_new_tile = next_mouse != mouse_pos;
        cat_pos = next_cat;
        mouse_pos = next_mouse;
        events.push(ReplayEvent::StepMoved {
            step_index: step_idx as u8,
            cat: cat_pos,
            mouse: mouse_pos,
        });

        // Check Snap Mousetrap on Mouse's stepped square
        if mouse_actually_entered_new_tile && round.board.cell(mouse_pos)?.is_trap() {
            round.board.set_cell(mouse_pos, CellState::Empty)?;
            events.push(ReplayEvent::TrapSnapped { at: mouse_pos });
            events.push(ReplayEvent::Caught {
                at: mouse_pos,
                reason: CatchReason::MouseTrap,
            });
            catch = Some((mouse_pos, CatchReason::MouseTrap));
            break;
        }

        // Check Melted Butter Slick slide along the Mouse's movement vector!
        if mouse_actually_entered_new_tile {
            if let Some(slide_dir) = mouse_step_dir {
                if slide_dir != Direction::Stay {
                    for _ in 0..MAX_BOARD_DIM {
                        if !round.board.cell(mouse_pos)?.is_butter() {
                            break;
                        }
                        let Ok(slide_next) = round.board.step_coord(mouse_pos, slide_dir) else {
                            break;
                        };
                        if round.board.cell(slide_next)?.is_blocked() {
                            break;
                        }
                        let from_tile = mouse_pos;
                        mouse_pos = slide_next;
                        events.push(ReplayEvent::SlippedOnButter {
                            from: from_tile,
                            to: mouse_pos,
                        });

                        if mouse_pos == cat_pos {
                            events.push(ReplayEvent::Caught {
                                at: mouse_pos,
                                reason: CatchReason::DirectCollision,
                            });
                            catch = Some((mouse_pos, CatchReason::DirectCollision));
                            break;
                        }
                        if round.board.cell(mouse_pos)?.is_trap() {
                            round.board.set_cell(mouse_pos, CellState::Empty)?;
                            events.push(ReplayEvent::TrapSnapped { at: mouse_pos });
                            events.push(ReplayEvent::Caught {
                                at: mouse_pos,
                                reason: CatchReason::MouseTrap,
                            });
                            catch = Some((mouse_pos, CatchReason::MouseTrap));
                            break;
                        }
                    }
                    if catch.is_some() {
                        break;
                    }
                }
            }
        }
    }

    // --- Stage 3: PostMove Abilities (Slipper Snipe & Rolling Pin Bowl) ---
    if catch.is_none() {
        if let Some(ability) = &cat_plan.ability {
            if ability_phase(ability) == AbilityPhase::PostMove {
                catch = execute_post_move_ability(
                    ability,
                    ruleset,
                    &mut round.board,
                    &mut round.cat_abilities,
                    cat_pos,
                    mouse_pos,
                    &mut events,
                )?;
            }
        }
    } else if let Some(ability) = &cat_plan.ability {
        // If Cat already caught the Mouse mid-movement, still deduct the committed PostMove token cleanly
        if ability_phase(ability) == AbilityPhase::PostMove {
            let _ = round.cat_abilities.consume_one(ability.kind());
        }
    }

    round.cat_pos = cat_pos;
    round.mouse_pos = mouse_pos;

    if let Some((_, reason)) = catch {
        round.status = RoundStatus::CatCaughtMouse {
            turn: resolved_turn,
            reason,
        };
        return Ok(TurnResolution {
            resolved_turn,
            cat_end: cat_pos,
            mouse_end: mouse_pos,
            round_status: round.status,
            events,
        });
    }

    // --- Stage 4: EndOfTurn Escape, Hazard Decay, Persistent Stamina & Kitchen Spin! ---
    if resolved_turn >= ruleset.max_turns {
        let escape_score = ruleset.max_turns.saturating_add(1);
        round.status = RoundStatus::MouseEscaped {
            score: escape_score,
        };
        events.push(ReplayEvent::MouseEscaped {
            surviving_turn: resolved_turn,
        });
        return Ok(TurnResolution {
            resolved_turn,
            cat_end: cat_pos,
            mouse_end: mouse_pos,
            round_status: round.status,
            events,
        });
    }

    for expired in round.board.tick_hazards_and_obstacles() {
        events.push(ReplayEvent::TileHazardExpired { target: expired });
    }

    // Uncapped, persistent, partial-spend Mouse Stamina Bank!
    if ruleset.mouse_stay_stamina {
        if mouse_chose_stay {
            round.mouse_bonus_moves = round.mouse_bonus_moves.saturating_add(1);
            events.push(ReplayEvent::StaminaBanked {
                role: Role::Mouse,
                bonus_moves: round.mouse_bonus_moves,
            });
        } else {
            let extra_steps_spent = (mouse_plan.steps.len() as u8).saturating_sub(1);
            round.mouse_bonus_moves = round.mouse_bonus_moves.saturating_sub(extra_steps_spent);
        }
    }

    // Periodic + Pre-Final-Turn Random Kitchen Spin!
    if ruleset.should_grant_spin_after_turn(resolved_turn) {
        let awarded = AbilityKind::from_spin_byte(spin_seed_byte);
        let new_charges = round.cat_abilities.grant(awarded, 1);
        events.push(ReplayEvent::KitchenSpinAwarded {
            power: awarded,
            new_charges,
        });
    }

    round.turn_number = resolved_turn + 1;
    round.cat_speed = ruleset.cat_speed_for_turn(round.turn_number);
    round.status = RoundStatus::Active;

    Ok(TurnResolution {
        resolved_turn,
        cat_end: cat_pos,
        mouse_end: mouse_pos,
        round_status: round.status,
        events,
    })
}
