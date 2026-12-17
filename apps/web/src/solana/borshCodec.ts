import { PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import type {
  AbilityAction,
  AbilityKind,
  CatchReason,
  CellState,
  Coord,
  Direction,
  EngineMatchState,
  GameModePreset,
  MatchOutcome,
  OutfitStyleId,
  ReplayEvent,
  Role,
  RoundState,
  RoundStatus,
  Ruleset,
  TurnPlan,
} from "../engine/types";

export const CAT_MOUSE_PROGRAM_ID = new PublicKey(
  import.meta.env.VITE_CAT_MOUSE_PROGRAM_ID || "BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v",
);
export const MPL_CORE_PROGRAM_ID = new PublicKey(
  "CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d",
);
export const COMPUTE_BUDGET_PROGRAM_ID = new PublicKey(
  "ComputeBudget111111111111111111111111111111",
);

const encoder = new TextEncoder();

const DIRS_LIST: Direction[] = [
  "up",
  "down",
  "left",
  "right",
  "up_left",
  "up_right",
  "down_left",
  "down_right",
  "stay",
];

const DIR_TO_U8: Record<Direction, number> = {
  up: 0,
  down: 1,
  left: 2,
  right: 3,
  up_left: 4,
  up_right: 5,
  down_left: 6,
  down_right: 7,
  stay: 8,
};

export async function anchorDiscriminator(ixName: string): Promise<Uint8Array> {
  const bytes = encoder.encode(`global:${ixName}`);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(hash).slice(0, 8);
}

export function deriveConfigPda(): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([encoder.encode("config")], CAT_MOUSE_PROGRAM_ID);
}

export function deriveOutfitClaimPda(player: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [encoder.encode("outfit_claim"), player.toBytes()],
    CAT_MOUSE_PROGRAM_ID,
  );
}

export function deriveMatchPda(creator: PublicKey, matchId: bigint): [PublicKey, number] {
  const idBytes = new Uint8Array(8);
  new DataView(idBytes.buffer).setBigUint64(0, matchId, true);
  return PublicKey.findProgramAddressSync(
    [encoder.encode("match"), creator.toBytes(), idBytes],
    CAT_MOUSE_PROGRAM_ID,
  );
}

export function deriveVaultPda(matchPubkey: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [encoder.encode("vault"), matchPubkey.toBytes()],
    CAT_MOUSE_PROGRAM_ID,
  );
}

class BorshWriter {
  private chunks: Uint8Array[] = [];

  u8(v: number): this {
    this.chunks.push(new Uint8Array([v & 0xff]));
    return this;
  }

  bool(v: boolean): this {
    return this.u8(v ? 1 : 0);
  }

  u32(v: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, true);
    this.chunks.push(b);
    return this;
  }

  u64(v: bigint): this {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, v, true);
    this.chunks.push(b);
    return this;
  }

  i64(v: bigint): this {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigInt64(0, v, true);
    this.chunks.push(b);
    return this;
  }

  bytes(raw: Uint8Array): this {
    this.chunks.push(raw);
    return this;
  }

  pubkey(pk: PublicKey): this {
    return this.bytes(pk.toBytes());
  }

  coord(c: Coord): this {
    return this.u8(c.row).u8(c.col);
  }

  ruleset(r: Ruleset): this {
    const presetIdx = r.preset === "classic" ? 0 : r.preset === "kitchen_chaos" ? 1 : 2;
    this.u8(presetIdx)
      .u8(r.board_width)
      .u8(r.board_height)
      .u8(r.max_turns)
      .bool(r.crossing_is_catch)
      .coord(r.cat_spawn)
      .coord(r.mouse_spawn)
      .bool(r.mouse_diagonal_movement)
      .bool(r.mouse_stay_stamina)
      .u8(r.spin_interval_turns)
      .bool(r.spin_before_final_turn)
      .u8(r.wall_ttl_turns)
      .u8(r.butter_ttl_turns)
      .u8(r.trap_ttl_turns)
      .u8(r.snipe_min_range)
      .u8(r.snipe_max_range)
      .u8(r.espresso_bonus_steps);
    return this;
  }

  turnPlan(plan: TurnPlan): this {
    this.u32(plan.steps.length);
    for (const s of plan.steps) {
      this.u8(DIR_TO_U8[s]);
    }
    if (!plan.ability) {
      this.u8(0);
    } else {
      this.u8(1);
      switch (plan.ability.kind) {
        case "place_wall":
          this.u8(0).coord(plan.ability.target);
          break;
        case "shoe_snipe":
          this.u8(1).coord(plan.ability.target);
          break;
        case "rolling_pin":
          this.u8(2).u8(DIR_TO_U8[plan.ability.direction]);
          break;
        case "butter_slick":
          this.u8(3).coord(plan.ability.target);
          break;
        case "place_trap":
          this.u8(4).coord(plan.ability.target);
          break;
        case "espresso_dash":
          this.u8(5);
          break;
      }
    }
    return this;
  }

  finish(): Uint8Array {
    const total = this.chunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }
}

class BorshReader {
  private view: DataView;
  private offset = 0;

  constructor(private buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  skip(n: number): void {
    this.offset += n;
  }

  u8(): number {
    return this.buf[this.offset++];
  }

  bool(): boolean {
    return this.u8() !== 0;
  }

  u16(): number {
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  u32(): number {
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  u64(): bigint {
    const v = this.view.getBigUint64(this.offset, true);
    this.offset += 8;
    return v;
  }

  i64(): bigint {
    const v = this.view.getBigInt64(this.offset, true);
    this.offset += 8;
    return v;
  }

  bytes(len: number): Uint8Array {
    const slice = this.buf.slice(this.offset, this.offset + len);
    this.offset += len;
    return slice;
  }

  pubkey(): PublicKey {
    return new PublicKey(this.bytes(32));
  }

  coord(): Coord {
    return { row: this.u8(), col: this.u8() };
  }

  turnPlan(): TurnPlan {
    const len = this.u32();
    const steps: Direction[] = [];
    for (let i = 0; i < len; i++) {
      steps.push(DIRS_LIST[this.u8()] ?? "stay");
    }
    let ability: AbilityAction | null = null;
    if (this.bool()) {
      const variant = this.u8();
      switch (variant) {
        case 0:
          ability = { kind: "place_wall", target: this.coord() };
          break;
        case 1:
          ability = { kind: "shoe_snipe", target: this.coord() };
          break;
        case 2:
          ability = { kind: "rolling_pin", direction: DIRS_LIST[this.u8()] ?? "right" };
          break;
        case 3:
          ability = { kind: "butter_slick", target: this.coord() };
          break;
        case 4:
          ability = { kind: "place_trap", target: this.coord() };
          break;
        default:
          ability = { kind: "espresso_dash" };
          break;
      }
    }
    return { steps, ability };
  }

  turnPlanOption(): TurnPlan | null {
    if (!this.bool()) return null;
    return this.turnPlan();
  }
}

export interface DecodedGlobalConfig {
  admin: PublicKey;
  treasury: PublicKey;
  outfitCollection: PublicKey;
  feeBps: number;
  paused: boolean;
}

export interface DecodedOutfitReceipt {
  player: PublicKey;
  asset: PublicKey;
  styleId: OutfitStyleId;
}

export interface DecodedMatchAccount {
  matchId: bigint;
  lifecycle: "waiting_for_opponent" | "active" | "settled" | "cancelled" | "closed_by_timeout";
  phase: "awaiting_locks" | "awaiting_reveals";
  players: [PublicKey, PublicKey];
  sessionKeys: [{ key: PublicKey; expiresAt: number }, { key: PublicKey; expiresAt: number }];
  equippedOutfits: [OutfitStyleId, OutfitStyleId];
  wagerLamports: bigint;
  feeBpsSnapshot: number;
  treasurySnapshot: PublicKey;
  turnTimeoutSecs: number;
  joinDeadline: number;
  turnDeadline: number;
  commits: [Uint8Array, Uint8Array];
  hasCommitted: [boolean, boolean];
  revealedPlans: [TurnPlan | null, TurnPlan | null];
  ruleset: Ruleset;
  engine: EngineMatchState;
  settled: boolean;
}

export function decodeGlobalConfig(data: Uint8Array): DecodedGlobalConfig {
  const r = new BorshReader(data);
  r.skip(8);
  const admin = r.pubkey();
  const treasury = r.pubkey();
  const outfitCollection = r.pubkey();
  const feeBps = r.u16();
  r.u32();
  r.u32();
  const paused = r.bool();
  return { admin, treasury, outfitCollection, feeBps, paused };
}

export function decodeOutfitReceipt(data: Uint8Array): DecodedOutfitReceipt {
  const r = new BorshReader(data);
  r.skip(8);
  const player = r.pubkey();
  const asset = r.pubkey();
  const styleId = (r.u8() as OutfitStyleId) || 1;
  return { player, asset, styleId };
}

export function decodeMatchAccount(data: Uint8Array): DecodedMatchAccount {
  const r = new BorshReader(data);
  r.skip(8);
  const matchId = r.u64();
  const lifecycles = [
    "waiting_for_opponent",
    "active",
    "settled",
    "cancelled",
    "closed_by_timeout",
  ] as const;
  const lifecycle = lifecycles[r.u8()] ?? "settled";
  const phase = r.u8() === 0 ? "awaiting_locks" : "awaiting_reveals";
  const players: [PublicKey, PublicKey] = [r.pubkey(), r.pubkey()];
  const sessionKeys: [
    { key: PublicKey; expiresAt: number },
    { key: PublicKey; expiresAt: number },
  ] = [
    { key: r.pubkey(), expiresAt: Number(r.i64()) },
    { key: r.pubkey(), expiresAt: Number(r.i64()) },
  ];
  const equippedOutfits: [OutfitStyleId, OutfitStyleId] = [
    (r.u8() as OutfitStyleId) || 0,
    (r.u8() as OutfitStyleId) || 0,
  ];
  const wagerLamports = r.u64();
  const feeBpsSnapshot = r.u16();
  const treasurySnapshot = r.pubkey();
  const turnTimeoutSecs = r.u32();
  const joinDeadline = Number(r.i64());
  const turnDeadline = Number(r.i64());
  const commits: [Uint8Array, Uint8Array] = [r.bytes(32), r.bytes(32)];
  const hasCommitted: [boolean, boolean] = [r.bool(), r.bool()];
  const revealedPlans: [TurnPlan | null, TurnPlan | null] = [
    r.turnPlanOption(),
    r.turnPlanOption(),
  ];
  r.skip(64); // revealed_salts: [[u8; 32]; 2]

  const presets: GameModePreset[] = ["classic", "kitchen_chaos", "custom"];
  const ruleset: Ruleset = {
    preset: presets[r.u8()] ?? "kitchen_chaos",
    board_width: r.u8(),
    board_height: r.u8(),
    max_turns: r.u8(),
    crossing_is_catch: r.bool(),
    cat_spawn: r.coord(),
    mouse_spawn: r.coord(),
    mouse_diagonal_movement: r.bool(),
    mouse_stay_stamina: r.bool(),
    spin_interval_turns: r.u8(),
    spin_before_final_turn: r.bool(),
    wall_ttl_turns: r.u8(),
    butter_ttl_turns: r.u8(),
    trap_ttl_turns: r.u8(),
    snipe_min_range: r.u8(),
    snipe_max_range: r.u8(),
    espresso_bonus_steps: r.u8(),
  };

  const roundNumber = r.u8();
  const catScores: [number, number] = [r.u8(), r.u8()];
  const turnNumber = r.u8();
  const catSpeed = r.u8();
  const catPos = r.coord();
  const mousePos = r.coord();
  const mouseBonusMoves = r.u8();
  const catAbilities = {
    charges: [r.u8(), r.u8(), r.u8(), r.u8(), r.u8(), r.u8()] as [
      number,
      number,
      number,
      number,
      number,
      number,
    ],
  };
  const bWidth = r.u8();
  const bHeight = r.u8();
  const cellsLen = r.u32();
  const cells: CellState[] = [];
  for (let i = 0; i < cellsLen; i++) {
    const tag = r.u8();
    if (tag === 0) {
      cells.push({ kind: "empty" });
    } else if (tag === 1) {
      cells.push({ kind: "blocked", remaining_turns: r.u8() });
    } else if (tag === 2) {
      cells.push({ kind: "butter", remaining_turns: r.u8() });
    } else {
      cells.push({ kind: "mouse_trap", remaining_turns: r.u8() });
    }
  }
  const rsTag = r.u8();
  let status: RoundStatus;
  if (rsTag === 0) {
    status = { state: "active" };
  } else if (rsTag === 1) {
    const turn = r.u8();
    const reasons = [
      "direct_collision",
      "crossed_paths",
      "shoe_snipe",
      "rolling_pin",
      "mouse_trap",
    ] as const;
    status = { state: "cat_caught_mouse", turn, reason: reasons[r.u8()] ?? "direct_collision" };
  } else {
    status = { state: "mouse_escaped", score: r.u8() };
  }

  const outTag = r.u8();
  const outcome: MatchOutcome =
    outTag === 0
      ? { result: "in_progress" }
      : outTag === 1
        ? { result: "winner", winning_seat: r.u8() }
        : { result: "draw" };

  const round: RoundState = {
    turn_number: turnNumber,
    cat_speed: catSpeed,
    cat_pos: catPos,
    mouse_pos: mousePos,
    mouse_bonus_moves: mouseBonusMoves,
    cat_abilities: catAbilities,
    board: { width: bWidth, height: bHeight, cells },
    status,
  };

  const settled = r.bool();

  return {
    matchId,
    lifecycle,
    phase,
    players,
    sessionKeys,
    equippedOutfits,
    wagerLamports,
    feeBpsSnapshot,
    treasurySnapshot,
    turnTimeoutSecs,
    joinDeadline,
    turnDeadline,
    commits,
    hasCommitted,
    revealedPlans,
    ruleset,
    engine: {
      round_number: roundNumber,
      cat_scores_by_seat: catScores,
      round,
      outcome,
    },
    settled,
  };
}

export async function buildClaimStarterOutfitIx(params: {
  player: PublicKey;
  outfitAsset: PublicKey;
  outfitCollection: PublicKey;
  styleId: OutfitStyleId;
}): Promise<TransactionInstruction> {
  const [config] = deriveConfigPda();
  const [claimReceipt] = deriveOutfitClaimPda(params.player);
  const disc = await anchorDiscriminator("claim_starter_outfit");
  const data = new BorshWriter().bytes(disc).u8(params.styleId).finish();

  return new TransactionInstruction({
    programId: CAT_MOUSE_PROGRAM_ID,
    keys: [
      { pubkey: params.player, isSigner: true, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: claimReceipt, isSigner: false, isWritable: true },
      { pubkey: params.outfitAsset, isSigner: true, isWritable: true },
      { pubkey: params.outfitCollection, isSigner: false, isWritable: true },
      { pubkey: MPL_CORE_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

export async function buildCreateMatchIx(params: {
  creator: PublicKey;
  matchId: bigint;
  wagerLamports: bigint;
  ruleset: Ruleset;
  sessionKey: PublicKey;
  sessionExpiresAt: bigint;
  equippedOutfit: OutfitStyleId;
  outfitAsset?: PublicKey | null;
}): Promise<{ ix: TransactionInstruction; matchPda: PublicKey }> {
  const [config] = deriveConfigPda();
  const [matchPda] = deriveMatchPda(params.creator, params.matchId);
  const [vault] = deriveVaultPda(matchPda);
  const disc = await anchorDiscriminator("create_match");

  const data = new BorshWriter()
    .bytes(disc)
    .u64(params.matchId)
    .u64(params.wagerLamports)
    .ruleset(params.ruleset)
    .pubkey(params.sessionKey)
    .i64(params.sessionExpiresAt)
    .u8(params.equippedOutfit)
    .finish();

  const ix = new TransactionInstruction({
    programId: CAT_MOUSE_PROGRAM_ID,
    keys: [
      { pubkey: params.creator, isSigner: true, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: matchPda, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      {
        pubkey: params.outfitAsset ?? CAT_MOUSE_PROGRAM_ID,
        isSigner: false,
        isWritable: false,
      },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });

  return { ix, matchPda };
}

export async function buildJoinMatchIx(params: {
  opponent: PublicKey;
  matchPda: PublicKey;
  sessionKey: PublicKey;
  sessionExpiresAt: bigint;
  equippedOutfit: OutfitStyleId;
  outfitAsset?: PublicKey | null;
}): Promise<TransactionInstruction> {
  const [config] = deriveConfigPda();
  const [vault] = deriveVaultPda(params.matchPda);
  const disc = await anchorDiscriminator("join_match");

  const data = new BorshWriter()
    .bytes(disc)
    .pubkey(params.sessionKey)
    .i64(params.sessionExpiresAt)
    .u8(params.equippedOutfit)
    .finish();

  return new TransactionInstruction({
    programId: CAT_MOUSE_PROGRAM_ID,
    keys: [
      { pubkey: params.opponent, isSigner: true, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: params.matchPda, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      {
        pubkey: params.outfitAsset ?? CAT_MOUSE_PROGRAM_ID,
        isSigner: false,
        isWritable: false,
      },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

export async function buildLockTurnIx(params: {
  signer: PublicKey;
  matchPda: PublicKey;
  seat: number;
  commitment: Uint8Array;
}): Promise<TransactionInstruction> {
  const disc = await anchorDiscriminator("lock_turn");
  const data = new BorshWriter().bytes(disc).u8(params.seat).bytes(params.commitment).finish();

  return new TransactionInstruction({
    programId: CAT_MOUSE_PROGRAM_ID,
    keys: [
      { pubkey: params.signer, isSigner: true, isWritable: false },
      { pubkey: params.matchPda, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(data),
  });
}

export async function buildBatchLockTurnsIx(params: {
  feePayer: PublicKey;
  seatZeroSigner: PublicKey;
  seatOneSigner: PublicKey;
  matchPda: PublicKey;
  commitmentZero: Uint8Array;
  commitmentOne: Uint8Array;
}): Promise<TransactionInstruction> {
  const disc = await anchorDiscriminator("batch_lock_turns");
  const data = new BorshWriter()
    .bytes(disc)
    .bytes(params.commitmentZero)
    .bytes(params.commitmentOne)
    .finish();

  return new TransactionInstruction({
    programId: CAT_MOUSE_PROGRAM_ID,
    keys: [
      { pubkey: params.feePayer, isSigner: true, isWritable: true },
      { pubkey: params.seatZeroSigner, isSigner: true, isWritable: false },
      { pubkey: params.seatOneSigner, isSigner: true, isWritable: false },
      { pubkey: params.matchPda, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(data),
  });
}

export async function buildRevealTurnIx(params: {
  signer: PublicKey;
  matchPda: PublicKey;
  creatorWallet: PublicKey;
  opponentWallet: PublicKey;
  treasury: PublicKey;
  seat: number;
  plan: TurnPlan;
  salt: Uint8Array;
}): Promise<TransactionInstruction> {
  const [vault] = deriveVaultPda(params.matchPda);
  const disc = await anchorDiscriminator("reveal_turn");
  const data = new BorshWriter()
    .bytes(disc)
    .u8(params.seat)
    .turnPlan(params.plan)
    .bytes(params.salt)
    .finish();

  return new TransactionInstruction({
    programId: CAT_MOUSE_PROGRAM_ID,
    keys: [
      { pubkey: params.signer, isSigner: true, isWritable: false },
      { pubkey: params.matchPda, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: params.creatorWallet, isSigner: false, isWritable: true },
      { pubkey: params.opponentWallet, isSigner: false, isWritable: true },
      { pubkey: params.treasury, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

export async function buildBatchRevealTurnsIx(params: {
  feePayer: PublicKey;
  seatZeroSigner: PublicKey;
  seatOneSigner: PublicKey;
  matchPda: PublicKey;
  creatorWallet: PublicKey;
  opponentWallet: PublicKey;
  treasury: PublicKey;
  planZero: TurnPlan;
  saltZero: Uint8Array;
  planOne: TurnPlan;
  saltOne: Uint8Array;
}): Promise<TransactionInstruction> {
  const [vault] = deriveVaultPda(params.matchPda);
  const disc = await anchorDiscriminator("batch_reveal_turns");
  const data = new BorshWriter()
    .bytes(disc)
    .turnPlan(params.planZero)
    .bytes(params.saltZero)
    .turnPlan(params.planOne)
    .bytes(params.saltOne)
    .finish();

  return new TransactionInstruction({
    programId: CAT_MOUSE_PROGRAM_ID,
    keys: [
      { pubkey: params.feePayer, isSigner: true, isWritable: true },
      { pubkey: params.seatZeroSigner, isSigner: true, isWritable: false },
      { pubkey: params.seatOneSigner, isSigner: true, isWritable: false },
      { pubkey: params.matchPda, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: params.creatorWallet, isSigner: false, isWritable: true },
      { pubkey: params.opponentWallet, isSigner: false, isWritable: true },
      { pubkey: params.treasury, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

export async function buildCancelMatchIx(params: {
  creator: PublicKey;
  matchPda: PublicKey;
}): Promise<TransactionInstruction> {
  const [vault] = deriveVaultPda(params.matchPda);
  const disc = await anchorDiscriminator("cancel_match");
  return new TransactionInstruction({
    programId: CAT_MOUSE_PROGRAM_ID,
    keys: [
      { pubkey: params.creator, isSigner: true, isWritable: true },
      { pubkey: params.matchPda, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(disc),
  });
}

export async function buildClaimTimeoutIx(params: {
  caller: PublicKey;
  matchPda: PublicKey;
  creatorWallet: PublicKey;
  opponentWallet: PublicKey;
}): Promise<TransactionInstruction> {
  const [vault] = deriveVaultPda(params.matchPda);
  const disc = await anchorDiscriminator("claim_timeout");
  return new TransactionInstruction({
    programId: CAT_MOUSE_PROGRAM_ID,
    keys: [
      { pubkey: params.caller, isSigner: true, isWritable: false },
      { pubkey: params.matchPda, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: params.creatorWallet, isSigner: false, isWritable: true },
      { pubkey: params.opponentWallet, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(disc),
  });
}

export interface DecodedTurnResolvedEvent {
  matchPubkey: PublicKey;
  completedRoundNumber: number;
  resolvedTurn: number;
  roundTransitionedToTwo: boolean;
  replayEvents: ReplayEvent[];
}

const CATCH_REASONS: CatchReason[] = [
  "direct_collision",
  "crossed_paths",
  "shoe_snipe",
  "rolling_pin",
  "mouse_trap",
];

const ABILITY_KINDS: AbilityKind[] = [
  "cheese_crate",
  "shoe_snipe",
  "rolling_pin",
  "butter_slick",
  "mouse_trap",
  "espresso_dash",
];

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function readReplayEvent(r: BorshReader): ReplayEvent {
  const tag = r.u8();
  switch (tag) {
    case 0:
      return { event: "espresso_activated", boosted_speed: r.u8() };
    case 1:
      return { event: "wall_placed", target: r.coord(), ttl_turns: r.u8() };
    case 2:
      return { event: "butter_slick_placed", target: r.coord(), ttl_turns: r.u8() };
    case 3:
      return { event: "mouse_trap_placed", target: r.coord(), ttl_turns: r.u8() };
    case 4: {
      const role: Role = r.u8() === 0 ? "cat" : "mouse";
      return { event: "bonked_wall", role, from: r.coord(), blocked_tile: r.coord() };
    }
    case 5:
      return { event: "step_moved", step_index: r.u8(), cat: r.coord(), mouse: r.coord() };
    case 6:
      return { event: "slipped_on_butter", from: r.coord(), to: r.coord() };
    case 7:
      return { event: "trap_snapped", at: r.coord() };
    case 8: {
      r.u8(); // ProjectileKind::BlueSlipper
      return {
        event: "projectile_thrown",
        projectile: "blue_slipper",
        from: r.coord(),
        target: r.coord(),
        hit: r.bool(),
      };
    }
    case 9: {
      const direction = DIRS_LIST[r.u8()] ?? "right";
      const from = r.coord();
      const to = r.coord();
      const smashed_crate = r.bool() ? r.coord() : null;
      const hit = r.bool();
      return { event: "rolling_pin_bowled", direction, from, to, smashed_crate, hit };
    }
    case 10:
      return {
        event: "caught",
        at: r.coord(),
        reason: CATCH_REASONS[r.u8()] ?? "direct_collision",
      };
    case 11:
      return { event: "tile_hazard_expired", target: r.coord() };
    case 12: {
      const role: Role = r.u8() === 0 ? "cat" : "mouse";
      return { event: "stamina_banked", role, bonus_moves: r.u8() };
    }
    case 13:
      return {
        event: "kitchen_spin_awarded",
        power: ABILITY_KINDS[r.u8()] ?? "cheese_crate",
        new_charges: r.u8(),
      };
    default:
      return { event: "mouse_escaped", surviving_turn: r.u8() };
  }
}

/**
 * Decodes Anchor's emitted `TurnResolvedEvent` from confirmed Solana transaction logs so
 * on-chain turns animate the exact same step-by-step replay as offline matches.
 */
export async function decodeTurnResolvedEventFromLogs(
  logs: string[] | null | undefined,
): Promise<DecodedTurnResolvedEvent | null> {
  if (!logs || logs.length === 0) return null;
  const discHash = await crypto.subtle.digest("SHA-256", encoder.encode("event:TurnResolvedEvent"));
  const expectedDisc = new Uint8Array(discHash).slice(0, 8);

  for (const line of logs) {
    const prefix = "Program data: ";
    const idx = line.indexOf(prefix);
    if (idx < 0) continue;
    try {
      const raw = decodeBase64(line.slice(idx + prefix.length).trim());
      if (raw.length < 40 || !bytesEqual(raw.slice(0, 8), expectedDisc)) continue;

      const r = new BorshReader(raw);
      r.skip(8);
      const matchPubkey = r.pubkey();
      const completedRoundNumber = r.u8();
      const resolvedTurn = r.u8();
      // Skip RoundStatus
      const rsTag = r.u8();
      if (rsTag === 1) {
        r.u8();
        r.u8();
      } else if (rsTag === 2) {
        r.u8();
      }
      const roundTransitionedToTwo = r.bool();
      // Skip MatchOutcome
      const outTag = r.u8();
      if (outTag === 1) r.u8();
      // Skip cat_scores_by_seat: [u8; 2]
      r.skip(2);

      const evLen = r.u32();
      const replayEvents: ReplayEvent[] = [];
      for (let i = 0; i < evLen; i++) {
        replayEvents.push(readReplayEvent(r));
      }
      return {
        matchPubkey,
        completedRoundNumber,
        resolvedTurn,
        roundTransitionedToTwo,
        replayEvents,
      };
    } catch {
      // Ignore unrelated program data entries
    }
  }
  return null;
}

/**
 * Verifies a partially-signed batch transaction received from Seat 0 BEFORE Seat 1 co-signs
 * with its Session Key — preventing a malicious Seat 0 from forging Seat 1's move or commitment!
 */
export async function verifyRelayedBatchTxForSeatOne(params: {
  tx: Transaction;
  phase: "lock" | "reveal";
  expectedMatchPda: PublicKey;
  expectedSeatOneSigner: PublicKey;
  expectedCommitmentOne?: Uint8Array;
  expectedPlanOne?: TurnPlan;
  expectedSaltOne?: Uint8Array;
}): Promise<void> {
  let batchIx: TransactionInstruction | null = null;

  for (const ix of params.tx.instructions) {
    if (ix.programId.equals(COMPUTE_BUDGET_PROGRAM_ID)) continue;
    if (!ix.programId.equals(CAT_MOUSE_PROGRAM_ID)) {
      throw new Error(`Refused to sign relayed tx containing foreign program ${ix.programId.toBase58()}`);
    }
    if (batchIx !== null) {
      throw new Error("Refused to sign relayed tx containing multiple game instructions");
    }
    batchIx = ix;
  }

  if (!batchIx) {
    throw new Error("Relayed tx missing cat_mouse batch instruction");
  }

  if (batchIx.keys.length < 4) {
    throw new Error("Relayed batch instruction has too few accounts");
  }
  if (!batchIx.keys[2].pubkey.equals(params.expectedSeatOneSigner)) {
    throw new Error("Relayed batch tx seat_one_signer does not match local session key");
  }
  if (!batchIx.keys[3].pubkey.equals(params.expectedMatchPda)) {
    throw new Error("Relayed batch tx match_account does not match active match");
  }

  const data = new Uint8Array(batchIx.data);
  if (params.phase === "lock") {
    const disc = await anchorDiscriminator("batch_lock_turns");
    if (data.length !== 72 || !bytesEqual(data.slice(0, 8), disc)) {
      throw new Error("Relayed lock tx does not match batch_lock_turns layout");
    }
    if (!params.expectedCommitmentOne) {
      throw new Error("Missing local commitment to verify relayed lock tx");
    }
    const commitmentOneInTx = data.slice(40, 72);
    if (!bytesEqual(commitmentOneInTx, params.expectedCommitmentOne)) {
      throw new Error("SECURITY BLOCK: Seat 0 altered Seat 1's commitment in batch_lock_turns!");
    }
  } else {
    const disc = await anchorDiscriminator("batch_reveal_turns");
    if (data.length < 8 || !bytesEqual(data.slice(0, 8), disc)) {
      throw new Error("Relayed reveal tx does not match batch_reveal_turns discriminator");
    }
    if (!params.expectedPlanOne || !params.expectedSaltOne) {
      throw new Error("Missing local reveal secret to verify relayed reveal tx");
    }
    const r = new BorshReader(data);
    r.skip(8);
    r.turnPlan(); // plan_zero
    r.skip(32); // salt_zero
    const planOneInTx = r.turnPlan();
    const saltOneInTx = r.bytes(32);
    const expectedPlanBytes = new BorshWriter().turnPlan(params.expectedPlanOne).finish();
    const actualPlanBytes = new BorshWriter().turnPlan(planOneInTx).finish();
    if (!bytesEqual(actualPlanBytes, expectedPlanBytes) || !bytesEqual(saltOneInTx, params.expectedSaltOne)) {
      throw new Error("SECURITY BLOCK: Seat 0 altered Seat 1's revealed plan or salt!");
    }
  }
}

/**
 * Accepts EITHER a raw Solana Match PDA or a full shared invite URL (`?match=<pda>&room=<id>`).
 */
export function parseMatchInviteInput(raw: string): { matchPda: string; roomId: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Enter a Match PDA or paste a friend invite link.");
  }
  try {
    if (trimmed.includes("://") || trimmed.includes("match=")) {
      const parsedUrl = trimmed.includes("://")
        ? new URL(trimmed)
        : new URL(trimmed.startsWith("?") ? `https://example.invalid/${trimmed}` : `https://example.invalid/?${trimmed}`);
      const matchParam = parsedUrl.searchParams.get("match")?.trim();
      const roomParam = parsedUrl.searchParams.get("room")?.trim() || null;
      if (matchParam) {
        // Validate as base58 PublicKey
        const pk = new PublicKey(matchParam);
        return { matchPda: pk.toBase58(), roomId: roomParam };
      }
    }
  } catch {
    // Fall through to raw pubkey validation below
  }
  const pk = new PublicKey(trimmed);
  return { matchPda: pk.toBase58(), roomId: null };
}
