# Modular Extension Guide — Adding New Powers & Rules

Because the game rules live in a single pure-Rust crate (`crates/engine`) shared by both `programs/cat_mouse` (Anchor) and `apps/web` (via `crates/engine-wasm`), adding a new tactical power or board mechanic requires **zero duplicated rule logic** and **zero changes to commit-reveal or escrow accounting**.

## Adding a New Kitchen Spin Power in 3 Steps

### Step 1: Engine Handler (`crates/engine`)
1. Add your variant to `AbilityKind` and `AbilityAction` in `crates/engine/src/action.rs`.
2. Add a focused single-purpose module in `crates/engine/src/abilities/` implementing `validate(...)` and `execute(...)`, and wire it in `crates/engine/src/abilities/mod.rs` under either `AbilityPhase::PreMove` (e.g., `PlaceWall`, `ButterSlick`, `PlaceTrap`, `EspressoDash`) or `AbilityPhase::PostMove` (e.g., `ShoeSnipe`, `RollingPin`).
3. Emit a semantic `ReplayEvent` variant in `crates/engine/src/replay.rs` so the UI knows what to animate.

### Step 2: Frontend Button Descriptor (`apps/web/src/engine/abilityCatalog.ts`)
Add one entry to `CAT_ABILITY_CATALOG` specifying its `kind`, `label`, `spinTitle` (for the animated Kitchen Spin roulette banner), `shortHint`, and `targetType` (`place_empty`, `snipe_range`, `cardinal_lane`, or `self_buff`). The wooden token tray and roulette reel pick it up automatically.

### Step 3: Stage Effect Animation (`apps/web/src/stage/effects/registry.ts`)
Register an async `GSAP` + `2D Canvas` handler for your new `ReplayEvent` variant in `REPLAY_EFFECT_REGISTRY`. Every turn replay automatically awaits each event's animation beat in sequence!

## Changing Board Sizes or Tuning Spin Balance
All balance knobs (`board_width`, `board_height`, `max_turns`, `mouse_diagonal_movement`, `mouse_stay_stamina`, `spin_interval_turns`, `spin_before_final_turn`, `wall_ttl_turns`, `butter_ttl_turns`, `trap_ttl_turns`, `snipe_min_range`, `snipe_max_range`, `espresso_bonus_steps`) live on `Ruleset` (`crates/engine/src/ruleset.rs`) and are snapshotted per match on-chain inside `MatchAccount`.
