use std::path::PathBuf;

use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use cat_mouse::{
    constants::{
        CONFIG_SEED, MATCH_SEED, MPL_CORE_PROGRAM_ID, OUTFIT_BANDIT_BANDANA, OUTFIT_CHEF_TOQUE,
        OUTFIT_CLAIM_SEED, OUTFIT_COZY_NIGHTCAP, OUTFIT_NONE, VAULT_SEED,
    },
    errors::CatMouseError,
    instructions::{CreateMatchArgs, InitializeConfigArgs, JoinMatchArgs, UpdateConfigArgs},
    state::{CommitRevealPhase, GlobalConfig, MatchAccount, MatchLifecycle},
};
use cat_mouse_engine::{
    compute_turn_commitment, Coord, Direction, GameModePreset, MatchOutcome, Ruleset, TurnPlan,
};
use litesvm::LiteSVM;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_pubkey::Pubkey;
use solana_signer::Signer;
use solana_transaction::Transaction;

const SYSTEM_PROGRAM_ID: Pubkey = Pubkey::from_str_const("11111111111111111111111111111111");

fn program_id() -> Pubkey {
    Pubkey::new_from_array(cat_mouse::ID.to_bytes())
}

fn mpl_core_id() -> Pubkey {
    Pubkey::new_from_array(MPL_CORE_PROGRAM_ID.to_bytes())
}

fn to_anchor_pk(pk: Pubkey) -> anchor_lang::prelude::Pubkey {
    anchor_lang::prelude::Pubkey::new_from_array(pk.to_bytes())
}

fn from_anchor_pk(pk: anchor_lang::prelude::Pubkey) -> Pubkey {
    Pubkey::new_from_array(pk.to_bytes())
}

fn convert_ix(
    accounts: impl ToAccountMetas,
    data: impl InstructionData,
) -> Instruction {
    let metas = accounts
        .to_account_metas(None)
        .into_iter()
        .map(|m| solana_instruction::AccountMeta {
            pubkey: from_anchor_pk(m.pubkey),
            is_signer: m.is_signer,
            is_writable: m.is_writable,
        })
        .collect();
    Instruction {
        program_id: program_id(),
        accounts: metas,
        data: data.data(),
    }
}

fn setup_svm() -> (LiteSVM, Keypair, Pubkey, Pubkey, Pubkey) {
    let mut svm = LiteSVM::new();

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let cat_mouse_so = manifest_dir.join("../../target/deploy/cat_mouse.so");
    let mpl_core_so = manifest_dir.join("tests/fixtures/mpl_core.so");

    let prog_bytes = std::fs::read(&cat_mouse_so).expect("target/deploy/cat_mouse.so must exist (run anchor build)");
    let mpl_bytes = std::fs::read(&mpl_core_so).expect("tests/fixtures/mpl_core.so must exist");

    svm.add_program(program_id(), &prog_bytes).unwrap();
    svm.add_program(mpl_core_id(), &mpl_bytes).unwrap();

    let admin = Keypair::new();
    let treasury = Keypair::new();
    let collection = Keypair::new();
    svm.airdrop(&admin.pubkey(), 10_000_000_000).unwrap();

    let (config_pda, _) = Pubkey::find_program_address(&[CONFIG_SEED], &program_id());

    let init_ix = convert_ix(
        cat_mouse::accounts::InitializeConfig {
            admin: to_anchor_pk(admin.pubkey()),
            treasury: to_anchor_pk(treasury.pubkey()),
            config: to_anchor_pk(config_pda),
            outfit_collection: to_anchor_pk(collection.pubkey()),
            mpl_core_program: MPL_CORE_PROGRAM_ID,
            system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
        },
        cat_mouse::instruction::InitializeConfig {
            args: InitializeConfigArgs {
                fee_bps: 0,
                default_join_timeout_secs: 300,
                default_turn_timeout_secs: 60,
                collection_name: "Cat & Mouse Tabletop Outfits".to_owned(),
                collection_uri: "https://catmouse.tabletop.local/collection.json".to_owned(),
            },
        },
    );

    let tx = Transaction::new_signed_with_payer(
        &[init_ix],
        Some(&admin.pubkey()),
        &[&admin, &collection],
        svm.latest_blockhash(),
    );
    svm.send_transaction(tx).expect("initialize_config should succeed");

    (svm, admin, treasury.pubkey(), config_pda, collection.pubkey())
}

fn load_match(svm: &LiteSVM, match_pda: &Pubkey) -> MatchAccount {
    let acc = svm.get_account(match_pda).expect("match account exists");
    let mut slice: &[u8] = &acc.data;
    MatchAccount::try_deserialize(&mut slice).expect("deserialize MatchAccount")
}

fn warp_clock(svm: &mut LiteSVM, delta_secs: i64) {
    let mut clock = svm.get_sysvar::<solana_clock::Clock>();
    clock.unix_timestamp += delta_secs;
    clock.slot += (delta_secs.max(1) as u64) * 2;
    svm.set_sysvar(&clock);
    svm.expire_blockhash();
}

fn step_cat_toward(from: Coord, to: Coord, max_steps: u8) -> TurnPlan {
    if max_steps == 0 || from == to {
        return TurnPlan::stay();
    }
    let mut cur = from;
    let mut steps = Vec::new();
    while (steps.len() as u8) < max_steps && cur != to {
        if cur.row < to.row {
            cur.row += 1;
            steps.push(Direction::Down);
        } else if cur.row > to.row {
            cur.row -= 1;
            steps.push(Direction::Up);
        } else if cur.col < to.col {
            cur.col += 1;
            steps.push(Direction::Right);
        } else if cur.col > to.col {
            cur.col -= 1;
            steps.push(Direction::Left);
        }
    }
    if steps.is_empty() {
        TurnPlan::stay()
    } else {
        TurnPlan::move_only(steps)
    }
}

fn pick_safe_diagonal_step(mouse: Coord, cat: Coord, width: u8, height: u8) -> Direction {
    let candidates = [
        Direction::UpLeft,
        Direction::UpRight,
        Direction::DownLeft,
        Direction::DownRight,
    ];
    candidates
        .into_iter()
        .filter_map(|d| {
            let (dr, dc) = d.delta();
            let nr = i16::from(mouse.row) + i16::from(dr);
            let nc = i16::from(mouse.col) + i16::from(dc);
            if nr >= 0 && nr < i16::from(height) && nc >= 0 && nc < i16::from(width) {
                let next = Coord::new(nr as u8, nc as u8);
                Some((d, next.manhattan_distance(cat)))
            } else {
                None
            }
        })
        .max_by_key(|(_, dist)| *dist)
        .map(|(d, _)| d)
        .unwrap()
}

#[test]
fn uc01_and_uc02_config_and_mpl_core_starter_outfit_claim() {
    let (mut svm, _admin, _treasury, config_pda, collection_pk) = setup_svm();

    let player = Keypair::new();
    let asset = Keypair::new();
    svm.airdrop(&player.pubkey(), 5_000_000_000).unwrap();

    let (receipt_pda, _) = Pubkey::find_program_address(
        &[OUTFIT_CLAIM_SEED, player.pubkey().as_ref()],
        &program_id(),
    );

    let claim_ix = convert_ix(
        cat_mouse::accounts::ClaimStarterOutfit {
            player: to_anchor_pk(player.pubkey()),
            config: to_anchor_pk(config_pda),
            claim_receipt: to_anchor_pk(receipt_pda),
            outfit_asset: to_anchor_pk(asset.pubkey()),
            outfit_collection: to_anchor_pk(collection_pk),
            mpl_core_program: MPL_CORE_PROGRAM_ID,
            system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
        },
        cat_mouse::instruction::ClaimStarterOutfit {
            style_id: OUTFIT_CHEF_TOQUE,
        },
    );

    let tx = Transaction::new_signed_with_payer(
        &[claim_ix],
        Some(&player.pubkey()),
        &[&player, &asset],
        svm.latest_blockhash(),
    );
    svm.send_transaction(tx).expect("claim_starter_outfit should mint mpl-core NFT");

    // Verify genuine Metaplex Core AssetV1 ownership
    let asset_acc = svm.get_account(&asset.pubkey()).expect("mpl-core asset created");
    assert_eq!(asset_acc.owner, mpl_core_id());
    assert_eq!(asset_acc.data[0], 1); // Key::AssetV1

    // Second starter claim by the same wallet must be rejected!
    let second_asset = Keypair::new();
    let dup_ix = convert_ix(
        cat_mouse::accounts::ClaimStarterOutfit {
            player: to_anchor_pk(player.pubkey()),
            config: to_anchor_pk(config_pda),
            claim_receipt: to_anchor_pk(receipt_pda),
            outfit_asset: to_anchor_pk(second_asset.pubkey()),
            outfit_collection: to_anchor_pk(collection_pk),
            mpl_core_program: MPL_CORE_PROGRAM_ID,
            system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
        },
        cat_mouse::instruction::ClaimStarterOutfit {
            style_id: OUTFIT_CHEF_TOQUE,
        },
    );
    let dup_tx = Transaction::new_signed_with_payer(
        &[dup_ix],
        Some(&player.pubkey()),
        &[&player, &second_asset],
        svm.latest_blockhash(),
    );
    assert!(svm.send_transaction(dup_tx).is_err(), "duplicate starter outfit claim must fail");
}

#[test]
fn uc03_to_uc06_full_wagered_kitchen_chaos_match_with_session_keys_batching_and_auto_payout() {
    let (mut svm, admin, treasury_pk, config_pda, collection_pk) = setup_svm();

    let creator = Keypair::new();
    let opponent = Keypair::new();
    let coordinator = Keypair::new();
    let session_a = Keypair::new();
    let session_b = Keypair::new();
    let creator_outfit = Keypair::new();

    for kp in [&creator, &opponent, &coordinator] {
        svm.airdrop(&kp.pubkey(), 5_000_000_000).unwrap();
    }

    // Creator claims Chef Toque mpl-core outfit first
    let (receipt_pda, _) = Pubkey::find_program_address(
        &[OUTFIT_CLAIM_SEED, creator.pubkey().as_ref()],
        &program_id(),
    );
    let claim_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::ClaimStarterOutfit {
                player: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                claim_receipt: to_anchor_pk(receipt_pda),
                outfit_asset: to_anchor_pk(creator_outfit.pubkey()),
                outfit_collection: to_anchor_pk(collection_pk),
                mpl_core_program: MPL_CORE_PROGRAM_ID,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::ClaimStarterOutfit {
                style_id: OUTFIT_CHEF_TOQUE,
            },
        )],
        Some(&creator.pubkey()),
        &[&creator, &creator_outfit],
        svm.latest_blockhash(),
    );
    svm.send_transaction(claim_tx).unwrap();

    // UC-03: Creator opens a 0.1 SOL Kitchen Chaos match equipping their Chef Toque + Session Key A
    let match_id: u64 = 42;
    let wager: u64 = 100_000_000; // 0.1 SOL
    let (match_pda, _) = Pubkey::find_program_address(
        &[MATCH_SEED, creator.pubkey().as_ref(), &match_id.to_le_bytes()],
        &program_id(),
    );
    let (vault_pda, _) = Pubkey::find_program_address(
        &[VAULT_SEED, match_pda.as_ref()],
        &program_id(),
    );

    let now = svm.get_sysvar::<solana_clock::Clock>().unix_timestamp;
    let create_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(match_pda),
                vault: to_anchor_pk(vault_pda),
                outfit_asset: Some(to_anchor_pk(creator_outfit.pubkey())),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id,
                    wager_lamports: wager,
                    ruleset: Ruleset::kitchen_chaos(),
                    session_key: to_anchor_pk(session_a.pubkey()),
                    session_expires_at: now + 3_600,
                    equipped_outfit: OUTFIT_CHEF_TOQUE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(create_tx).expect("create_match should succeed");

    // Admin changes global fee to 300 bps AFTER match creation -> existing match must keep 0 bps snapshot!
    let update_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::UpdateConfig {
                admin: to_anchor_pk(admin.pubkey()),
                config: to_anchor_pk(config_pda),
            },
            cat_mouse::instruction::UpdateConfig {
                args: UpdateConfigArgs {
                    treasury: to_anchor_pk(treasury_pk),
                    fee_bps: 300,
                    default_join_timeout_secs: 300,
                    default_turn_timeout_secs: 60,
                    paused: false,
                },
            },
        )],
        Some(&admin.pubkey()),
        &[&admin],
        svm.latest_blockhash(),
    );
    svm.send_transaction(update_tx).unwrap();

    // UC-04: Opponent joins with matching 0.1 SOL stake + Session Key B
    let join_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::JoinMatch {
                opponent: to_anchor_pk(opponent.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(match_pda),
                vault: to_anchor_pk(vault_pda),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::JoinMatch {
                args: JoinMatchArgs {
                    session_key: to_anchor_pk(session_b.pubkey()),
                    session_expires_at: now + 3_600,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&opponent.pubkey()),
        &[&opponent],
        svm.latest_blockhash(),
    );
    svm.send_transaction(join_tx).expect("join_match should succeed");
    assert_eq!(svm.get_account(&vault_pda).unwrap().lamports, 200_000_000);

    let initial_state = load_match(&svm, &match_pda);
    assert_eq!(
        (initial_state.ruleset.board_width, initial_state.ruleset.board_height),
        (7, 7),
        "Standard board must be 7x7"
    );
    assert!(
        initial_state
            .engine
            .round
            .cat_pos
            .manhattan_distance(initial_state.engine.round.mouse_pos)
            >= 5
    );
    assert!(
        initial_state
            .engine
            .round
            .cat_pos
            .chebyshev_distance(initial_state.engine.round.mouse_pos)
            >= 3
    );

    // Security check: Seat 0 locks individually, then tries to reveal BEFORE Seat 1 locks -> MUST FAIL!
    let r1_t1_p0 = step_cat_toward(
        initial_state.engine.round.cat_pos,
        initial_state.engine.round.mouse_pos,
        1,
    );
    let r1_t1_p1 = TurnPlan::stay(); // Mouse stays -> banks +1 stamina!
    let salt0 = [11u8; 32];
    let salt1 = [22u8; 32];
    let c0 = compute_turn_commitment(&match_pda.to_bytes(), 1, 1, 0, &r1_t1_p0, &salt0);
    let c1 = compute_turn_commitment(&match_pda.to_bytes(), 1, 1, 1, &r1_t1_p1, &salt1);

    let single_lock_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::LockTurn {
                signer: to_anchor_pk(session_a.pubkey()),
                match_account: to_anchor_pk(match_pda),
            },
            cat_mouse::instruction::LockTurn {
                seat: 0,
                commitment: c0,
            },
        )],
        Some(&coordinator.pubkey()),
        &[&coordinator, &session_a],
        svm.latest_blockhash(),
    );
    svm.send_transaction(single_lock_tx).unwrap();

    let premature_reveal_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::RevealTurn {
                signer: to_anchor_pk(session_a.pubkey()),
                match_account: to_anchor_pk(match_pda),
                vault: to_anchor_pk(vault_pda),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                treasury: to_anchor_pk(treasury_pk),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::RevealTurn {
                seat: 0,
                plan: r1_t1_p0.clone(),
                salt: salt0,
            },
        )],
        Some(&coordinator.pubkey()),
        &[&coordinator, &session_a],
        svm.latest_blockhash(),
    );
    assert!(
        svm.send_transaction(premature_reveal_tx).is_err(),
        "premature reveal before opponent locks must fail"
    );

    // Complete Turn 1 via batch_lock_turns + batch_reveal_turns signed ONLY by session keys + coordinator fee_payer!
    let batch_lock_t1 = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::BatchLockTurns {
                fee_payer: to_anchor_pk(coordinator.pubkey()),
                seat_zero_signer: to_anchor_pk(session_a.pubkey()),
                seat_one_signer: to_anchor_pk(session_b.pubkey()),
                match_account: to_anchor_pk(match_pda),
            },
            cat_mouse::instruction::BatchLockTurns {
                commitment_zero: c0,
                commitment_one: c1,
            },
        )],
        Some(&coordinator.pubkey()),
        &[&coordinator, &session_a, &session_b],
        svm.latest_blockhash(),
    );
    svm.send_transaction(batch_lock_t1).unwrap();

    // Security check: Wrong salt in batch_reveal_turns MUST fail!
    let bad_reveal_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::BatchRevealTurns {
                fee_payer: to_anchor_pk(coordinator.pubkey()),
                seat_zero_signer: to_anchor_pk(session_a.pubkey()),
                seat_one_signer: to_anchor_pk(session_b.pubkey()),
                match_account: to_anchor_pk(match_pda),
                vault: to_anchor_pk(vault_pda),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                treasury: to_anchor_pk(treasury_pk),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::BatchRevealTurns {
                plan_zero: r1_t1_p0.clone(),
                salt_zero: [99u8; 32],
                plan_one: r1_t1_p1.clone(),
                salt_one: salt1,
            },
        )],
        Some(&coordinator.pubkey()),
        &[&coordinator, &session_a, &session_b],
        svm.latest_blockhash(),
    );
    assert!(svm.send_transaction(bad_reveal_tx).is_err(), "tampered salt must fail");

    let batch_reveal_t1 = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::BatchRevealTurns {
                fee_payer: to_anchor_pk(coordinator.pubkey()),
                seat_zero_signer: to_anchor_pk(session_a.pubkey()),
                seat_one_signer: to_anchor_pk(session_b.pubkey()),
                match_account: to_anchor_pk(match_pda),
                vault: to_anchor_pk(vault_pda),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                treasury: to_anchor_pk(treasury_pk),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::BatchRevealTurns {
                plan_zero: r1_t1_p0,
                salt_zero: salt0,
                plan_one: r1_t1_p1,
                salt_one: salt1,
            },
        )],
        Some(&coordinator.pubkey()),
        &[&coordinator, &session_a, &session_b],
        svm.latest_blockhash(),
    );
    svm.send_transaction(batch_reveal_t1).unwrap();

    let state_after_t1 = load_match(&svm, &match_pda);
    assert_eq!(state_after_t1.engine.round.turn_number, 2);
    assert_eq!(state_after_t1.engine.round.mouse_bonus_moves, 1);

    // Helper closure to execute a batched turn cleanly
    let play_batched_turn = |svm: &mut LiteSVM,
                             round: u8,
                             turn: u8,
                             p0: TurnPlan,
                             p1: TurnPlan,
                             seed_byte: u8| {
        svm.expire_blockhash();
        let s0 = [seed_byte; 32];
        let s1 = [seed_byte.wrapping_add(1); 32];
        let h0 = compute_turn_commitment(&match_pda.to_bytes(), round, turn, 0, &p0, &s0);
        let h1 = compute_turn_commitment(&match_pda.to_bytes(), round, turn, 1, &p1, &s1);

        let lock_msg = Message::new(
            &[convert_ix(
                cat_mouse::accounts::BatchLockTurns {
                    fee_payer: to_anchor_pk(coordinator.pubkey()),
                    seat_zero_signer: to_anchor_pk(session_a.pubkey()),
                    seat_one_signer: to_anchor_pk(session_b.pubkey()),
                    match_account: to_anchor_pk(match_pda),
                },
                cat_mouse::instruction::BatchLockTurns {
                    commitment_zero: h0,
                    commitment_one: h1,
                },
            )],
            Some(&coordinator.pubkey()),
        );
        let lock_tx = Transaction::new(
            &[&coordinator, &session_a, &session_b],
            lock_msg,
            svm.latest_blockhash(),
        );
        svm.send_transaction(lock_tx).unwrap();

        let rev_msg = Message::new(
            &[convert_ix(
                cat_mouse::accounts::BatchRevealTurns {
                    fee_payer: to_anchor_pk(coordinator.pubkey()),
                    seat_zero_signer: to_anchor_pk(session_a.pubkey()),
                    seat_one_signer: to_anchor_pk(session_b.pubkey()),
                    match_account: to_anchor_pk(match_pda),
                    vault: to_anchor_pk(vault_pda),
                    creator_wallet: to_anchor_pk(creator.pubkey()),
                    opponent_wallet: to_anchor_pk(opponent.pubkey()),
                    treasury: to_anchor_pk(treasury_pk),
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::BatchRevealTurns {
                    plan_zero: p0,
                    salt_zero: s0,
                    plan_one: p1,
                    salt_one: s1,
                },
            )],
            Some(&coordinator.pubkey()),
        );
        let rev_tx = Transaction::new(
            &[&coordinator, &session_a, &session_b],
            rev_msg,
            svm.latest_blockhash(),
        );
        svm.send_transaction(rev_tx).unwrap();
    };

    // Round 1, Turn 2: Cat steps 1 square toward Mouse; Mouse stays AGAIN -> uncapped bank reaches 2!
    let r1_t2_cat = step_cat_toward(
        state_after_t1.engine.round.cat_pos,
        state_after_t1.engine.round.mouse_pos,
        1,
    );
    play_batched_turn(&mut svm, 1, 2, r1_t2_cat, TurnPlan::stay(), 30);
    let state_t2 = load_match(&svm, &match_pda);
    assert_eq!(state_t2.engine.round.mouse_bonus_moves, 2);

    // Round 1, Turn 3: Mouse moves 1 DIAGONAL step away -> spends 0 from bank (keeps 2!),
    // AND end of Turn 3 triggers the on-chain Kitchen Spin!
    let diag_dir = pick_safe_diagonal_step(
        state_t2.engine.round.mouse_pos,
        state_t2.engine.round.cat_pos,
        7,
        7,
    );
    play_batched_turn(
        &mut svm,
        1,
        3,
        TurnPlan::stay(),
        TurnPlan::move_only(vec![diag_dir]),
        32,
    );
    let state_t3 = load_match(&svm, &match_pda);
    assert_eq!(
        state_t3.engine.round.mouse_bonus_moves, 2,
        "1-step diagonal move keeps all 2 banked steps"
    );
    let total_spun_powers: u8 = state_t3.engine.round.cat_abilities.charges.iter().sum();
    assert_eq!(
        total_spun_powers, 1,
        "End of Turn 3 must award 1 random Kitchen Spin power"
    );

    // Finish Round 1 by stepping Cat toward Mouse until caught!
    let mut seed_counter = 35u8;
    loop {
        let cur = load_match(&svm, &match_pda);
        if cur.engine.round_number == 2 {
            break;
        }
        let cat_plan = step_cat_toward(
            cur.engine.round.cat_pos,
            cur.engine.round.mouse_pos,
            cur.engine.round.cat_speed,
        );
        play_batched_turn(
            &mut svm,
            1,
            cur.engine.round.turn_number,
            cat_plan,
            TurnPlan::stay(),
            seed_counter,
        );
        seed_counter = seed_counter.wrapping_add(3);
    }

    let state_r2 = load_match(&svm, &match_pda);
    assert_eq!(
        state_r2.engine.round_number, 2,
        "must automatically swap roles into Round 2"
    );
    let r1_score = state_r2.engine.cat_scores_by_seat[0];
    assert!((4..=8).contains(&r1_score));
    assert_eq!(state_r2.phase, CommitRevealPhase::AwaitingLocks);

    // Round 2: Seat 1 is now Cat (with fresh random spawns!), Seat 0 is Mouse.
    // Have Seat 1 hold through `r1_score` and then catch so Seat 0's faster R1 catch wins the 0.2 SOL pot!
    let creator_bal_before_settle = svm.get_account(&creator.pubkey()).unwrap().lamports;

    loop {
        let cur = load_match(&svm, &match_pda);
        if cur.lifecycle == MatchLifecycle::Settled {
            break;
        }
        let t = cur.engine.round.turn_number;
        let seat1_cat_plan = if t <= r1_score {
            TurnPlan::stay()
        } else {
            step_cat_toward(
                cur.engine.round.cat_pos,
                cur.engine.round.mouse_pos,
                cur.engine.round.cat_speed,
            )
        };
        play_batched_turn(
            &mut svm,
            2,
            t,
            TurnPlan::stay(),
            seat1_cat_plan,
            seed_counter,
        );
        seed_counter = seed_counter.wrapping_add(5);
    }

    let final_state = load_match(&svm, &match_pda);
    assert_eq!(final_state.lifecycle, MatchLifecycle::Settled);
    assert!(final_state.settled);
    assert!(final_state.engine.cat_scores_by_seat[0] < final_state.engine.cat_scores_by_seat[1]);
    assert_eq!(
        final_state.engine.outcome,
        MatchOutcome::Winner { winning_seat: 0 }
    );

    // Verify automatic full 0.2 SOL pot transfer inside the final reveal (0 fee per snapshot!)
    let vault_lamports = svm
        .get_account(&vault_pda)
        .map(|a| a.lamports)
        .unwrap_or(0);
    assert_eq!(vault_lamports, 0);

    let creator_bal_after = svm.get_account(&creator.pubkey()).unwrap().lamports;
    assert_eq!(
        creator_bal_after - creator_bal_before_settle,
        200_000_000,
        "creator must receive full 0.2 SOL pot with zero extra settlement signature"
    );
}

#[test]
fn uc07_and_uc08_cancel_challenge_and_timeout_forfeit_recovery() {
    let (mut svm, _admin, _treasury, config_pda, _collection_pk) = setup_svm();

    let creator = Keypair::new();
    let opponent = Keypair::new();
    svm.airdrop(&creator.pubkey(), 5_000_000_000).unwrap();
    svm.airdrop(&opponent.pubkey(), 5_000_000_000).unwrap();

    // 1) UC-07: Cancel unmatched wagered challenge -> 100% refund
    let cancel_id: u64 = 77;
    let wager: u64 = 50_000_000;
    let (cancel_match_pda, _) = Pubkey::find_program_address(
        &[MATCH_SEED, creator.pubkey().as_ref(), &cancel_id.to_le_bytes()],
        &program_id(),
    );
    let (cancel_vault_pda, _) = Pubkey::find_program_address(
        &[VAULT_SEED, cancel_match_pda.as_ref()],
        &program_id(),
    );

    let create_cancel_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(cancel_match_pda),
                vault: to_anchor_pk(cancel_vault_pda),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id: cancel_id,
                    wager_lamports: wager,
                    ruleset: Ruleset::classic(),
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(create_cancel_tx).unwrap();
    assert_eq!(svm.get_account(&cancel_vault_pda).unwrap().lamports, wager);

    let cancel_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CancelMatch {
                creator: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(cancel_match_pda),
                vault: to_anchor_pk(cancel_vault_pda),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CancelMatch {},
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(cancel_tx).expect("cancel_match should refund stake");
    assert_eq!(
        svm.get_account(&cancel_vault_pda).map(|a| a.lamports).unwrap_or(0),
        0
    );

    // 2) UC-08: Active match where Opponent locks and Creator goes AFK past turn_deadline -> Opponent wins forfeit!
    let timeout_id: u64 = 88;
    let (tm_pda, _) = Pubkey::find_program_address(
        &[MATCH_SEED, creator.pubkey().as_ref(), &timeout_id.to_le_bytes()],
        &program_id(),
    );
    let (tm_vault, _) = Pubkey::find_program_address(&[VAULT_SEED, tm_pda.as_ref()], &program_id());

    svm.expire_blockhash();
    let setup_tm_tx = Transaction::new_signed_with_payer(
        &[
            convert_ix(
                cat_mouse::accounts::CreateMatch {
                    creator: to_anchor_pk(creator.pubkey()),
                    config: to_anchor_pk(config_pda),
                    match_account: to_anchor_pk(tm_pda),
                    vault: to_anchor_pk(tm_vault),
                    outfit_asset: None,
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::CreateMatch {
                    args: CreateMatchArgs {
                        match_id: timeout_id,
                        wager_lamports: wager,
                        ruleset: Ruleset::classic(),
                        session_key: anchor_lang::prelude::Pubkey::default(),
                        session_expires_at: 0,
                        equipped_outfit: OUTFIT_NONE,
                    },
                },
            ),
            convert_ix(
                cat_mouse::accounts::JoinMatch {
                    opponent: to_anchor_pk(opponent.pubkey()),
                    config: to_anchor_pk(config_pda),
                    match_account: to_anchor_pk(tm_pda),
                    vault: to_anchor_pk(tm_vault),
                    outfit_asset: None,
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::JoinMatch {
                    args: JoinMatchArgs {
                        session_key: anchor_lang::prelude::Pubkey::default(),
                        session_expires_at: 0,
                        equipped_outfit: OUTFIT_NONE,
                    },
                },
            ),
        ],
        Some(&creator.pubkey()),
        &[&creator, &opponent],
        svm.latest_blockhash(),
    );
    svm.send_transaction(setup_tm_tx).unwrap();

    // Opponent (Seat 1) locks in time; Creator (Seat 0) stalls!
    let opp_commit = compute_turn_commitment(
        &tm_pda.to_bytes(),
        1,
        1,
        1,
        &TurnPlan::stay(),
        &[5u8; 32],
    );
    let opp_lock_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::LockTurn {
                signer: to_anchor_pk(opponent.pubkey()),
                match_account: to_anchor_pk(tm_pda),
            },
            cat_mouse::instruction::LockTurn {
                seat: 1,
                commitment: opp_commit,
            },
        )],
        Some(&opponent.pubkey()),
        &[&opponent],
        svm.latest_blockhash(),
    );
    svm.send_transaction(opp_lock_tx).unwrap();

    // Claiming timeout BEFORE deadline must fail
    let early_claim = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::ClaimTimeout {
                caller: to_anchor_pk(opponent.pubkey()),
                match_account: to_anchor_pk(tm_pda),
                vault: to_anchor_pk(tm_vault),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::ClaimTimeout {},
        )],
        Some(&opponent.pubkey()),
        &[&opponent],
        svm.latest_blockhash(),
    );
    assert!(svm.send_transaction(early_claim).is_err());

    // Advance clock past 60s turn_deadline -> Opponent claims forfeit pot (2 * wager)!
    warp_clock(&mut svm, 120);
    let opp_before = svm.get_account(&opponent.pubkey()).unwrap().lamports;

    let claim_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::ClaimTimeout {
                caller: to_anchor_pk(opponent.pubkey()),
                match_account: to_anchor_pk(tm_pda),
                vault: to_anchor_pk(tm_vault),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::ClaimTimeout {},
        )],
        Some(&opponent.pubkey()),
        &[&opponent],
        svm.latest_blockhash(),
    );
    svm.send_transaction(claim_tx).expect("claim_timeout forfeit should succeed");

    let opp_after = svm.get_account(&opponent.pubkey()).unwrap().lamports;
    assert!(
        opp_after >= opp_before + (2 * wager) - 10_000,
        "opponent must receive full forfeit pot minus tx fee"
    );
}

// ============================================================================
// Full Capstone Program Specification Verification Suite (REQ-01 .. REQ-49)
// ============================================================================

fn assert_custom_err(res: litesvm::types::TransactionResult, expected: CatMouseError) {
    let err = res.expect_err("transaction was expected to fail");
    let expected_code = 6000u32 + (expected as u32);
    let dbg = format!("{err:?}");
    assert!(
        dbg.contains(&format!("Custom({expected_code})")),
        "expected Custom({expected_code}) ({expected:?}), got: {dbg}"
    );
}

fn load_config(svm: &LiteSVM, config_pda: &Pubkey) -> GlobalConfig {
    let acc = svm.get_account(config_pda).expect("config exists");
    let mut slice: &[u8] = &acc.data;
    GlobalConfig::try_deserialize(&mut slice).expect("deserialize GlobalConfig")
}

fn new_uninitialized_svm() -> LiteSVM {
    let mut svm = LiteSVM::new();
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let cat_mouse_so = manifest_dir.join("../../target/deploy/cat_mouse.so");
    let mpl_core_so = manifest_dir.join("tests/fixtures/mpl_core.so");
    svm.add_program(program_id(), &std::fs::read(&cat_mouse_so).unwrap())
        .unwrap();
    svm.add_program(mpl_core_id(), &std::fs::read(&mpl_core_so).unwrap())
        .unwrap();
    svm
}

fn match_and_vault_pdas(creator: &Pubkey, match_id: u64) -> (Pubkey, Pubkey) {
    let (m, _) = Pubkey::find_program_address(
        &[MATCH_SEED, creator.as_ref(), &match_id.to_le_bytes()],
        &program_id(),
    );
    let (v, _) = Pubkey::find_program_address(&[VAULT_SEED, m.as_ref()], &program_id());
    (m, v)
}

fn claim_outfit_for(
    svm: &mut LiteSVM,
    config_pda: Pubkey,
    collection_pk: Pubkey,
    player: &Keypair,
    style_id: u8,
) -> (Keypair, litesvm::types::TransactionResult) {
    svm.expire_blockhash();
    let asset = Keypair::new();
    let (receipt_pda, _) = Pubkey::find_program_address(
        &[OUTFIT_CLAIM_SEED, player.pubkey().as_ref()],
        &program_id(),
    );
    let ix = convert_ix(
        cat_mouse::accounts::ClaimStarterOutfit {
            player: to_anchor_pk(player.pubkey()),
            config: to_anchor_pk(config_pda),
            claim_receipt: to_anchor_pk(receipt_pda),
            outfit_asset: to_anchor_pk(asset.pubkey()),
            outfit_collection: to_anchor_pk(collection_pk),
            mpl_core_program: MPL_CORE_PROGRAM_ID,
            system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
        },
        cat_mouse::instruction::ClaimStarterOutfit { style_id },
    );
    let tx = Transaction::new_signed_with_payer(
        &[ix],
        Some(&player.pubkey()),
        &[player, &asset],
        svm.latest_blockhash(),
    );
    let res = svm.send_transaction(tx);
    (asset, res)
}

#[allow(clippy::too_many_arguments)]
fn play_classic_match_to_scores(
    svm: &mut LiteSVM,
    config_pda: Pubkey,
    treasury_pk: Pubkey,
    creator: &Keypair,
    opponent: &Keypair,
    sponsor: &Keypair,
    match_id: u64,
    wager: u64,
    target_r1_turns: u8,
    target_r2_turns: u8,
) -> (Pubkey, Pubkey) {
    let (m_pda, v_pda) = match_and_vault_pdas(&creator.pubkey(), match_id);
    // Custom-preset Classic layout so spawns stay fixed at (0,0) and (0,6) across both rounds
    // allowing deterministic exact-turn catches for REQ-36 / REQ-37 / REQ-38..40.
    let mut ruleset = Ruleset::classic();
    ruleset.preset = GameModePreset::Custom;
    ruleset.cat_spawn = Coord::new(0, 0);
    ruleset.mouse_spawn = Coord::new(0, 6);

    svm.expire_blockhash();
    let create_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m_pda),
                vault: to_anchor_pk(v_pda),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id,
                    wager_lamports: wager,
                    ruleset,
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(create_tx).unwrap();

    let join_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::JoinMatch {
                opponent: to_anchor_pk(opponent.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m_pda),
                vault: to_anchor_pk(v_pda),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::JoinMatch {
                args: JoinMatchArgs {
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&opponent.pubkey()),
        &[opponent],
        svm.latest_blockhash(),
    );
    svm.send_transaction(join_tx).unwrap();

    // Helper: on each turn, keep Cat at distance 1 until `turn == target_turns`, then step onto Mouse!
    let mut seed = 1u8;
    loop {
        let cur = load_match(svm, &m_pda);
        if cur.lifecycle == MatchLifecycle::Settled {
            break;
        }
        let round = cur.engine.round_number;
        let turn = cur.engine.round.turn_number;
        let target = if round == 1 {
            target_r1_turns
        } else {
            target_r2_turns
        };

        let cat_plan = if target > 12 {
            TurnPlan::stay()
        } else if turn < target {
            // Approach up to (0, 5), stopping 1 tile short of Mouse at (0, 6)
            let stop_tile = Coord::new(0, 5);
            if cur.engine.round.cat_pos == stop_tile {
                TurnPlan::stay()
            } else {
                step_cat_toward(cur.engine.round.cat_pos, stop_tile, cur.engine.round.cat_speed)
            }
        } else {
            step_cat_toward(
                cur.engine.round.cat_pos,
                cur.engine.round.mouse_pos,
                cur.engine.round.cat_speed,
            )
        };
        let mouse_plan = TurnPlan::stay();
        let (p0, p1) = if round == 1 {
            (cat_plan, mouse_plan)
        } else {
            (mouse_plan, cat_plan)
        };

        let s0 = [seed; 32];
        let s1 = [seed.wrapping_add(100); 32];
        seed = seed.wrapping_add(1);
        let c0 = compute_turn_commitment(&m_pda.to_bytes(), round, turn, 0, &p0, &s0);
        let c1 = compute_turn_commitment(&m_pda.to_bytes(), round, turn, 1, &p1, &s1);

        svm.expire_blockhash();
        let lock_tx = Transaction::new_signed_with_payer(
            &[convert_ix(
                cat_mouse::accounts::BatchLockTurns {
                    fee_payer: to_anchor_pk(sponsor.pubkey()),
                    seat_zero_signer: to_anchor_pk(creator.pubkey()),
                    seat_one_signer: to_anchor_pk(opponent.pubkey()),
                    match_account: to_anchor_pk(m_pda),
                },
                cat_mouse::instruction::BatchLockTurns {
                    commitment_zero: c0,
                    commitment_one: c1,
                },
            )],
            Some(&sponsor.pubkey()),
            &[sponsor, creator, opponent],
            svm.latest_blockhash(),
        );
        svm.send_transaction(lock_tx).unwrap();

        let rev_tx = Transaction::new_signed_with_payer(
            &[convert_ix(
                cat_mouse::accounts::BatchRevealTurns {
                    fee_payer: to_anchor_pk(sponsor.pubkey()),
                    seat_zero_signer: to_anchor_pk(creator.pubkey()),
                    seat_one_signer: to_anchor_pk(opponent.pubkey()),
                    match_account: to_anchor_pk(m_pda),
                    vault: to_anchor_pk(v_pda),
                    creator_wallet: to_anchor_pk(creator.pubkey()),
                    opponent_wallet: to_anchor_pk(opponent.pubkey()),
                    treasury: to_anchor_pk(treasury_pk),
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::BatchRevealTurns {
                    plan_zero: p0,
                    salt_zero: s0,
                    plan_one: p1,
                    salt_one: s1,
                },
            )],
            Some(&sponsor.pubkey()),
            &[sponsor, creator, opponent],
            svm.latest_blockhash(),
        );
        svm.send_transaction(rev_tx).unwrap();
    }

    (m_pda, v_pda)
}

#[test]
fn req01_to_req08_config_bounds_access_and_collection_authority() {
    let mut svm = new_uninitialized_svm();
    let admin_a = Keypair::new();
    let user_b = Keypair::new();
    let treasury = Keypair::new();
    svm.airdrop(&admin_a.pubkey(), 10_000_000_000).unwrap();
    svm.airdrop(&user_b.pubkey(), 10_000_000_000).unwrap();

    let (config_pda, _) = Pubkey::find_program_address(&[CONFIG_SEED], &program_id());

    // REQ-04: fee > 500 bps rejected on init
    let col_bad_fee = Keypair::new();
    let bad_fee_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::InitializeConfig {
                admin: to_anchor_pk(admin_a.pubkey()),
                treasury: to_anchor_pk(treasury.pubkey()),
                config: to_anchor_pk(config_pda),
                outfit_collection: to_anchor_pk(col_bad_fee.pubkey()),
                mpl_core_program: MPL_CORE_PROGRAM_ID,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::InitializeConfig {
                args: InitializeConfigArgs {
                    fee_bps: 501,
                    default_join_timeout_secs: 60,
                    default_turn_timeout_secs: 60,
                    collection_name: "Test".into(),
                    collection_uri: "https://example.com/c.json".into(),
                },
            },
        )],
        Some(&admin_a.pubkey()),
        &[&admin_a, &col_bad_fee],
        svm.latest_blockhash(),
    );
    assert_custom_err(svm.send_transaction(bad_fee_tx), CatMouseError::FeeTooHigh);

    // REQ-05: invalid timeout bounds table (14s join, 86401s turn)
    for (join_t, turn_t) in [(14, 60), (60, 86_401), (86_401, 60), (60, 14)] {
        svm.expire_blockhash();
        let col_bad_t = Keypair::new();
        let tx = Transaction::new_signed_with_payer(
            &[convert_ix(
                cat_mouse::accounts::InitializeConfig {
                    admin: to_anchor_pk(admin_a.pubkey()),
                    treasury: to_anchor_pk(treasury.pubkey()),
                    config: to_anchor_pk(config_pda),
                    outfit_collection: to_anchor_pk(col_bad_t.pubkey()),
                    mpl_core_program: MPL_CORE_PROGRAM_ID,
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::InitializeConfig {
                    args: InitializeConfigArgs {
                        fee_bps: 0,
                        default_join_timeout_secs: join_t,
                        default_turn_timeout_secs: turn_t,
                        collection_name: "Test".into(),
                        collection_uri: "https://example.com/c.json".into(),
                    },
                },
            )],
            Some(&admin_a.pubkey()),
            &[&admin_a, &col_bad_t],
            svm.latest_blockhash(),
        );
        assert_custom_err(svm.send_transaction(tx), CatMouseError::InvalidTimeoutBounds);
    }

    // REQ-08 (init): wrong mpl_core_program rejected
    let col_bad_prog = Keypair::new();
    let bad_prog_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::InitializeConfig {
                admin: to_anchor_pk(admin_a.pubkey()),
                treasury: to_anchor_pk(treasury.pubkey()),
                config: to_anchor_pk(config_pda),
                outfit_collection: to_anchor_pk(col_bad_prog.pubkey()),
                mpl_core_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::InitializeConfig {
                args: InitializeConfigArgs {
                    fee_bps: 0,
                    default_join_timeout_secs: 15,
                    default_turn_timeout_secs: 86_400,
                    collection_name: "Test".into(),
                    collection_uri: "https://example.com/c.json".into(),
                },
            },
        )],
        Some(&admin_a.pubkey()),
        &[&admin_a, &col_bad_prog],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(bad_prog_tx),
        CatMouseError::InvalidMplCoreProgram,
    );

    // REQ-01 & REQ-07: Valid init records admin_a & sets collection update_authority to config PDA
    let collection = Keypair::new();
    svm.expire_blockhash();
    let init_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::InitializeConfig {
                admin: to_anchor_pk(admin_a.pubkey()),
                treasury: to_anchor_pk(treasury.pubkey()),
                config: to_anchor_pk(config_pda),
                outfit_collection: to_anchor_pk(collection.pubkey()),
                mpl_core_program: MPL_CORE_PROGRAM_ID,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::InitializeConfig {
                args: InitializeConfigArgs {
                    fee_bps: 100,
                    default_join_timeout_secs: 300,
                    default_turn_timeout_secs: 60,
                    collection_name: "Cat & Mouse Outfits".into(),
                    collection_uri: "https://cat-mouse-game.vercel.app/metadata/collection.json".into(),
                },
            },
        )],
        Some(&admin_a.pubkey()),
        &[&admin_a, &collection],
        svm.latest_blockhash(),
    );
    svm.send_transaction(init_tx).unwrap();

    let cfg = load_config(&svm, &config_pda);
    assert_eq!(cfg.admin, to_anchor_pk(admin_a.pubkey()));
    assert_eq!(cfg.outfit_collection, to_anchor_pk(collection.pubkey()));

    let col_acc = svm.get_account(&collection.pubkey()).unwrap();
    assert_eq!(col_acc.owner, mpl_core_id());
    // BaseCollectionV1: byte 0 = Key::CollectionV1 (5), bytes 1..33 = update_authority Pubkey
    assert_eq!(col_acc.data[0], 5);
    assert_eq!(&col_acc.data[1..33], config_pda.as_ref());

    // REQ-02: Second initialize_config by B fails; A stays admin
    let col2 = Keypair::new();
    let init2_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::InitializeConfig {
                admin: to_anchor_pk(user_b.pubkey()),
                treasury: to_anchor_pk(treasury.pubkey()),
                config: to_anchor_pk(config_pda),
                outfit_collection: to_anchor_pk(col2.pubkey()),
                mpl_core_program: MPL_CORE_PROGRAM_ID,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::InitializeConfig {
                args: InitializeConfigArgs {
                    fee_bps: 0,
                    default_join_timeout_secs: 60,
                    default_turn_timeout_secs: 60,
                    collection_name: "Fake".into(),
                    collection_uri: "https://example.com/fake.json".into(),
                },
            },
        )],
        Some(&user_b.pubkey()),
        &[&user_b, &col2],
        svm.latest_blockhash(),
    );
    assert!(svm.send_transaction(init2_tx).is_err());
    assert_eq!(
        load_config(&svm, &config_pda).admin,
        to_anchor_pk(admin_a.pubkey())
    );

    // REQ-03: Non-admin B trying to update_config fails; fee stays 100
    let unauth_update = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::UpdateConfig {
                admin: to_anchor_pk(user_b.pubkey()),
                config: to_anchor_pk(config_pda),
            },
            cat_mouse::instruction::UpdateConfig {
                args: UpdateConfigArgs {
                    treasury: to_anchor_pk(treasury.pubkey()),
                    fee_bps: 250,
                    default_join_timeout_secs: 300,
                    default_turn_timeout_secs: 60,
                    paused: false,
                },
            },
        )],
        Some(&user_b.pubkey()),
        &[&user_b],
        svm.latest_blockhash(),
    );
    assert!(svm.send_transaction(unauth_update).is_err());
    assert_eq!(load_config(&svm, &config_pda).fee_bps, 100);

    // REQ-04 & REQ-05 on update_config
    let bad_upd_fee = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::UpdateConfig {
                admin: to_anchor_pk(admin_a.pubkey()),
                config: to_anchor_pk(config_pda),
            },
            cat_mouse::instruction::UpdateConfig {
                args: UpdateConfigArgs {
                    treasury: to_anchor_pk(treasury.pubkey()),
                    fee_bps: 501,
                    default_join_timeout_secs: 300,
                    default_turn_timeout_secs: 60,
                    paused: false,
                },
            },
        )],
        Some(&admin_a.pubkey()),
        &[&admin_a],
        svm.latest_blockhash(),
    );
    assert_custom_err(svm.send_transaction(bad_upd_fee), CatMouseError::FeeTooHigh);

    // REQ-08 (claim): unauthorized mpl_core_program fails with InvalidMplCoreProgram
    let asset_bad_prog = Keypair::new();
    let (receipt_b, _) = Pubkey::find_program_address(
        &[OUTFIT_CLAIM_SEED, user_b.pubkey().as_ref()],
        &program_id(),
    );
    let bad_claim_prog = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::ClaimStarterOutfit {
                player: to_anchor_pk(user_b.pubkey()),
                config: to_anchor_pk(config_pda),
                claim_receipt: to_anchor_pk(receipt_b),
                outfit_asset: to_anchor_pk(asset_bad_prog.pubkey()),
                outfit_collection: to_anchor_pk(collection.pubkey()),
                mpl_core_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::ClaimStarterOutfit {
                style_id: OUTFIT_BANDIT_BANDANA,
            },
        )],
        Some(&user_b.pubkey()),
        &[&user_b, &asset_bad_prog],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(bad_claim_prog),
        CatMouseError::InvalidMplCoreProgram,
    );
}

#[test]
fn req09_to_req12_starter_outfits_and_zero_gameplay_advantage() {
    let (mut svm, _admin, treasury_pk, config_pda, collection_pk) = setup_svm();
    let player_a = Keypair::new();
    let player_b = Keypair::new();
    let sponsor = Keypair::new();
    for kp in [&player_a, &player_b, &sponsor] {
        svm.airdrop(&kp.pubkey(), 5_000_000_000).unwrap();
    }

    // REQ-10: style 0 and style 4 fail with InvalidOutfitStyle
    for bad_style in [0u8, 4u8, 255u8] {
        let (_, res) = claim_outfit_for(&mut svm, config_pda, collection_pk, &player_a, bad_style);
        assert_custom_err(res, CatMouseError::InvalidOutfitStyle);
    }

    // REQ-09: style 2 mints official Bandit Bandana owned by player_a
    let (bandana_asset, res) = claim_outfit_for(
        &mut svm,
        config_pda,
        collection_pk,
        &player_a,
        OUTFIT_BANDIT_BANDANA,
    );
    res.expect("Bandit Bandana claim must succeed");
    let asset_acc = svm.get_account(&bandana_asset.pubkey()).unwrap();
    assert_eq!(asset_acc.owner, mpl_core_id());
    assert_eq!(&asset_acc.data[1..33], player_a.pubkey().as_ref());
    assert_eq!(&asset_acc.data[34..66], collection_pk.as_ref());
    let name_len = u32::from_le_bytes(asset_acc.data[66..70].try_into().unwrap()) as usize;
    assert_eq!(
        &asset_acc.data[70..70 + name_len],
        b"Kitchen Tabletop: Bandit Bandana"
    );

    // REQ-11: second claim by same wallet with different style (Cozy Nightcap) fails
    let (_, res2) = claim_outfit_for(
        &mut svm,
        config_pda,
        collection_pk,
        &player_a,
        OUTFIT_COZY_NIGHTCAP,
    );
    assert!(res2.is_err());

    // REQ-12: Paired match states differing ONLY in equipped outfit yield identical gameplay results
    let mut ruleset = Ruleset::classic();
    ruleset.preset = GameModePreset::Custom;
    ruleset.cat_spawn = Coord::new(1, 1);
    ruleset.mouse_spawn = Coord::new(1, 5);

    let mut final_engines = Vec::new();
    for (match_id, outfit_style, outfit_acc) in [
        (101u64, OUTFIT_NONE, None),
        (
            102u64,
            OUTFIT_BANDIT_BANDANA,
            Some(to_anchor_pk(bandana_asset.pubkey())),
        ),
    ] {
        let (m_pda, v_pda) = match_and_vault_pdas(&player_a.pubkey(), match_id);
        svm.expire_blockhash();
        let create_tx = Transaction::new_signed_with_payer(
            &[
                convert_ix(
                    cat_mouse::accounts::CreateMatch {
                        creator: to_anchor_pk(player_a.pubkey()),
                        config: to_anchor_pk(config_pda),
                        match_account: to_anchor_pk(m_pda),
                        vault: to_anchor_pk(v_pda),
                        outfit_asset: outfit_acc,
                        system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                    },
                    cat_mouse::instruction::CreateMatch {
                        args: CreateMatchArgs {
                            match_id,
                            wager_lamports: 0,
                            ruleset,
                            session_key: anchor_lang::prelude::Pubkey::default(),
                            session_expires_at: 0,
                            equipped_outfit: outfit_style,
                        },
                    },
                ),
                convert_ix(
                    cat_mouse::accounts::JoinMatch {
                        opponent: to_anchor_pk(player_b.pubkey()),
                        config: to_anchor_pk(config_pda),
                        match_account: to_anchor_pk(m_pda),
                        vault: to_anchor_pk(v_pda),
                        outfit_asset: None,
                        system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                    },
                    cat_mouse::instruction::JoinMatch {
                        args: JoinMatchArgs {
                            session_key: anchor_lang::prelude::Pubkey::default(),
                            session_expires_at: 0,
                            equipped_outfit: OUTFIT_NONE,
                        },
                    },
                ),
            ],
            Some(&player_a.pubkey()),
            &[&player_a, &player_b],
            svm.latest_blockhash(),
        );
        svm.send_transaction(create_tx).unwrap();

        let p0 = TurnPlan::move_only(vec![Direction::Right]);
        let p1 = TurnPlan::move_only(vec![Direction::Left]);
        let s0 = [7u8; 32];
        let s1 = [8u8; 32];
        let c0 = compute_turn_commitment(&m_pda.to_bytes(), 1, 1, 0, &p0, &s0);
        let c1 = compute_turn_commitment(&m_pda.to_bytes(), 1, 1, 1, &p1, &s1);
        let turn_tx = Transaction::new_signed_with_payer(
            &[
                convert_ix(
                    cat_mouse::accounts::BatchLockTurns {
                        fee_payer: to_anchor_pk(sponsor.pubkey()),
                        seat_zero_signer: to_anchor_pk(player_a.pubkey()),
                        seat_one_signer: to_anchor_pk(player_b.pubkey()),
                        match_account: to_anchor_pk(m_pda),
                    },
                    cat_mouse::instruction::BatchLockTurns {
                        commitment_zero: c0,
                        commitment_one: c1,
                    },
                ),
                convert_ix(
                    cat_mouse::accounts::BatchRevealTurns {
                        fee_payer: to_anchor_pk(sponsor.pubkey()),
                        seat_zero_signer: to_anchor_pk(player_a.pubkey()),
                        seat_one_signer: to_anchor_pk(player_b.pubkey()),
                        match_account: to_anchor_pk(m_pda),
                        vault: to_anchor_pk(v_pda),
                        creator_wallet: to_anchor_pk(player_a.pubkey()),
                        opponent_wallet: to_anchor_pk(player_b.pubkey()),
                        treasury: to_anchor_pk(treasury_pk),
                        system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                    },
                    cat_mouse::instruction::BatchRevealTurns {
                        plan_zero: p0,
                        salt_zero: s0,
                        plan_one: p1,
                        salt_one: s1,
                    },
                ),
            ],
            Some(&sponsor.pubkey()),
            &[&sponsor, &player_a, &player_b],
            svm.latest_blockhash(),
        );
        svm.send_transaction(turn_tx).unwrap();
        final_engines.push(load_match(&svm, &m_pda).engine);
    }
    assert_eq!(final_engines[0], final_engines[1]);
}

#[test]
fn req13_to_req23_entry_validation_outfit_ownership_wagers_and_join_boundaries() {
    let (mut svm, admin, treasury_pk, config_pda, collection_pk) = setup_svm();
    let creator = Keypair::new();
    let opponent = Keypair::new();
    let bystander = Keypair::new();
    let broke_opp = Keypair::new();
    for kp in [&creator, &opponent, &bystander] {
        svm.airdrop(&kp.pubkey(), 5_000_000_000).unwrap();
    }
    svm.airdrop(&broke_opp.pubkey(), 500_000).unwrap(); // < 1,000,000 stake

    // Mint Chef Toque for creator so we can test REQ-20 (friend-owned + wrong-style spoofing)
    let (creator_toque, claim_res) = claim_outfit_for(
        &mut svm,
        config_pda,
        collection_pk,
        &creator,
        OUTFIT_CHEF_TOQUE,
    );
    claim_res.unwrap();

    // REQ-13: Unsigned player on claim_starter_outfit, create_match, join_match must fail
    {
        let asset = Keypair::new();
        let (receipt, _) = Pubkey::find_program_address(
            &[OUTFIT_CLAIM_SEED, opponent.pubkey().as_ref()],
            &program_id(),
        );
        let mut ix = convert_ix(
            cat_mouse::accounts::ClaimStarterOutfit {
                player: to_anchor_pk(opponent.pubkey()),
                config: to_anchor_pk(config_pda),
                claim_receipt: to_anchor_pk(receipt),
                outfit_asset: to_anchor_pk(asset.pubkey()),
                outfit_collection: to_anchor_pk(collection_pk),
                mpl_core_program: MPL_CORE_PROGRAM_ID,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::ClaimStarterOutfit {
                style_id: OUTFIT_CHEF_TOQUE,
            },
        );
        ix.accounts[0].is_signer = false; // Strip player signature requirement
        let tx = Transaction::new_signed_with_payer(
            &[ix],
            Some(&bystander.pubkey()),
            &[&bystander, &asset],
            svm.latest_blockhash(),
        );
        assert!(svm.send_transaction(tx).is_err());
        assert!(svm.get_account(&asset.pubkey()).is_none());
    }

    // REQ-14: ProgramPaused blocks match creation
    let pause_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::UpdateConfig {
                admin: to_anchor_pk(admin.pubkey()),
                config: to_anchor_pk(config_pda),
            },
            cat_mouse::instruction::UpdateConfig {
                args: UpdateConfigArgs {
                    treasury: to_anchor_pk(treasury_pk),
                    fee_bps: 0,
                    default_join_timeout_secs: 300,
                    default_turn_timeout_secs: 60,
                    paused: true,
                },
            },
        )],
        Some(&admin.pubkey()),
        &[&admin],
        svm.latest_blockhash(),
    );
    svm.send_transaction(pause_tx).unwrap();

    let (m_pause, v_pause) = match_and_vault_pdas(&creator.pubkey(), 1);
    let paused_create = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m_pause),
                vault: to_anchor_pk(v_pause),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id: 1,
                    wager_lamports: 0,
                    ruleset: Ruleset::classic(),
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(paused_create),
        CatMouseError::ProgramPaused,
    );

    // Unpause for remaining entry tests
    let unpause_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::UpdateConfig {
                admin: to_anchor_pk(admin.pubkey()),
                config: to_anchor_pk(config_pda),
            },
            cat_mouse::instruction::UpdateConfig {
                args: UpdateConfigArgs {
                    treasury: to_anchor_pk(treasury_pk),
                    fee_bps: 0,
                    default_join_timeout_secs: 300,
                    default_turn_timeout_secs: 60,
                    paused: false,
                },
            },
        )],
        Some(&admin.pubkey()),
        &[&admin],
        svm.latest_blockhash(),
    );
    svm.send_transaction(unpause_tx).unwrap();

    // REQ-16: 999,999 lamports fails with WagerBelowMinimum
    let (m16, v16) = match_and_vault_pdas(&creator.pubkey(), 16);
    let low_wager_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m16),
                vault: to_anchor_pk(v16),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id: 16,
                    wager_lamports: 999_999,
                    ruleset: Ruleset::classic(),
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(low_wager_tx),
        CatMouseError::WagerBelowMinimum,
    );

    // REQ-18: 10-cell Classic board width fails with InvalidRuleset
    let mut bad_rules = Ruleset::classic();
    bad_rules.board_width = 10;
    let (m18, v18) = match_and_vault_pdas(&creator.pubkey(), 18);
    let bad_rules_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m18),
                vault: to_anchor_pk(v18),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id: 18,
                    wager_lamports: 0,
                    ruleset: bad_rules,
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(bad_rules_tx),
        CatMouseError::InvalidRuleset,
    );

    // REQ-19: Non-zero session key expiring at `now` fails with ExpiredSessionKey
    let now = svm.get_sysvar::<solana_clock::Clock>().unix_timestamp;
    let sess = Keypair::new();
    let (m19, v19) = match_and_vault_pdas(&creator.pubkey(), 19);
    let expired_sess_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m19),
                vault: to_anchor_pk(v19),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id: 19,
                    wager_lamports: 0,
                    ruleset: Ruleset::classic(),
                    session_key: to_anchor_pk(sess.pubkey()),
                    session_expires_at: now,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(expired_sess_tx),
        CatMouseError::ExpiredSessionKey,
    );

    // REQ-20 (creator): Spoofing Bandit Bandana (#2) with own Chef Toque (#1) asset fails!
    let (m20, v20) = match_and_vault_pdas(&creator.pubkey(), 20);
    let spoof_style_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m20),
                vault: to_anchor_pk(v20),
                outfit_asset: Some(to_anchor_pk(creator_toque.pubkey())),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id: 20,
                    wager_lamports: 0,
                    ruleset: Ruleset::classic(),
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_BANDIT_BANDANA,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(spoof_style_tx),
        CatMouseError::InvalidOutfitOwnership,
    );

    // REQ-15 & REQ-22: Creator opens funded match #7 with 1,000,000 lamports
    let (m7, v7) = match_and_vault_pdas(&creator.pubkey(), 7);
    let open7 = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m7),
                vault: to_anchor_pk(v7),
                outfit_asset: Some(to_anchor_pk(creator_toque.pubkey())),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id: 7,
                    wager_lamports: 1_000_000,
                    ruleset: Ruleset::classic(),
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_CHEF_TOQUE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(open7).unwrap();
    assert_eq!(svm.get_account(&v7).unwrap().lamports, 1_000_000);

    // REQ-15: Duplicate match #7 by same creator fails; original remains WaitingForOpponent
    svm.expire_blockhash();
    let dup7 = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m7),
                vault: to_anchor_pk(v7),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id: 7,
                    wager_lamports: 1_000_000,
                    ruleset: Ruleset::classic(),
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert!(svm.send_transaction(dup7).is_err());
    assert_eq!(
        load_match(&svm, &m7).lifecycle,
        MatchLifecycle::WaitingForOpponent
    );

    // REQ-17: Broke opponent cannot fund 1,000,000 stake -> fails & challenge stays open
    let broke_join = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::JoinMatch {
                opponent: to_anchor_pk(broke_opp.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m7),
                vault: to_anchor_pk(v7),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::JoinMatch {
                args: JoinMatchArgs {
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&broke_opp.pubkey()),
        &[&broke_opp],
        svm.latest_blockhash(),
    );
    assert!(svm.send_transaction(broke_join).is_err());
    assert_eq!(
        load_match(&svm, &m7).lifecycle,
        MatchLifecycle::WaitingForOpponent
    );

    // REQ-20 (opponent): Friend-owned official outfit rejected with InvalidOutfitOwnership
    let friend_outfit_join = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::JoinMatch {
                opponent: to_anchor_pk(opponent.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m7),
                vault: to_anchor_pk(v7),
                outfit_asset: Some(to_anchor_pk(creator_toque.pubkey())),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::JoinMatch {
                args: JoinMatchArgs {
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_CHEF_TOQUE,
                },
            },
        )],
        Some(&opponent.pubkey()),
        &[&opponent],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(friend_outfit_join),
        CatMouseError::InvalidOutfitOwnership,
    );

    // REQ-21 (self-join): Creator joining own challenge fails with CannotPlayAgainstSelf
    let self_join = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::JoinMatch {
                opponent: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m7),
                vault: to_anchor_pk(v7),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::JoinMatch {
                args: JoinMatchArgs {
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(self_join),
        CatMouseError::CannotPlayAgainstSelf,
    );

    // REQ-23 & REQ-22: Warp to exact `join_deadline` -> distinct eligible opponent joins & starts Round 1!
    let join_deadline = load_match(&svm, &m7).join_deadline;
    let cur_ts = svm.get_sysvar::<solana_clock::Clock>().unix_timestamp;
    warp_clock(&mut svm, join_deadline - cur_ts);
    let ok_join = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::JoinMatch {
                opponent: to_anchor_pk(opponent.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m7),
                vault: to_anchor_pk(v7),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::JoinMatch {
                args: JoinMatchArgs {
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&opponent.pubkey()),
        &[&opponent],
        svm.latest_blockhash(),
    );
    svm.send_transaction(ok_join)
        .expect("join AT exact join_deadline must succeed");
    assert_eq!(svm.get_account(&v7).unwrap().lamports, 2_000_000);
    let started = load_match(&svm, &m7);
    assert_eq!(started.lifecycle, MatchLifecycle::Active);
    assert_eq!(started.engine.round_number, 1);
    assert_eq!(started.players[1], to_anchor_pk(opponent.pubkey()));

    // REQ-21 (filled challenge): Bystander joining active match fails with MatchNotOpenForJoin
    let filled_join = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::JoinMatch {
                opponent: to_anchor_pk(bystander.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m7),
                vault: to_anchor_pk(v7),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::JoinMatch {
                args: JoinMatchArgs {
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&bystander.pubkey()),
        &[&bystander],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(filled_join),
        CatMouseError::MatchNotOpenForJoin,
    );

    // REQ-21 (join 1s after expiry): fails with JoinDeadlineExpired
    let (m_exp, v_exp) = match_and_vault_pdas(&creator.pubkey(), 21);
    let open_exp = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m_exp),
                vault: to_anchor_pk(v_exp),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id: 21,
                    wager_lamports: 0,
                    ruleset: Ruleset::classic(),
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(open_exp).unwrap();
    let exp_dl = load_match(&svm, &m_exp).join_deadline;
    let ts_now = svm.get_sysvar::<solana_clock::Clock>().unix_timestamp;
    warp_clock(&mut svm, (exp_dl - ts_now) + 1);
    let late_join = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::JoinMatch {
                opponent: to_anchor_pk(opponent.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m_exp),
                vault: to_anchor_pk(v_exp),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::JoinMatch {
                args: JoinMatchArgs {
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&opponent.pubkey()),
        &[&opponent],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(late_join),
        CatMouseError::JoinDeadlineExpired,
    );
}

#[test]
fn req24_to_req37_commit_reveal_session_auth_classic_play_and_draw() {
    let (mut svm, _admin, treasury_pk, config_pda, _collection_pk) = setup_svm();
    let creator = Keypair::new();
    let opponent = Keypair::new();
    let sponsor = Keypair::new();
    let sess0 = Keypair::new();
    let sess1 = Keypair::new();
    for kp in [&creator, &opponent, &sponsor] {
        svm.airdrop(&kp.pubkey(), 5_000_000_000).unwrap();
    }

    // Create a waiting challenge to test REQ-26 (waiting match rejected)
    let (m_wait, v_wait) = match_and_vault_pdas(&creator.pubkey(), 26);
    let now = svm.get_sysvar::<solana_clock::Clock>().unix_timestamp;
    let create_wait = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m_wait),
                vault: to_anchor_pk(v_wait),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id: 26,
                    wager_lamports: 0,
                    ruleset: Ruleset::classic(),
                    session_key: to_anchor_pk(sess0.pubkey()),
                    session_expires_at: now + 30, // Expires in 30s for REQ-24 test!
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(create_wait).unwrap();

    // REQ-26 (waiting match): lock_turn fails with MatchNotActive
    let lock_wait = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::LockTurn {
                signer: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m_wait),
            },
            cat_mouse::instruction::LockTurn {
                seat: 0,
                commitment: [1u8; 32],
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(svm.send_transaction(lock_wait), CatMouseError::MatchNotActive);

    // Join match so it becomes Active
    let join_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::JoinMatch {
                opponent: to_anchor_pk(opponent.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m_wait),
                vault: to_anchor_pk(v_wait),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::JoinMatch {
                args: JoinMatchArgs {
                    session_key: to_anchor_pk(sess1.pubkey()),
                    session_expires_at: now + 3600,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&opponent.pubkey()),
        &[&opponent],
        svm.latest_blockhash(),
    );
    svm.send_transaction(join_tx).unwrap();

    // REQ-26 (seat 2): InvalidSeat
    let bad_seat_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::LockTurn {
                signer: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m_wait),
            },
            cat_mouse::instruction::LockTurn {
                seat: 2,
                commitment: [1u8; 32],
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(svm.send_transaction(bad_seat_tx), CatMouseError::InvalidSeat);

    // REQ-25: Batch missing seat 1 signature is rejected without recording any move
    {
        let mut ix = convert_ix(
            cat_mouse::accounts::BatchLockTurns {
                fee_payer: to_anchor_pk(sponsor.pubkey()),
                seat_zero_signer: to_anchor_pk(sess0.pubkey()),
                seat_one_signer: to_anchor_pk(sess1.pubkey()),
                match_account: to_anchor_pk(m_wait),
            },
            cat_mouse::instruction::BatchLockTurns {
                commitment_zero: [3u8; 32],
                commitment_one: [4u8; 32],
            },
        );
        ix.accounts[2].is_signer = false; // Strip seat 1 signature
        let tx = Transaction::new_signed_with_payer(
            &[ix],
            Some(&sponsor.pubkey()),
            &[&sponsor, &sess0],
            svm.latest_blockhash(),
        );
        assert!(svm.send_transaction(tx).is_err());
        assert_eq!(load_match(&svm, &m_wait).has_committed, [false, false]);
    }

    // REQ-24: Advance past sess0 expiry (30s) AND past turn_deadline (60s) ->
    // sess0 fails with UnauthorizedTurnSigner, while main wallet still succeeds after deadline (REQ-27)!
    warp_clock(&mut svm, 61);
    let expired_sess_lock = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::LockTurn {
                signer: to_anchor_pk(sess0.pubkey()),
                match_account: to_anchor_pk(m_wait),
            },
            cat_mouse::instruction::LockTurn {
                seat: 0,
                commitment: [9u8; 32],
            },
        )],
        Some(&sponsor.pubkey()),
        &[&sponsor, &sess0],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(expired_sess_lock),
        CatMouseError::UnauthorizedTurnSigner,
    );

    // REQ-27: Valid main wallet lock 1s AFTER turn_deadline still succeeds!
    let p0_valid = TurnPlan::stay();
    let s0 = [10u8; 32];
    let c0 = compute_turn_commitment(&m_wait.to_bytes(), 1, 1, 0, &p0_valid, &s0);
    let late_lock0 = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::LockTurn {
                signer: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m_wait),
            },
            cat_mouse::instruction::LockTurn {
                seat: 0,
                commitment: c0,
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(late_lock0)
        .expect("REQ-27: lock after deadline must succeed until timeout closure");

    // REQ-28 (re-lock attempt): Seat 0 changing commitment fails with AlreadyCommittedThisTurn
    let relock0 = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::LockTurn {
                signer: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m_wait),
            },
            cat_mouse::instruction::LockTurn {
                seat: 0,
                commitment: [99u8; 32],
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(relock0),
        CatMouseError::AlreadyCommittedThisTurn,
    );
    assert_eq!(load_match(&svm, &m_wait).commits[0], c0);

    // REQ-30: Reveal before seat 1 locks fails with BothLocksRequiredBeforeReveal
    let early_rev = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::RevealTurn {
                signer: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m_wait),
                vault: to_anchor_pk(v_wait),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                treasury: to_anchor_pk(treasury_pk),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::RevealTurn {
                seat: 0,
                plan: p0_valid.clone(),
                salt: s0,
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(early_rev),
        CatMouseError::BothLocksRequiredBeforeReveal,
    );

    // REQ-29: Seat 1 locks at time t -> phase enters AwaitingReveals with deadline t + 60
    let p1_valid = TurnPlan::stay();
    let s1 = [20u8; 32];
    let c1 = compute_turn_commitment(&m_wait.to_bytes(), 1, 1, 1, &p1_valid, &s1);
    let t_lock1 = svm.get_sysvar::<solana_clock::Clock>().unix_timestamp;
    let lock1_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::LockTurn {
                signer: to_anchor_pk(sess1.pubkey()),
                match_account: to_anchor_pk(m_wait),
            },
            cat_mouse::instruction::LockTurn {
                seat: 1,
                commitment: c1,
            },
        )],
        Some(&sponsor.pubkey()),
        &[&sponsor, &sess1],
        svm.latest_blockhash(),
    );
    svm.send_transaction(lock1_tx).unwrap();
    let after_locks = load_match(&svm, &m_wait);
    assert_eq!(after_locks.phase, CommitRevealPhase::AwaitingReveals);
    assert_eq!(after_locks.turn_deadline, t_lock1 + 60);

    // REQ-28 (lock outside lock phase): Fails with NotAwaitingLocks
    svm.expire_blockhash();
    let lock_in_reveal = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::LockTurn {
                signer: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m_wait),
            },
            cat_mouse::instruction::LockTurn {
                seat: 0,
                commitment: c0,
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(lock_in_reveal),
        CatMouseError::NotAwaitingLocks,
    );

    // REQ-32: Wrong salt fails with CommitmentMismatch
    let wrong_salt = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::RevealTurn {
                signer: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m_wait),
                vault: to_anchor_pk(v_wait),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                treasury: to_anchor_pk(treasury_pk),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::RevealTurn {
                seat: 0,
                plan: p0_valid.clone(),
                salt: [99u8; 32],
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(wrong_salt),
        CatMouseError::CommitmentMismatch,
    );

    // REQ-31 & REQ-34: Seat 0 reveals validly first; duplicate reveal_turn fails with AlreadyRevealedThisTurn;
    // then batch_reveal_turns passes a DIFFERENT plan for seat 0 while revealing seat 1 ->
    // stored seat-0 plan is preserved and turn resolves once, advancing to turn 2 with empty slots!
    let rev0_tx = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::RevealTurn {
                signer: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m_wait),
                vault: to_anchor_pk(v_wait),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                treasury: to_anchor_pk(treasury_pk),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::RevealTurn {
                seat: 0,
                plan: p0_valid.clone(),
                salt: s0,
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(rev0_tx).unwrap();

    svm.expire_blockhash();
    let dup_rev0 = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::RevealTurn {
                signer: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m_wait),
                vault: to_anchor_pk(v_wait),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                treasury: to_anchor_pk(treasury_pk),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::RevealTurn {
                seat: 0,
                plan: p0_valid.clone(),
                salt: s0,
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(dup_rev0),
        CatMouseError::AlreadyRevealedThisTurn,
    );

    let orig_cat_pos = load_match(&svm, &m_wait).engine.round.cat_pos;
    let batch_preserve = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::BatchRevealTurns {
                fee_payer: to_anchor_pk(sponsor.pubkey()),
                seat_zero_signer: to_anchor_pk(creator.pubkey()),
                seat_one_signer: to_anchor_pk(sess1.pubkey()),
                match_account: to_anchor_pk(m_wait),
                vault: to_anchor_pk(v_wait),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                treasury: to_anchor_pk(treasury_pk),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::BatchRevealTurns {
                plan_zero: TurnPlan::move_only(vec![Direction::Right]), // Different plan ignored!
                salt_zero: [77u8; 32],
                plan_one: p1_valid,
                salt_one: s1,
            },
        )],
        Some(&sponsor.pubkey()),
        &[&sponsor, &creator, &sess1],
        svm.latest_blockhash(),
    );
    svm.send_transaction(batch_preserve)
        .expect("REQ-31: batch must preserve seat 0's first verified reveal");
    let after_t1 = load_match(&svm, &m_wait);
    assert_eq!(after_t1.engine.round.turn_number, 2);
    assert_eq!(after_t1.engine.round.cat_pos, orig_cat_pos); // Stayed per stored seat-0 plan!
    assert_eq!(after_t1.phase, CommitRevealPhase::AwaitingLocks);
    assert_eq!(after_t1.has_committed, [false, false]);
    assert_eq!(after_t1.revealed_plans, [None, None]);

    // REQ-33: Cat committing & revealing a diagonal move in Classic fails with IllegalTurnPlan
    let illegal_diag = TurnPlan::move_only(vec![Direction::DownRight]);
    let sd0 = [33u8; 32];
    let sd1 = [34u8; 32];
    let cd0 = compute_turn_commitment(&m_wait.to_bytes(), 1, 2, 0, &illegal_diag, &sd0);
    let cd1 = compute_turn_commitment(&m_wait.to_bytes(), 1, 2, 1, &TurnPlan::stay(), &sd1);
    let lock_t2 = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::BatchLockTurns {
                fee_payer: to_anchor_pk(sponsor.pubkey()),
                seat_zero_signer: to_anchor_pk(creator.pubkey()),
                seat_one_signer: to_anchor_pk(sess1.pubkey()),
                match_account: to_anchor_pk(m_wait),
            },
            cat_mouse::instruction::BatchLockTurns {
                commitment_zero: cd0,
                commitment_one: cd1,
            },
        )],
        Some(&sponsor.pubkey()),
        &[&sponsor, &creator, &sess1],
        svm.latest_blockhash(),
    );
    svm.send_transaction(lock_t2).unwrap();

    let rev_illegal = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::RevealTurn {
                signer: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m_wait),
                vault: to_anchor_pk(v_wait),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                treasury: to_anchor_pk(treasury_pk),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::RevealTurn {
                seat: 0,
                plan: illegal_diag,
                salt: sd0,
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(rev_illegal),
        CatMouseError::IllegalTurnPlan,
    );

    // REQ-35 & REQ-36: Classic match with scores 5 vs 8 -> Seat 0 wins
    let (m_win, _) = play_classic_match_to_scores(
        &mut svm,
        config_pda,
        treasury_pk,
        &creator,
        &opponent,
        &sponsor,
        36,
        0,
        5,
        8,
    );
    let win_state = load_match(&svm, &m_win);
    assert_eq!(win_state.engine.cat_scores_by_seat, [5, 8]);
    assert_eq!(
        win_state.engine.outcome,
        MatchOutcome::Winner { winning_seat: 0 }
    );

    // REQ-37: Classic match with equal scores 7 vs 7 -> Draw
    let (m_draw, _) = play_classic_match_to_scores(
        &mut svm,
        config_pda,
        treasury_pk,
        &creator,
        &opponent,
        &sponsor,
        37,
        0,
        7,
        7,
    );
    let draw_state = load_match(&svm, &m_draw);
    assert_eq!(draw_state.engine.cat_scores_by_seat, [7, 7]);
    assert_eq!(draw_state.engine.outcome, MatchOutcome::Draw);
}

#[test]
fn req38_to_req47_settlement_fees_draws_cancellation_and_timeouts() {
    let (mut svm, admin, treasury_pk, config_pda, _collection_pk) = setup_svm();
    let creator = Keypair::new();
    let opponent = Keypair::new();
    let sponsor = Keypair::new();
    let bystander = Keypair::new();
    for kp in [&creator, &opponent, &sponsor, &bystander] {
        svm.airdrop(&kp.pubkey(), 5_000_000_000).unwrap();
    }
    // Pre-fund treasury above rent-exempt minimum so small fee transfers (< 890,880) always succeed!
    svm.airdrop(&treasury_pk, 1_000_000).unwrap();

    // Set fee to 200 bps (2.00%) for REQ-38, REQ-39, REQ-40
    let set_fee = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::UpdateConfig {
                admin: to_anchor_pk(admin.pubkey()),
                config: to_anchor_pk(config_pda),
            },
            cat_mouse::instruction::UpdateConfig {
                args: UpdateConfigArgs {
                    treasury: to_anchor_pk(treasury_pk),
                    fee_bps: 200,
                    default_join_timeout_secs: 300,
                    default_turn_timeout_secs: 60,
                    paused: false,
                },
            },
        )],
        Some(&admin.pubkey()),
        &[&admin],
        svm.latest_blockhash(),
    );
    svm.send_transaction(set_fee).unwrap();

    // REQ-38 & REQ-39: 2,000,000 pot @ 200 bps -> winner gets 1,960,000, treasury gets 40,000
    // Have opponent (Seat 1) win (R1=8, R2=5) so we can verify exact +1,960,000 payout with zero rent noise!
    let o_before = svm.get_account(&opponent.pubkey()).unwrap().lamports;
    let t_before = svm.get_account(&treasury_pk).unwrap().lamports;
    let (m_fee_win, v_fee_win) = play_classic_match_to_scores(
        &mut svm,
        config_pda,
        treasury_pk,
        &creator,
        &opponent,
        &sponsor,
        38,
        1_000_000,
        8,
        5,
    );
    assert_eq!(
        load_match(&svm, &m_fee_win).engine.outcome,
        MatchOutcome::Winner { winning_seat: 1 }
    );
    let t_after = svm.get_account(&treasury_pk).unwrap().lamports;
    assert_eq!(
        t_after - t_before,
        40_000,
        "REQ-39: treasury gets floor(2M * 200 / 10000)"
    );
    assert_eq!(
        svm.get_account(&v_fee_win).map(|a| a.lamports).unwrap_or(0),
        0
    );
    // Opponent deposited 1,000,000 + paid 5,000 tx fee on join_match, and received exact 1,960,000 payout!
    let o_after = svm.get_account(&opponent.pubkey()).unwrap().lamports;
    assert_eq!(
        o_after - o_before,
        1_960_000 - 1_000_000 - 5_000,
        "REQ-38: winner receives exact 1,960,000 lamports"
    );

    // REQ-40: Draw on 2,000,000 pot @ 200 bps -> 1,000,000 each, 0 fee to treasury
    let t_before_draw = svm.get_account(&treasury_pk).unwrap().lamports;
    let o_before_draw = svm.get_account(&opponent.pubkey()).unwrap().lamports;
    let (_, v_draw) = play_classic_match_to_scores(
        &mut svm,
        config_pda,
        treasury_pk,
        &creator,
        &opponent,
        &sponsor,
        40,
        1_000_000,
        6,
        6,
    );
    assert_eq!(
        svm.get_account(&treasury_pk).unwrap().lamports,
        t_before_draw,
        "REQ-40: draw charges zero platform fee"
    );
    assert_eq!(
        svm.get_account(&v_draw).map(|a| a.lamports).unwrap_or(0),
        0
    );
    // Opponent only paid 5,000 lamports tx fee on join_match and got 1,000,000 stake back!
    let o_after_draw = svm.get_account(&opponent.pubkey()).unwrap().lamports;
    assert_eq!(o_before_draw - o_after_draw, 5_000);

    // REQ-41: Supplying wrong treasury destination on reveal fails with InvalidPayoutAccount
    let (m41, v41) = match_and_vault_pdas(&creator.pubkey(), 41);
    svm.expire_blockhash();
    let setup41 = Transaction::new_signed_with_payer(
        &[
            convert_ix(
                cat_mouse::accounts::CreateMatch {
                    creator: to_anchor_pk(creator.pubkey()),
                    config: to_anchor_pk(config_pda),
                    match_account: to_anchor_pk(m41),
                    vault: to_anchor_pk(v41),
                    outfit_asset: None,
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::CreateMatch {
                    args: CreateMatchArgs {
                        match_id: 41,
                        wager_lamports: 1_000_000,
                        ruleset: Ruleset::classic(),
                        session_key: anchor_lang::prelude::Pubkey::default(),
                        session_expires_at: 0,
                        equipped_outfit: OUTFIT_NONE,
                    },
                },
            ),
            convert_ix(
                cat_mouse::accounts::JoinMatch {
                    opponent: to_anchor_pk(opponent.pubkey()),
                    config: to_anchor_pk(config_pda),
                    match_account: to_anchor_pk(m41),
                    vault: to_anchor_pk(v41),
                    outfit_asset: None,
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::JoinMatch {
                    args: JoinMatchArgs {
                        session_key: anchor_lang::prelude::Pubkey::default(),
                        session_expires_at: 0,
                        equipped_outfit: OUTFIT_NONE,
                    },
                },
            ),
        ],
        Some(&creator.pubkey()),
        &[&creator, &opponent],
        svm.latest_blockhash(),
    );
    svm.send_transaction(setup41).unwrap();

    let c0_41 = compute_turn_commitment(&m41.to_bytes(), 1, 1, 0, &TurnPlan::stay(), &[1u8; 32]);
    let c1_41 = compute_turn_commitment(&m41.to_bytes(), 1, 1, 1, &TurnPlan::stay(), &[2u8; 32]);
    let lock41 = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::BatchLockTurns {
                fee_payer: to_anchor_pk(sponsor.pubkey()),
                seat_zero_signer: to_anchor_pk(creator.pubkey()),
                seat_one_signer: to_anchor_pk(opponent.pubkey()),
                match_account: to_anchor_pk(m41),
            },
            cat_mouse::instruction::BatchLockTurns {
                commitment_zero: c0_41,
                commitment_one: c1_41,
            },
        )],
        Some(&sponsor.pubkey()),
        &[&sponsor, &creator, &opponent],
        svm.latest_blockhash(),
    );
    svm.send_transaction(lock41).unwrap();

    let wrong_treasury_rev = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::BatchRevealTurns {
                fee_payer: to_anchor_pk(sponsor.pubkey()),
                seat_zero_signer: to_anchor_pk(creator.pubkey()),
                seat_one_signer: to_anchor_pk(opponent.pubkey()),
                match_account: to_anchor_pk(m41),
                vault: to_anchor_pk(v41),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                treasury: to_anchor_pk(bystander.pubkey()), // Wrong treasury!
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::BatchRevealTurns {
                plan_zero: TurnPlan::stay(),
                salt_zero: [1u8; 32],
                plan_one: TurnPlan::stay(),
                salt_one: [2u8; 32],
            },
        )],
        Some(&sponsor.pubkey()),
        &[&sponsor, &creator, &opponent],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(wrong_treasury_rev),
        CatMouseError::InvalidPayoutAccount,
    );

    // REQ-42 (active cancel): creator cancelling active match m41 fails with MatchNotOpenForJoin
    let cancel_active = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CancelMatch {
                creator: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m41),
                vault: to_anchor_pk(v41),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CancelMatch {},
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(cancel_active),
        CatMouseError::MatchNotOpenForJoin,
    );

    // REQ-44 & REQ-47: Neither player revealed on m41:
    // - Claiming AT exact turn_deadline fails with DeadlineNotYetExpired
    // - Nonparticipant claiming past deadline fails with UnauthorizedTurnSigner
    // - Participant claiming past deadline splits 2,000,000 pot (1,000,000 each, 0 fee)
    let td41 = load_match(&svm, &m41).turn_deadline;
    let now41 = svm.get_sysvar::<solana_clock::Clock>().unix_timestamp;
    warp_clock(&mut svm, td41 - now41); // Exact deadline!
    let at_dl_claim = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::ClaimTimeout {
                caller: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m41),
                vault: to_anchor_pk(v41),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::ClaimTimeout {},
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(at_dl_claim),
        CatMouseError::DeadlineNotYetExpired,
    );

    warp_clock(&mut svm, 1); // 1 second past deadline
    let nonpart_claim = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::ClaimTimeout {
                caller: to_anchor_pk(bystander.pubkey()),
                match_account: to_anchor_pk(m41),
                vault: to_anchor_pk(v41),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::ClaimTimeout {},
        )],
        Some(&bystander.pubkey()),
        &[&bystander],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(nonpart_claim),
        CatMouseError::UnauthorizedTurnSigner,
    );

    let c_pre_split = svm.get_account(&creator.pubkey()).unwrap().lamports;
    let o_pre_split = svm.get_account(&opponent.pubkey()).unwrap().lamports;
    let split_claim = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::ClaimTimeout {
                caller: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m41),
                vault: to_anchor_pk(v41),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(opponent.pubkey()),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::ClaimTimeout {},
        )],
        Some(&sponsor.pubkey()),
        &[&sponsor, &creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(split_claim)
        .expect("REQ-47: mutual inactivity splits pot");
    assert_eq!(
        svm.get_account(&creator.pubkey()).unwrap().lamports - c_pre_split,
        1_000_000
    );
    assert_eq!(
        svm.get_account(&opponent.pubkey()).unwrap().lamports - o_pre_split,
        1_000_000
    );
    assert_eq!(svm.get_account(&v41).map(|a| a.lamports).unwrap_or(0), 0);

    // REQ-42 (non-creator cancel) & REQ-45 (unmatched timeout refund)
    let (m45, v45) = match_and_vault_pdas(&creator.pubkey(), 45);
    let open45 = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CreateMatch {
                creator: to_anchor_pk(creator.pubkey()),
                config: to_anchor_pk(config_pda),
                match_account: to_anchor_pk(m45),
                vault: to_anchor_pk(v45),
                outfit_asset: None,
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CreateMatch {
                args: CreateMatchArgs {
                    match_id: 45,
                    wager_lamports: 1_000_000,
                    ruleset: Ruleset::classic(),
                    session_key: anchor_lang::prelude::Pubkey::default(),
                    session_expires_at: 0,
                    equipped_outfit: OUTFIT_NONE,
                },
            },
        )],
        Some(&creator.pubkey()),
        &[&creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(open45).unwrap();

    let noncreator_cancel = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::CancelMatch {
                creator: to_anchor_pk(opponent.pubkey()),
                match_account: to_anchor_pk(m45),
                vault: to_anchor_pk(v45),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::CancelMatch {},
        )],
        Some(&opponent.pubkey()),
        &[&opponent],
        svm.latest_blockhash(),
    );
    assert_custom_err(
        svm.send_transaction(noncreator_cancel),
        CatMouseError::UnauthorizedTurnSigner,
    );

    let jd45 = load_match(&svm, &m45).join_deadline;
    let now45 = svm.get_sysvar::<solana_clock::Clock>().unix_timestamp;
    warp_clock(&mut svm, (jd45 - now45) + 1);

    let c_pre45 = svm.get_account(&creator.pubkey()).unwrap().lamports;
    let unmatched_timeout = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::ClaimTimeout {
                caller: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(m45),
                vault: to_anchor_pk(v45),
                creator_wallet: to_anchor_pk(creator.pubkey()),
                opponent_wallet: to_anchor_pk(creator.pubkey()),
                system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
            },
            cat_mouse::instruction::ClaimTimeout {},
        )],
        Some(&sponsor.pubkey()),
        &[&sponsor, &creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(unmatched_timeout)
        .expect("REQ-45: creator recovers unmatched expired challenge");
    assert_eq!(
        svm.get_account(&creator.pubkey()).unwrap().lamports - c_pre45,
        1_000_000
    );
    assert_eq!(svm.get_account(&v45).map(|a| a.lamports).unwrap_or(0), 0);
}

#[test]
fn req06_req48_req49_stateful_invariants_and_fund_conservation_fuzz() {
    let (mut svm, admin, treasury_pk, config_pda, _collection_pk) = setup_svm();
    let creator = Keypair::new();
    let opponent = Keypair::new();
    let sponsor = Keypair::new();
    let alt_treasury = Keypair::new();
    for kp in [&creator, &opponent, &sponsor] {
        svm.airdrop(&kp.pubkey(), 20_000_000_000).unwrap();
    }
    svm.airdrop(&treasury_pk, 2_000_000).unwrap();
    svm.airdrop(&alt_treasury.pubkey(), 2_000_000).unwrap();

    struct TrackedMatch {
        pda: Pubkey,
        vault: Pubkey,
        wager: u64,
        fee_bps: u16,
        treasury: Pubkey,
        turn_timeout: u32,
        terminal_count: u8,
    }

    let specs = [
        (500u64, 0u64, 0u16, treasury_pk, 60u32),
        (501, 1_000_000, 150, treasury_pk, 45),
        (502, 2_500_000, 500, alt_treasury.pubkey(), 90),
        (503, 1_500_000, 200, treasury_pk, 30),
        (504, 1_000_001, 250, alt_treasury.pubkey(), 60), // Odd wager -> tests draw/split remainder!
        (505, 0, 500, treasury_pk, 120),
    ];

    let mut tracked = Vec::new();
    for (match_id, wager, fee_bps, treas, turn_t) in specs {
        svm.expire_blockhash();
        let upd = Transaction::new_signed_with_payer(
            &[convert_ix(
                cat_mouse::accounts::UpdateConfig {
                    admin: to_anchor_pk(admin.pubkey()),
                    config: to_anchor_pk(config_pda),
                },
                cat_mouse::instruction::UpdateConfig {
                    args: UpdateConfigArgs {
                        treasury: to_anchor_pk(treas),
                        fee_bps,
                        default_join_timeout_secs: 120,
                        default_turn_timeout_secs: turn_t,
                        paused: false,
                    },
                },
            )],
            Some(&admin.pubkey()),
            &[&admin],
            svm.latest_blockhash(),
        );
        svm.send_transaction(upd).unwrap();

        let (m_pda, v_pda) = match_and_vault_pdas(&creator.pubkey(), match_id);
        let create_tx = Transaction::new_signed_with_payer(
            &[convert_ix(
                cat_mouse::accounts::CreateMatch {
                    creator: to_anchor_pk(creator.pubkey()),
                    config: to_anchor_pk(config_pda),
                    match_account: to_anchor_pk(m_pda),
                    vault: to_anchor_pk(v_pda),
                    outfit_asset: None,
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::CreateMatch {
                    args: CreateMatchArgs {
                        match_id,
                        wager_lamports: wager,
                        ruleset: Ruleset::classic(),
                        session_key: anchor_lang::prelude::Pubkey::default(),
                        session_expires_at: 0,
                        equipped_outfit: OUTFIT_NONE,
                    },
                },
            )],
            Some(&creator.pubkey()),
            &[&creator],
            svm.latest_blockhash(),
        );
        svm.send_transaction(create_tx).unwrap();
        tracked.push(TrackedMatch {
            pda: m_pda,
            vault: v_pda,
            wager,
            fee_bps,
            treasury: treas,
            turn_timeout: turn_t,
            terminal_count: 0,
        });
    }

    // Mutate global config drastically AFTER all matches exist -> REQ-06 must preserve every snapshot!
    let drastic_upd = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::UpdateConfig {
                admin: to_anchor_pk(admin.pubkey()),
                config: to_anchor_pk(config_pda),
            },
            cat_mouse::instruction::UpdateConfig {
                args: UpdateConfigArgs {
                    treasury: to_anchor_pk(sponsor.pubkey()),
                    fee_bps: 499,
                    default_join_timeout_secs: 86_400,
                    default_turn_timeout_secs: 15,
                    paused: true,
                },
            },
        )],
        Some(&admin.pubkey()),
        &[&admin],
        svm.latest_blockhash(),
    );
    svm.send_transaction(drastic_upd).unwrap();

    let assert_req06_all = |svm: &LiteSVM, list: &[TrackedMatch]| {
        for tm in list {
            let m = load_match(svm, &tm.pda);
            assert_eq!(m.wager_lamports, tm.wager);
            assert_eq!(m.fee_bps_snapshot, tm.fee_bps);
            assert_eq!(m.treasury_snapshot, to_anchor_pk(tm.treasury));
            assert_eq!(m.turn_timeout_secs, tm.turn_timeout);
        }
    };
    assert_req06_all(&svm, &tracked);

    // Interleave diverse terminal paths across the 6 matches & verify exact lamport conservation (REQ-49)
    // Match 0 & 1: Cancel before join
    for idx in [0usize, 1usize] {
        let tm = &mut tracked[idx];
        let v_pre = svm.get_account(&tm.vault).map(|a| a.lamports).unwrap_or(0);
        let c_pre = svm.get_account(&creator.pubkey()).unwrap().lamports;
        svm.expire_blockhash();
        let tx = Transaction::new_signed_with_payer(
            &[convert_ix(
                cat_mouse::accounts::CancelMatch {
                    creator: to_anchor_pk(creator.pubkey()),
                    match_account: to_anchor_pk(tm.pda),
                    vault: to_anchor_pk(tm.vault),
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::CancelMatch {},
            )],
            Some(&sponsor.pubkey()),
            &[&sponsor, &creator],
            svm.latest_blockhash(),
        );
        svm.send_transaction(tx).unwrap();
        tm.terminal_count += 1;
        let v_post = svm.get_account(&tm.vault).map(|a| a.lamports).unwrap_or(0);
        let c_delta = svm.get_account(&creator.pubkey()).unwrap().lamports - c_pre;
        assert_eq!(v_pre - v_post, c_delta, "REQ-49 cancel conservation");
        assert_eq!(v_post, 0);
    }

    // Matches 2, 3, 4: Join them while within join deadline
    for idx in [2usize, 3usize, 4usize] {
        let tm = &tracked[idx];
        svm.expire_blockhash();
        let join_tx = Transaction::new_signed_with_payer(
            &[convert_ix(
                cat_mouse::accounts::JoinMatch {
                    opponent: to_anchor_pk(opponent.pubkey()),
                    config: to_anchor_pk(config_pda),
                    match_account: to_anchor_pk(tm.pda),
                    vault: to_anchor_pk(tm.vault),
                    outfit_asset: None,
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::JoinMatch {
                    args: JoinMatchArgs {
                        session_key: anchor_lang::prelude::Pubkey::default(),
                        session_expires_at: 0,
                        equipped_outfit: OUTFIT_NONE,
                    },
                },
            )],
            Some(&opponent.pubkey()),
            &[&opponent],
            svm.latest_blockhash(),
        );
        svm.send_transaction(join_tx).unwrap();
    }
    assert_req06_all(&svm, &tracked);

    // Match 2: Seat 0 locks only -> forfeit to Seat 0 past deadline
    let c0_m2 = compute_turn_commitment(&tracked[2].pda.to_bytes(), 1, 1, 0, &TurnPlan::stay(), &[1u8; 32]);
    let lock_m2 = Transaction::new_signed_with_payer(
        &[convert_ix(
            cat_mouse::accounts::LockTurn {
                signer: to_anchor_pk(creator.pubkey()),
                match_account: to_anchor_pk(tracked[2].pda),
            },
            cat_mouse::instruction::LockTurn {
                seat: 0,
                commitment: c0_m2,
            },
        )],
        Some(&sponsor.pubkey()),
        &[&sponsor, &creator],
        svm.latest_blockhash(),
    );
    svm.send_transaction(lock_m2).unwrap();

    // Match 3: Both lock, only Seat 1 reveals -> forfeit to Seat 1 past deadline (REQ-46 reveal phase!)
    let c0_m3 = compute_turn_commitment(&tracked[3].pda.to_bytes(), 1, 1, 0, &TurnPlan::stay(), &[2u8; 32]);
    let c1_m3 = compute_turn_commitment(&tracked[3].pda.to_bytes(), 1, 1, 1, &TurnPlan::stay(), &[3u8; 32]);
    let m3_lock_rev1 = Transaction::new_signed_with_payer(
        &[
            convert_ix(
                cat_mouse::accounts::BatchLockTurns {
                    fee_payer: to_anchor_pk(sponsor.pubkey()),
                    seat_zero_signer: to_anchor_pk(creator.pubkey()),
                    seat_one_signer: to_anchor_pk(opponent.pubkey()),
                    match_account: to_anchor_pk(tracked[3].pda),
                },
                cat_mouse::instruction::BatchLockTurns {
                    commitment_zero: c0_m3,
                    commitment_one: c1_m3,
                },
            ),
            convert_ix(
                cat_mouse::accounts::RevealTurn {
                    signer: to_anchor_pk(opponent.pubkey()),
                    match_account: to_anchor_pk(tracked[3].pda),
                    vault: to_anchor_pk(tracked[3].vault),
                    creator_wallet: to_anchor_pk(creator.pubkey()),
                    opponent_wallet: to_anchor_pk(opponent.pubkey()),
                    treasury: to_anchor_pk(tracked[3].treasury),
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::RevealTurn {
                    seat: 1,
                    plan: TurnPlan::stay(),
                    salt: [3u8; 32],
                },
            ),
        ],
        Some(&sponsor.pubkey()),
        &[&sponsor, &creator, &opponent],
        svm.latest_blockhash(),
    );
    svm.send_transaction(m3_lock_rev1).unwrap();

    // Warp past all join and turn deadlines (300s) and recover Matches 2, 3, 4 (mutual split w/ odd pot), and 5 (unmatched free)
    warp_clock(&mut svm, 300);
    for idx in [2usize, 3usize, 4usize, 5usize] {
        let tm = &mut tracked[idx];
        let v_pre = svm.get_account(&tm.vault).map(|a| a.lamports).unwrap_or(0);
        let c_pre = svm.get_account(&creator.pubkey()).unwrap().lamports;
        let o_pre = svm.get_account(&opponent.pubkey()).unwrap().lamports;
        let t_pre = svm.get_account(&tm.treasury).unwrap().lamports;
        let opp_acc = if idx == 5 {
            creator.pubkey()
        } else {
            opponent.pubkey()
        };

        svm.expire_blockhash();
        let claim = Transaction::new_signed_with_payer(
            &[convert_ix(
                cat_mouse::accounts::ClaimTimeout {
                    caller: to_anchor_pk(creator.pubkey()),
                    match_account: to_anchor_pk(tm.pda),
                    vault: to_anchor_pk(tm.vault),
                    creator_wallet: to_anchor_pk(creator.pubkey()),
                    opponent_wallet: to_anchor_pk(opp_acc),
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::ClaimTimeout {},
            )],
            Some(&sponsor.pubkey()),
            &[&sponsor, &creator],
            svm.latest_blockhash(),
        );
        svm.send_transaction(claim).unwrap();
        tm.terminal_count += 1;

        let v_post = svm.get_account(&tm.vault).map(|a| a.lamports).unwrap_or(0);
        let distributed = (svm.get_account(&creator.pubkey()).unwrap().lamports - c_pre)
            + (svm.get_account(&opponent.pubkey()).unwrap().lamports - o_pre)
            + (svm.get_account(&tm.treasury).unwrap().lamports - t_pre);
        assert_eq!(v_post, 0, "REQ-49 vault must drain cleanly");
        assert_eq!(v_pre - v_post, distributed, "REQ-49 exact lamport conservation");
    }

    assert_req06_all(&svm, &tracked);

    // REQ-48: Attempt repeat cancel, repeat timeout, and post-close lock on EVERY closed match -> ALL MUST FAIL!
    for tm in &tracked {
        assert_eq!(tm.terminal_count, 1);
        svm.expire_blockhash();

        let dup_cancel = Transaction::new_signed_with_payer(
            &[convert_ix(
                cat_mouse::accounts::CancelMatch {
                    creator: to_anchor_pk(creator.pubkey()),
                    match_account: to_anchor_pk(tm.pda),
                    vault: to_anchor_pk(tm.vault),
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::CancelMatch {},
            )],
            Some(&sponsor.pubkey()),
            &[&sponsor, &creator],
            svm.latest_blockhash(),
        );
        assert_custom_err(
            svm.send_transaction(dup_cancel),
            CatMouseError::MatchAlreadyClosed,
        );

        let dup_timeout = Transaction::new_signed_with_payer(
            &[convert_ix(
                cat_mouse::accounts::ClaimTimeout {
                    caller: to_anchor_pk(creator.pubkey()),
                    match_account: to_anchor_pk(tm.pda),
                    vault: to_anchor_pk(tm.vault),
                    creator_wallet: to_anchor_pk(creator.pubkey()),
                    opponent_wallet: to_anchor_pk(opponent.pubkey()),
                    system_program: to_anchor_pk(SYSTEM_PROGRAM_ID),
                },
                cat_mouse::instruction::ClaimTimeout {},
            )],
            Some(&sponsor.pubkey()),
            &[&sponsor, &creator],
            svm.latest_blockhash(),
        );
        assert_custom_err(
            svm.send_transaction(dup_timeout),
            CatMouseError::MatchAlreadyClosed,
        );

        let post_lock = Transaction::new_signed_with_payer(
            &[convert_ix(
                cat_mouse::accounts::LockTurn {
                    signer: to_anchor_pk(creator.pubkey()),
                    match_account: to_anchor_pk(tm.pda),
                },
                cat_mouse::instruction::LockTurn {
                    seat: 0,
                    commitment: [0u8; 32],
                },
            )],
            Some(&sponsor.pubkey()),
            &[&sponsor, &creator],
            svm.latest_blockhash(),
        );
        assert_custom_err(svm.send_transaction(post_lock), CatMouseError::MatchNotActive);
    }
}
