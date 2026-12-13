use cat_mouse_engine::{
    choose_tactical_bot_plan, compute_turn_commitment, validate_turn_plan, AbilityAction,
    AbilityKind, Coord, Direction, EngineMatchState, Role, RoundState, Ruleset, TurnPlan,
    MAX_STEPS_PER_TURN,
};
use serde::Serialize;
use wasm_bindgen::prelude::*;

#[derive(Serialize)]
struct ValidationReply {
    ok: bool,
    end_coord: Option<Coord>,
    error: Option<String>,
}

#[derive(Serialize)]
struct LegalTargetsReply {
    projected_pos: Coord,
    remaining_steps: u8,
    can_stay: bool,
    next_step_tiles: Vec<(Direction, Coord)>,
    placeable_tiles: Vec<Coord>,
    snipe_tiles: Vec<Coord>,
    rolling_pin_dirs: Vec<Direction>,
}

#[derive(Serialize)]
struct LocalTurnReply {
    match_state: EngineMatchState,
    completed_round_number: u8,
    round_transitioned_to_two: bool,
    events: Vec<cat_mouse_engine::ReplayEvent>,
}

fn parse_role(role: &str) -> Result<Role, String> {
    match role {
        "cat" | "Cat" => Ok(Role::Cat),
        "mouse" | "Mouse" => Ok(Role::Mouse),
        _ => Err(format!("unknown role: {role}")),
    }
}

#[wasm_bindgen]
pub fn build_ruleset(preset: &str, width: u8, height: u8, seed: u32) -> Result<String, JsValue> {
    let base = match preset {
        "classic" => Ruleset::classic(),
        _ => Ruleset::kitchen_chaos(),
    };
    let sized = if width == base.board_width && height == base.board_height {
        base
    } else {
        base.with_board_size(width, height)
            .map_err(|e| JsValue::from_str(&e.to_string()))?
    };
    let ruleset = sized.with_randomized_spawns(u64::from(seed));
    serde_json::to_string(&ruleset).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn create_local_match(ruleset_json: &str, seed: u32) -> Result<String, JsValue> {
    let ruleset: Ruleset =
        serde_json::from_str(ruleset_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let state = EngineMatchState::new_with_random_spawns(&ruleset, u64::from(seed))
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    serde_json::to_string(&state).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn validate_player_plan(
    round_json: &str,
    ruleset_json: &str,
    role_str: &str,
    plan_json: &str,
) -> Result<String, JsValue> {
    let round: RoundState =
        serde_json::from_str(round_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let ruleset: Ruleset =
        serde_json::from_str(ruleset_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let role = parse_role(role_str).map_err(|e| JsValue::from_str(&e))?;
    let plan: TurnPlan =
        serde_json::from_str(plan_json).map_err(|e| JsValue::from_str(&e.to_string()))?;

    let reply = match validate_turn_plan(&round, &ruleset, role, &plan) {
        Ok(end_coord) => ValidationReply {
            ok: true,
            end_coord: Some(end_coord),
            error: None,
        },
        Err(err) => ValidationReply {
            ok: false,
            end_coord: None,
            error: Some(err.to_string()),
        },
    };
    serde_json::to_string(&reply).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn compute_legal_targets(
    round_json: &str,
    ruleset_json: &str,
    role_str: &str,
    queued_steps_json: &str,
    espresso_active: bool,
) -> Result<String, JsValue> {
    let round: RoundState =
        serde_json::from_str(round_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let ruleset: Ruleset =
        serde_json::from_str(ruleset_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let role = parse_role(role_str).map_err(|e| JsValue::from_str(&e))?;
    let queued_steps: Vec<Direction> =
        serde_json::from_str(queued_steps_json).map_err(|e| JsValue::from_str(&e.to_string()))?;

    let extra_cat = if role == Role::Cat
        && espresso_active
        && round.cat_abilities.charges_of(AbilityKind::EspressoDash) > 0
    {
        ruleset.espresso_bonus_steps
    } else {
        0
    };
    let budget = round
        .movement_budget(role)
        .saturating_add(extra_cat)
        .min(MAX_STEPS_PER_TURN as u8);

    let mut cursor = match role {
        Role::Cat => round.cat_pos,
        Role::Mouse => round.mouse_pos,
    };
    for step in &queued_steps {
        if let Ok(next) = round.board.step_coord(cursor, *step) {
            cursor = next;
        }
    }

    let has_stay = queued_steps.contains(&Direction::Stay);
    let remaining_steps = if has_stay {
        0
    } else {
        budget.saturating_sub(queued_steps.len() as u8)
    };

    let candidate_dirs: &[Direction] = if role == Role::Mouse && ruleset.mouse_diagonal_movement {
        &[
            Direction::Up,
            Direction::Down,
            Direction::Left,
            Direction::Right,
            Direction::UpLeft,
            Direction::UpRight,
            Direction::DownLeft,
            Direction::DownRight,
        ]
    } else {
        &[
            Direction::Up,
            Direction::Down,
            Direction::Left,
            Direction::Right,
        ]
    };

    let mut next_step_tiles = Vec::new();
    if remaining_steps > 0 {
        for dir in candidate_dirs {
            if let Ok(next) = round.board.step_coord(cursor, *dir) {
                if !round.board.cell(next).map(|c| c.is_blocked()).unwrap_or(true) {
                    next_step_tiles.push((*dir, next));
                }
            }
        }
    }

    let mut placeable_tiles = Vec::new();
    let mut snipe_tiles = Vec::new();
    let mut rolling_pin_dirs = Vec::new();

    if role == Role::Cat {
        for row in 0..round.board.height {
            for col in 0..round.board.width {
                let target = Coord::new(row, col);
                if target != round.cat_pos
                    && target != round.mouse_pos
                    && round.board.cell(target).map(|c| c.is_empty()).unwrap_or(false)
                {
                    placeable_tiles.push(target);
                }
                let dist = cursor.manhattan_distance(target);
                if dist >= ruleset.snipe_min_range && dist <= ruleset.snipe_max_range {
                    snipe_tiles.push(target);
                }
            }
        }

        if round.cat_abilities.charges_of(AbilityKind::RollingPin) > 0 {
            for dir in [
                Direction::Up,
                Direction::Down,
                Direction::Left,
                Direction::Right,
            ] {
                if round.board.step_coord(cursor, dir).is_ok() {
                    rolling_pin_dirs.push(dir);
                }
            }
        }
        let _ = AbilityAction::EspressoDash;
    }

    let reply = LegalTargetsReply {
        projected_pos: cursor,
        remaining_steps,
        can_stay: queued_steps.is_empty(),
        next_step_tiles,
        placeable_tiles,
        snipe_tiles,
        rolling_pin_dirs,
    };
    serde_json::to_string(&reply).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn choose_bot_plan_json(
    round_json: &str,
    ruleset_json: &str,
    role_str: &str,
    entropy: u32,
) -> Result<String, JsValue> {
    let round: RoundState =
        serde_json::from_str(round_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let ruleset: Ruleset =
        serde_json::from_str(ruleset_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let role = parse_role(role_str).map_err(|e| JsValue::from_str(&e))?;
    let plan = choose_tactical_bot_plan(&round, &ruleset, role, u64::from(entropy));
    serde_json::to_string(&plan).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn play_local_turn(
    match_json: &str,
    ruleset_json: &str,
    seat0_plan_json: &str,
    seat1_plan_json: &str,
    spin_seed_byte: u8,
) -> Result<String, JsValue> {
    let mut match_state: EngineMatchState =
        serde_json::from_str(match_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let ruleset: Ruleset =
        serde_json::from_str(ruleset_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let seat0: TurnPlan =
        serde_json::from_str(seat0_plan_json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    let seat1: TurnPlan =
        serde_json::from_str(seat1_plan_json).map_err(|e| JsValue::from_str(&e.to_string()))?;

    let outcome = match_state
        .play_turn(&ruleset, &seat0, &seat1, spin_seed_byte)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;

    let reply = LocalTurnReply {
        match_state,
        completed_round_number: outcome.completed_round_number,
        round_transitioned_to_two: outcome.round_transitioned_to_two,
        events: outcome.turn_resolution.events,
    };
    serde_json::to_string(&reply).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn compute_commitment_bytes(
    match_pubkey: &[u8],
    round_number: u8,
    turn_number: u8,
    seat: u8,
    plan_json: &str,
    salt: &[u8],
) -> Result<Vec<u8>, JsValue> {
    let match_arr: [u8; 32] = match_pubkey
        .try_into()
        .map_err(|_| JsValue::from_str("match_pubkey must be 32 bytes"))?;
    let salt_arr: [u8; 32] = salt
        .try_into()
        .map_err(|_| JsValue::from_str("salt must be 32 bytes"))?;
    let plan: TurnPlan =
        serde_json::from_str(plan_json).map_err(|e| JsValue::from_str(&e.to_string()))?;

    let digest =
        compute_turn_commitment(&match_arr, round_number, turn_number, seat, &plan, &salt_arr);
    Ok(digest.to_vec())
}
