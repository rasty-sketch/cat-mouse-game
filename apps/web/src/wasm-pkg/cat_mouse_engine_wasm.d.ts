/* tslint:disable */
/* eslint-disable */

export function build_ruleset(preset: string, width: number, height: number, seed: number): string;

export function choose_bot_plan_json(round_json: string, ruleset_json: string, role_str: string, entropy: number): string;

export function compute_commitment_bytes(match_pubkey: Uint8Array | number[], round_number: number, turn_number: number, seat: number, plan_json: string, salt: Uint8Array | number[]): Uint8Array;

export function compute_legal_targets(round_json: string, ruleset_json: string, role_str: string, queued_steps_json: string, espresso_active: boolean): string;

export function create_local_match(ruleset_json: string, seed: number): string;

export function play_local_turn(match_json: string, ruleset_json: string, seat0_plan_json: string, seat1_plan_json: string, spin_seed_byte: number): string;

export function validate_player_plan(round_json: string, ruleset_json: string, role_str: string, plan_json: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly build_ruleset: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly choose_bot_plan_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly compute_commitment_bytes: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly compute_legal_targets: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly create_local_match: (a: number, b: number, c: number) => [number, number, number, number];
    readonly play_local_turn: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly validate_player_plan: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
