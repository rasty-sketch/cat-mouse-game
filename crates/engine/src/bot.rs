use crate::{
    action::{AbilityAction, AbilityKind, TurnPlan},
    board::{Coord, Direction, Role},
    pipeline::{validate_turn_plan, RoundState},
    ruleset::Ruleset,
};

const CARDINAL_DIRS: [Direction; 4] = [
    Direction::Up,
    Direction::Down,
    Direction::Left,
    Direction::Right,
];

const MOUSE_ALL_DIRS: [Direction; 8] = [
    Direction::Up,
    Direction::Down,
    Direction::Left,
    Direction::Right,
    Direction::UpLeft,
    Direction::UpRight,
    Direction::DownLeft,
    Direction::DownRight,
];

fn mix_seed(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e3779b97f4a7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
    x ^ (x >> 31)
}

/// Tactical heuristic AI for Offline Practice Mode — plays both 8-direction Mouse (banking
/// multi-turn stamina & dodging traps/butter) and Kitchen Spin Cat (using all 6 spun powers!).
pub fn choose_tactical_bot_plan(
    round: &RoundState,
    ruleset: &Ruleset,
    role: Role,
    entropy: u64,
) -> TurnPlan {
    let rand_val = mix_seed(
        entropy
            ^ ((round.turn_number as u64) << 16)
            ^ ((round.cat_pos.row as u64) << 8)
            ^ (round.mouse_pos.col as u64),
    );

    match role {
        Role::Mouse => choose_mouse_plan(round, ruleset, rand_val),
        Role::Cat => choose_cat_plan(round, ruleset, rand_val),
    }
}

fn choose_mouse_plan(round: &RoundState, ruleset: &Ruleset, rand_val: u64) -> TurnPlan {
    let dist_to_cat = round.mouse_pos.manhattan_distance(round.cat_pos);

    // Bank uncapped stamina when safe (`dist >= 4`), saving it for high-danger bursts!
    if ruleset.mouse_stay_stamina && dist_to_cat >= 4 && (rand_val % 3 != 0) {
        let stay = TurnPlan::stay();
        if validate_turn_plan(round, ruleset, Role::Mouse, &stay).is_ok() {
            return stay;
        }
    }

    let candidate_dirs: &[Direction] = if ruleset.mouse_diagonal_movement {
        &MOUSE_ALL_DIRS
    } else {
        &CARDINAL_DIRS
    };

    let mut best_plan = TurnPlan::stay();
    let mut best_score = i32::MIN;

    // 1-step moves preserve banked stamina unless Cat is right on top of the Mouse!
    for (idx, d1) in candidate_dirs.iter().enumerate() {
        let single = TurnPlan::move_only(vec![*d1]);
        if let Ok(end1) = validate_turn_plan(round, ruleset, Role::Mouse, &single) {
            let score = score_mouse_tile(round, end1, ((rand_val >> idx) & 3) as i32);
            if score > best_score {
                best_score = score;
                best_plan = single;
            }

            // Spend 1 banked step for a 2-step burst if Cat is dangerously close (`dist <= 2`)!
            if round.mouse_bonus_moves > 0 && dist_to_cat <= 2 {
                for (jdx, d2) in candidate_dirs.iter().enumerate() {
                    let burst = TurnPlan::move_only(vec![*d1, *d2]);
                    if let Ok(end2) = validate_turn_plan(round, ruleset, Role::Mouse, &burst) {
                        let s2 = score_mouse_tile(
                            round,
                            end2,
                            ((rand_val >> ((idx + jdx) % 16)) & 3) as i32,
                        ) + 8;
                        if s2 > best_score {
                            best_score = s2;
                            best_plan = burst;
                        }
                    }
                }
            }
        }
    }

    best_plan
}

fn score_mouse_tile(round: &RoundState, candidate: Coord, jitter: i32) -> i32 {
    let mut score = i32::from(candidate.manhattan_distance(round.cat_pos)) * 12;
    if let Ok(cell) = round.board.cell(candidate) {
        if cell.is_trap() {
            score -= 500;
        } else if cell.is_butter() {
            score -= 35;
        }
    }
    for dir in CARDINAL_DIRS {
        if let Ok(next) = round.board.step_coord(candidate, dir) {
            if !round.board.cell(next).map(|c| c.is_blocked()).unwrap_or(true) {
                score += 3;
            }
        }
    }
    score + jitter
}

fn build_cat_chase_steps(round: &RoundState, step_budget: usize, rand_val: u64) -> (Vec<Direction>, Coord) {
    let mut steps = Vec::new();
    let mut cursor = round.cat_pos;

    for step_i in 0..step_budget {
        let mut best_dir = None;
        let mut best_dist = u8::MAX;

        for idx in 0..4 {
            let dir = CARDINAL_DIRS[(idx + (rand_val as usize) + step_i) % 4];
            if let Ok(next) = round.board.step_coord(cursor, dir) {
                if !round.board.cell(next).map(|c| c.is_blocked()).unwrap_or(true) {
                    let d = next.manhattan_distance(round.mouse_pos);
                    if d < best_dist {
                        best_dist = d;
                        best_dir = Some(dir);
                    }
                }
            }
        }

        if let Some(chosen) = best_dir {
            if let Ok(next) = round.board.step_coord(cursor, chosen) {
                steps.push(chosen);
                cursor = next;
                if cursor == round.mouse_pos {
                    break;
                }
            }
        } else {
            break;
        }
    }

    if steps.is_empty() {
        steps.push(Direction::Stay);
    }
    (steps, cursor)
}

fn choose_cat_plan(round: &RoundState, ruleset: &Ruleset, rand_val: u64) -> TurnPlan {
    // 1. Espresso Zoomies sprint if owned and Mouse is far!
    if round.cat_abilities.charges_of(AbilityKind::EspressoDash) > 0
        && round.cat_pos.manhattan_distance(round.mouse_pos) >= 3
    {
        let boosted = usize::from(round.cat_speed.saturating_add(ruleset.espresso_bonus_steps));
        let (sprint_steps, _) = build_cat_chase_steps(round, boosted, rand_val);
        let plan = TurnPlan::with_ability(sprint_steps, AbilityAction::EspressoDash);
        if validate_turn_plan(round, ruleset, Role::Cat, &plan).is_ok() {
            return plan;
        }
    }

    let (steps, cursor) = build_cat_chase_steps(round, usize::from(round.cat_speed), rand_val);

    // 2. Rolling Pin Bowl down a shared row or column!
    if round.cat_abilities.charges_of(AbilityKind::RollingPin) > 0 && cursor != round.mouse_pos {
        let pin_dir = if cursor.row == round.mouse_pos.row {
            Some(if round.mouse_pos.col > cursor.col {
                Direction::Right
            } else {
                Direction::Left
            })
        } else if cursor.col == round.mouse_pos.col {
            Some(if round.mouse_pos.row > cursor.row {
                Direction::Down
            } else {
                Direction::Up
            })
        } else {
            None
        };
        if let Some(direction) = pin_dir {
            let plan =
                TurnPlan::with_ability(steps.clone(), AbilityAction::RollingPin { direction });
            if validate_turn_plan(round, ruleset, Role::Cat, &plan).is_ok() {
                return plan;
            }
        }
    }

    // 3. Flying Slipper Snipe onto a likely Mouse escape tile!
    if round.cat_abilities.charges_of(AbilityKind::ShoeSnipe) > 0 && cursor != round.mouse_pos {
        for idx in 0..8 {
            let dir = MOUSE_ALL_DIRS[(idx + (rand_val as usize)) % 8];
            if let Ok(target) = round.board.step_coord(round.mouse_pos, dir) {
                let plan =
                    TurnPlan::with_ability(steps.clone(), AbilityAction::ShoeSnipe { target });
                if validate_turn_plan(round, ruleset, Role::Cat, &plan).is_ok() {
                    return plan;
                }
            }
        }
    }

    // 4. Place Mousetrap, Butter Slick, or Cheese Crate near Mouse's escape lanes!
    for (kind, builder) in [
        (
            AbilityKind::MouseTrap,
            (|target| AbilityAction::PlaceTrap { target }) as fn(Coord) -> AbilityAction,
        ),
        (AbilityKind::ButterSlick, |target| AbilityAction::ButterSlick {
            target,
        }),
        (AbilityKind::CheeseCrate, |target| AbilityAction::PlaceWall {
            target,
        }),
    ] {
        if round.cat_abilities.charges_of(kind) > 0 {
            for dir in MOUSE_ALL_DIRS {
                if let Ok(spot) = round.board.step_coord(round.mouse_pos, dir) {
                    let plan = TurnPlan::with_ability(steps.clone(), builder(spot));
                    if validate_turn_plan(round, ruleset, Role::Cat, &plan).is_ok() {
                        return plan;
                    }
                }
            }
        }
    }

    let base_plan = TurnPlan::move_only(steps);
    if validate_turn_plan(round, ruleset, Role::Cat, &base_plan).is_ok() {
        base_plan
    } else {
        TurnPlan::stay()
    }
}
