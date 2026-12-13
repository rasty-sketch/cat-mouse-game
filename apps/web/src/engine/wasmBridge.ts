import initWasm, {
  build_ruleset,
  choose_bot_plan_json,
  compute_commitment_bytes,
  compute_legal_targets,
  create_local_match,
  play_local_turn,
  validate_player_plan,
} from "../wasm-pkg/cat_mouse_engine_wasm";
import type {
  Direction,
  EngineMatchState,
  LegalTargets,
  ReplayEvent,
  Role,
  RoundState,
  Ruleset,
  TurnPlan,
  ValidationResult,
} from "./types";

let wasmReadyPromise: Promise<void> | null = null;

export function ensureEngineWasm(): Promise<void> {
  if (!wasmReadyPromise) {
    wasmReadyPromise = initWasm().then(() => undefined);
  }
  return wasmReadyPromise;
}

export function wasmBuildRuleset(
  preset: "classic" | "kitchen_chaos",
  width: number,
  height: number,
  seed = Math.floor(Math.random() * 0xffffffff),
): Ruleset {
  return JSON.parse(build_ruleset(preset, width, height, seed >>> 0)) as Ruleset;
}

export function wasmCreateMatch(
  ruleset: Ruleset,
  seed = Math.floor(Math.random() * 0xffffffff),
): EngineMatchState {
  return JSON.parse(create_local_match(JSON.stringify(ruleset), seed >>> 0)) as EngineMatchState;
}

export function wasmValidatePlan(
  round: RoundState,
  ruleset: Ruleset,
  role: Role,
  plan: TurnPlan,
): ValidationResult {
  return JSON.parse(
    validate_player_plan(
      JSON.stringify(round),
      JSON.stringify(ruleset),
      role,
      JSON.stringify(plan),
    ),
  ) as ValidationResult;
}

export function wasmComputeLegalTargets(
  round: RoundState,
  ruleset: Ruleset,
  role: Role,
  queuedSteps: Direction[],
  espressoActive = false,
): LegalTargets {
  return JSON.parse(
    compute_legal_targets(
      JSON.stringify(round),
      JSON.stringify(ruleset),
      role,
      JSON.stringify(queuedSteps),
      espressoActive,
    ),
  ) as LegalTargets;
}

export function wasmChooseBotPlan(
  round: RoundState,
  ruleset: Ruleset,
  role: Role,
  entropy = Math.floor(Math.random() * 0xffffffff),
): TurnPlan {
  return JSON.parse(
    choose_bot_plan_json(JSON.stringify(round), JSON.stringify(ruleset), role, entropy >>> 0),
  ) as TurnPlan;
}

export interface LocalTurnStepResult {
  match_state: EngineMatchState;
  completed_round_number: number;
  round_transitioned_to_two: boolean;
  events: ReplayEvent[];
}

export function wasmPlayLocalTurn(
  matchState: EngineMatchState,
  ruleset: Ruleset,
  seat0Plan: TurnPlan,
  seat1Plan: TurnPlan,
  spinSeedByte = Math.floor(Math.random() * 256),
): LocalTurnStepResult {
  return JSON.parse(
    play_local_turn(
      JSON.stringify(matchState),
      JSON.stringify(ruleset),
      JSON.stringify(seat0Plan),
      JSON.stringify(seat1Plan),
      spinSeedByte & 0xff,
    ),
  ) as LocalTurnStepResult;
}

export function wasmComputeCommitmentBytes(
  matchPubkeyBytes: Uint8Array,
  roundNumber: number,
  turnNumber: number,
  seat: number,
  plan: TurnPlan,
  saltBytes: Uint8Array,
): Uint8Array {
  return compute_commitment_bytes(
    matchPubkeyBytes,
    roundNumber,
    turnNumber,
    seat,
    JSON.stringify(plan),
    saltBytes,
  );
}
