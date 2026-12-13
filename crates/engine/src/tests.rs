use crate::*;

#[test]
fn mouse_uncapped_stamina_banks_multiple_turns_and_persists_until_partially_spent() {
    let rules = Ruleset::kitchen_chaos();
    let mut round = RoundState::from_ruleset(&rules).unwrap();

    // Stay 3 times in a row -> bank reaches 3 (uncapped past 2!)
    for expected_bank in 1..=3 {
        let res = resolve_and_apply_turn(
            &mut round,
            &rules,
            &TurnPlan::stay(),
            &TurnPlan::stay(),
            0,
        )
        .unwrap();
        assert!(res.events.contains(&ReplayEvent::StaminaBanked {
            role: Role::Mouse,
            bonus_moves: expected_bank,
        }));
        assert_eq!(round.mouse_bonus_moves, expected_bank);
    }

    // Turn 4: Mouse takes a normal 1-step diagonal move (`UpLeft`) from (5,5) -> (4,4) -> spends 0 from bank! Bank stays 3!
    resolve_and_apply_turn(
        &mut round,
        &rules,
        &TurnPlan::stay(),
        &TurnPlan::move_only(vec![Direction::UpLeft]),
        0,
    )
    .unwrap();
    assert_eq!(round.mouse_pos, Coord::new(4, 4));
    assert_eq!(
        round.mouse_bonus_moves, 3,
        "1-step move must preserve all 3 banked stamina steps"
    );

    // Turn 5: Mouse moves 3 steps (`UpLeft`, `Up`, `Right` = 1 base + 2 banked) from (4,4) -> (2,4) -> bank drops from 3 to 1!
    resolve_and_apply_turn(
        &mut round,
        &rules,
        &TurnPlan::stay(),
        &TurnPlan::move_only(vec![Direction::UpLeft, Direction::Up, Direction::Right]),
        0,
    )
    .unwrap();
    assert_eq!(round.mouse_pos, Coord::new(2, 4));
    assert_eq!(
        round.mouse_bonus_moves, 1,
        "spending 2 extra steps from bank of 3 must leave 1 saved"
    );
}

#[test]
fn cat_cannot_move_diagonally_while_mouse_can_in_kitchen_chaos() {
    let rules = Ruleset::kitchen_chaos();
    let round = RoundState::from_ruleset(&rules).unwrap();

    assert_eq!(
        validate_turn_plan(
            &round,
            &rules,
            Role::Cat,
            &TurnPlan::move_only(vec![Direction::DownRight])
        ),
        Err(EngineError::DiagonalMovementNotAllowed)
    );
    assert!(validate_turn_plan(
        &round,
        &rules,
        Role::Mouse,
        &TurnPlan::move_only(vec![Direction::UpLeft])
    )
    .is_ok());
}

#[test]
fn kitchen_spin_schedule_triggers_after_turns_3_6_9_and_11_before_last_turn() {
    let rules = Ruleset::kitchen_chaos(); // max_turns = 12, spin_interval = 3, spin_before_final = true
    let spin_turns: Vec<u8> = (1..=12)
        .filter(|&t| rules.should_grant_spin_after_turn(t))
        .collect();

    // Completed turns 3, 6, 9 (every 3 turns) + completed turn 11 (right before last turn 12)!
    assert_eq!(spin_turns, vec![3, 6, 9, 11]);

    let mut round = RoundState::from_ruleset(&rules).unwrap();
    assert_eq!(round.cat_abilities.charges, [0; 6], "Cat starts Turn 1 with 0 powers");

    // Advance Turns 1, 2, 3 -> after Turn 3, spin seed `2` awards RollingPin (`index 2`)!
    for t in 1..=3 {
        let res = resolve_and_apply_turn(
            &mut round,
            &rules,
            &TurnPlan::stay(),
            &TurnPlan::stay(),
            2,
        )
        .unwrap();
        if t < 3 {
            assert!(!res
                .events
                .iter()
                .any(|e| matches!(e, ReplayEvent::KitchenSpinAwarded { .. })));
        } else {
            assert!(res.events.contains(&ReplayEvent::KitchenSpinAwarded {
                power: AbilityKind::RollingPin,
                new_charges: 1,
            }));
        }
    }
    assert_eq!(round.cat_abilities.charges_of(AbilityKind::RollingPin), 1);
}

#[test]
fn rolling_pin_catches_in_open_lane_and_crate_shields_mouse_by_smashing() {
    let rules = Ruleset::kitchen_chaos();
    let mut round = RoundState::from_ruleset(&rules).unwrap();
    round.cat_pos = Coord::new(2, 0);
    round.mouse_pos = Coord::new(2, 4);
    round.cat_abilities.grant(AbilityKind::RollingPin, 2);

    // Put a Cheese Crate at (2, 2) between Cat and Mouse -> Rolling Pin smashes crate & stops!
    round
        .board
        .set_cell(Coord::new(2, 2), CellState::Blocked { remaining_turns: 3 })
        .unwrap();

    let res1 = resolve_and_apply_turn(
        &mut round,
        &rules,
        &TurnPlan::with_ability(
            vec![Direction::Stay],
            AbilityAction::RollingPin {
                direction: Direction::Right,
            },
        ),
        &TurnPlan::stay(),
        0,
    )
    .unwrap();

    assert_eq!(round.status, RoundStatus::Active);
    assert!(round.board.cell(Coord::new(2, 2)).unwrap().is_empty());
    assert!(res1.events.contains(&ReplayEvent::RollingPinBowled {
        direction: Direction::Right,
        from: Coord::new(2, 0),
        to: Coord::new(2, 2),
        smashed_crate: Some(Coord::new(2, 2)),
        hit: false,
    }));

    // Next turn, lane is now clear -> Rolling Pin bowls all the way to (2, 4) and catches Mouse!
    let res2 = resolve_and_apply_turn(
        &mut round,
        &rules,
        &TurnPlan::with_ability(
            vec![Direction::Stay],
            AbilityAction::RollingPin {
                direction: Direction::Right,
            },
        ),
        &TurnPlan::stay(),
        0,
    )
    .unwrap();

    assert_eq!(
        res2.round_status,
        RoundStatus::CatCaughtMouse {
            turn: 2,
            reason: CatchReason::RollingPin,
        }
    );
}

#[test]
fn butter_slick_slides_mouse_diagonally_into_snap_mousetrap() {
    let rules = Ruleset::kitchen_chaos();
    let mut round = RoundState::from_ruleset(&rules).unwrap();
    round.cat_pos = Coord::new(0, 4);
    round.mouse_pos = Coord::new(3, 3);
    round.cat_abilities.grant(AbilityKind::ButterSlick, 1);

    // Pre-existing Mousetrap at (1, 1); Cat splashes Butter at (2, 2) on PreMove!
    // Mouse steps diagonally UpLeft from (3, 3) -> hits Butter at (2, 2) -> slides UpLeft into Trap at (1, 1)!
    round
        .board
        .set_cell(Coord::new(1, 1), CellState::MouseTrap { remaining_turns: 4 })
        .unwrap();

    let res = resolve_and_apply_turn(
        &mut round,
        &rules,
        &TurnPlan::with_ability(
            vec![Direction::Stay],
            AbilityAction::ButterSlick {
                target: Coord::new(2, 2),
            },
        ),
        &TurnPlan::move_only(vec![Direction::UpLeft]),
        0,
    )
    .unwrap();

    assert!(res.events.contains(&ReplayEvent::SlippedOnButter {
        from: Coord::new(2, 2),
        to: Coord::new(1, 1),
    }));
    assert!(res.events.contains(&ReplayEvent::TrapSnapped {
        at: Coord::new(1, 1)
    }));
    assert_eq!(
        res.round_status,
        RoundStatus::CatCaughtMouse {
            turn: 1,
            reason: CatchReason::MouseTrap,
        }
    );
}

#[test]
fn espresso_zoomies_grants_two_bonus_steps_for_cat_turn() {
    let rules = Ruleset::kitchen_chaos();
    let mut round = RoundState::from_ruleset(&rules).unwrap(); // Turn 1 base speed = 1, cat_pos = (1, 1)
    round.cat_abilities.grant(AbilityKind::EspressoDash, 1);

    // With EspressoDash, Cat can move 1 + 2 = 3 steps on Turn 1!
    let plan = TurnPlan::with_ability(
        vec![Direction::Right, Direction::Right, Direction::Down],
        AbilityAction::EspressoDash,
    );
    let res = resolve_and_apply_turn(&mut round, &rules, &plan, &TurnPlan::stay(), 0).unwrap();
    assert!(res
        .events
        .contains(&ReplayEvent::EspressoActivated { boosted_speed: 3 }));
    assert_eq!(round.cat_pos, Coord::new(2, 3));
    assert_eq!(round.cat_abilities.charges_of(AbilityKind::EspressoDash), 0);
}

#[test]
fn random_spawns_cover_any_square_and_guarantee_safe_distance() {
    let rules = Ruleset::kitchen_chaos();
    assert_eq!((rules.board_width, rules.board_height), (7, 7));

    let (min_man, min_cheb) = rules.min_spawn_separation();
    assert!(min_man >= 5 && min_cheb >= 3);

    let mut saw_cat_interior = false;
    let mut saw_mouse_interior = false;
    for seed in 1..=200u64 {
        let (cat, mouse) = rules.pick_random_spawns(seed);
        assert!(cat.row < 7 && cat.col < 7 && mouse.row < 7 && mouse.col < 7);
        assert!(cat.manhattan_distance(mouse) >= min_man);
        assert!(cat.chebyshev_distance(mouse) >= min_cheb);

        if (1..6).contains(&cat.row) && (1..6).contains(&cat.col) {
            saw_cat_interior = true;
        }
        if (1..6).contains(&mouse.row) && (1..6).contains(&mouse.col) {
            saw_mouse_interior = true;
        }
    }
    assert!(saw_cat_interior && saw_mouse_interior);
}

#[test]
fn tactical_bot_plays_full_kitchen_chaos_rounds_validly() {
    let rules = Ruleset::kitchen_chaos();
    let mut round = RoundState::from_ruleset(&rules).unwrap();

    for step in 0..12u64 {
        if round.status != RoundStatus::Active {
            break;
        }
        let cat_plan = choose_tactical_bot_plan(&round, &rules, Role::Cat, step * 17 + 3);
        let mouse_plan = choose_tactical_bot_plan(&round, &rules, Role::Mouse, step * 31 + 9);
        assert!(validate_turn_plan(&round, &rules, Role::Cat, &cat_plan).is_ok());
        assert!(validate_turn_plan(&round, &rules, Role::Mouse, &mouse_plan).is_ok());
        resolve_and_apply_turn(&mut round, &rules, &cat_plan, &mouse_plan, (step as u8) * 5)
            .unwrap();
    }
}

#[test]
fn multi_step_mouse_after_butter_slide_or_wall_bonk_never_soft_locks_out_of_bounds() {
    // 1) Mouse plans 2 steps Up from (2, 1); Cat places Butter on (1, 1) -> step 0 slides Mouse to (0, 1).
    // Step 1 (Up) from (0, 1) must gracefully clamp at the top frame instead of failing with OutOfBounds!
    let rules = Ruleset::kitchen_chaos();
    let mut round = RoundState::from_ruleset(&rules).unwrap();
    round.cat_pos = Coord::new(6, 6);
    round.mouse_pos = Coord::new(2, 1);
    round.mouse_bonus_moves = 2;
    round.cat_abilities.grant(AbilityKind::ButterSlick, 1);

    let cat_plan = TurnPlan::with_ability(
        vec![Direction::Stay],
        AbilityAction::ButterSlick {
            target: Coord::new(1, 1),
        },
    );
    let mouse_plan = TurnPlan::move_only(vec![Direction::Up, Direction::Up]);
    assert!(validate_turn_plan(&round, &rules, Role::Mouse, &mouse_plan).is_ok());

    let res = resolve_and_apply_turn(&mut round, &rules, &cat_plan, &mouse_plan, 0)
        .expect("butter slide hitting edge must never revert turn resolution");
    assert_eq!(round.mouse_pos, Coord::new(0, 1));
    assert!(res.events.contains(&ReplayEvent::SlippedOnButter {
        from: Coord::new(1, 1),
        to: Coord::new(0, 1),
    }));

    // 2) Mouse at (0, 1) plans [Down, UpRight]; Cat places Wall at (1, 1) -> step 0 bonks & stays at (0, 1).
    // Step 1 (UpRight) from (0, 1) would be row -1 -> must clamp safely instead of reverting!
    let mut round2 = RoundState::from_ruleset(&rules).unwrap();
    round2.cat_pos = Coord::new(6, 6);
    round2.mouse_pos = Coord::new(0, 1);
    round2.mouse_bonus_moves = 2;
    round2.cat_abilities.grant(AbilityKind::CheeseCrate, 1);

    let cat_wall = TurnPlan::with_ability(
        vec![Direction::Stay],
        AbilityAction::PlaceWall {
            target: Coord::new(1, 1),
        },
    );
    let mouse_zig = TurnPlan::move_only(vec![Direction::Down, Direction::UpRight]);
    assert!(validate_turn_plan(&round2, &rules, Role::Mouse, &mouse_zig).is_ok());

    let res2 = resolve_and_apply_turn(&mut round2, &rules, &cat_wall, &mouse_zig, 0)
        .expect("wall bonk shifting subsequent step to edge must never revert");
    assert_eq!(round2.mouse_pos, Coord::new(0, 1));
    assert!(res2.events.iter().any(|e| matches!(
        e,
        ReplayEvent::BonkedWall {
            role: Role::Mouse,
            ..
        }
    )));
}

#[test]
fn classic_ruleset_enforces_speed_ramp_crossing_catch_escape_score_and_role_swap() {
    let mut rules = Ruleset::classic();
    rules.preset = GameModePreset::Custom;
    rules.cat_spawn = Coord::new(1, 1);
    rules.mouse_spawn = Coord::new(1, 4);

    // Speed ramp: turns 1-2 => 1, turns 3-4 => 2, turns 5+ => 3
    assert_eq!(rules.cat_speed_for_turn(1), 1);
    assert_eq!(rules.cat_speed_for_turn(2), 1);
    assert_eq!(rules.cat_speed_for_turn(3), 2);
    assert_eq!(rules.cat_speed_for_turn(4), 2);
    assert_eq!(rules.cat_speed_for_turn(5), 3);
    assert_eq!(rules.cat_speed_for_turn(12), 3);

    // Crossing paths counts as a catch
    let mut m = EngineMatchState::new(&rules).unwrap();
    // Turn 1: Cat (1,1)->(1,2), Mouse (1,4)->(1,3)
    m.play_turn(
        &rules,
        &TurnPlan::move_only(vec![Direction::Right]),
        &TurnPlan::move_only(vec![Direction::Left]),
        0,
    )
    .unwrap();
    assert_eq!(m.round.cat_pos, Coord::new(1, 2));
    assert_eq!(m.round.mouse_pos, Coord::new(1, 3));

    // Turn 2: Cat Right -> (1,3), Mouse Left -> (1,2) => CrossedPaths catch on Turn 2!
    let r1_end = m
        .play_turn(
            &rules,
            &TurnPlan::move_only(vec![Direction::Right]),
            &TurnPlan::move_only(vec![Direction::Left]),
            0,
        )
        .unwrap();
    assert!(r1_end.round_transitioned_to_two);
    assert_eq!(m.cat_scores_by_seat[0], 2);
    assert_eq!(m.round_number, 2);
    assert_eq!(m.role_for_seat(0), Role::Mouse);
    assert_eq!(m.role_for_seat(1), Role::Cat);

    // Round 2: both stay all 12 turns -> Mouse escapes with score 13 -> Seat 0 wins (2 < 13)
    for _ in 1..=12 {
        m.play_turn(&rules, &TurnPlan::stay(), &TurnPlan::stay(), 0)
            .unwrap();
    }
    assert_eq!(m.cat_scores_by_seat, [2, 13]);
    assert_eq!(m.outcome, MatchOutcome::Winner { winning_seat: 0 });
}
