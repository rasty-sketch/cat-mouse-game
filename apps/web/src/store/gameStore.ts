import { create } from "zustand";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
} from "@solana/web3.js";
import type { WalletContextState } from "@solana/wallet-adapter-react";
import type {
  AbilityAction,
  Coord,
  Direction,
  EngineMatchState,
  LegalTargets,
  OutfitStyleId,
  ReplayEvent,
  Role,
  Ruleset,
  TurnPlan,
} from "../engine/types";
import type { AbilityToolMode } from "../engine/abilityCatalog";
import { computeReachablePaths, stepDelta } from "../engine/pathfinder";
import {
  ensureEngineWasm,
  wasmBuildRuleset,
  wasmChooseBotPlan,
  wasmComputeCommitmentBytes,
  wasmComputeLegalTargets,
  wasmCreateMatch,
  wasmPlayLocalTurn,
  wasmValidatePlan,
} from "../engine/wasmBridge";
import { kitchenAudio } from "../audio/kitchenAudio";
import {
  buildBatchLockTurnsIx,
  buildBatchRevealTurnsIx,
  buildCancelMatchIx,
  buildClaimStarterOutfitIx,
  buildClaimTimeoutIx,
  buildCreateMatchIx,
  buildJoinMatchIx,
  buildLockTurnIx,
  buildRevealTurnIx,
  decodeGlobalConfig,
  decodeMatchAccount,
  decodeOutfitReceipt,
  decodeTurnResolvedEventFromLogs,
  deriveConfigPda,
  deriveMatchPda,
  deriveOutfitClaimPda,
  type DecodedMatchAccount,
} from "../solana/borshCodec";
import {
  bytesToHex,
  generateRandomSalt,
  getOrCreateMatchSessionKey,
  hexToBytes,
  loadCommitSecret,
  saveCommitSecret,
} from "../solana/sessionVault";
import { coordinatorSocket } from "../solana/coordinatorClient";

export type PlaySessionMode = "practice_ai" | "pass_and_play" | "onchain";

export interface ReplayTrigger {
  id: number;
  events: ReplayEvent[];
  afterMatchState: EngineMatchState;
}

interface GameStoreState {
  wasmReady: boolean;
  sessionMode: PlaySessionMode;
  presetChoice: "kitchen_chaos" | "classic";
  boardSizeChoice: number;

  ruleset: Ruleset | null;
  matchState: EngineMatchState | null;

  // Seat & Role tracking
  localSeat: 0 | 1;
  hotseatActiveSeat: 0 | 1;
  hotseatSeat0LockedPlan: TurnPlan | null;

  // Cosmetics
  equippedOutfit: OutfitStyleId;
  opponentOutfit: OutfitStyleId;
  claimedOutfitStyle: OutfitStyleId | null;
  claimedOutfitAsset: string | null;

  // Turn Planner
  toolMode: AbilityToolMode;
  queuedSteps: Direction[];
  queuedAbility: AbilityAction | null;
  legalTargets: LegalTargets | null;
  plannerMessage: string | null;

  // Replay animation handoff to PixiJS stage
  isAnimatingReplay: boolean;
  pendingReplay: ReplayTrigger | null;

  // On-chain match state
  onchainMatchPda: string | null;
  onchainRoomId: string | null;
  onchainDecoded: DecodedMatchAccount | null;
  localLockSubmittedKey: string | null;
  localRevealSubmittedKey: string | null;
  lastConfirmedTxSig: string | null;
  peerIntentStatus: string | null;
  chainStatusBanner: string | null;
  isBusyTx: boolean;
  inMatchmakingQueue: boolean;

  // Actions
  bootEngine: () => Promise<void>;
  startPracticeMatch: (
    mode: "practice_ai" | "pass_and_play",
    preset: "kitchen_chaos" | "classic",
    boardSize: number,
  ) => void;
  setEquippedOutfit: (style: OutfitStyleId) => void;
  setToolMode: (tool: AbilityToolMode) => void;
  toggleEspressoDash: () => void;
  handleTileTap: (coord: Coord) => void;
  queueDirection: (dir: Direction) => void;
  queueStay: () => void;
  undoLastStep: () => void;
  clearTurnPlan: () => void;
  finishReplayPlayback: () => void;
  lockTurnAction: (
    connection?: Connection,
    wallet?: WalletContextState,
  ) => Promise<void>;

  // On-chain entry, wardrobe & recovery actions
  refreshClaimedOutfit: (connection: Connection, walletPk: PublicKey) => Promise<void>;
  claimStarterOutfitOnChain: (
    connection: Connection,
    wallet: WalletContextState,
    styleId: 1 | 2 | 3,
  ) => Promise<void>;
  createOnChainChallenge: (
    connection: Connection,
    wallet: WalletContextState,
    wagerSol: number,
    preset: "kitchen_chaos" | "classic",
    boardSize: number,
    customMatchId?: bigint,
    roomId?: string,
  ) => Promise<string | null>;
  joinOnChainChallenge: (
    connection: Connection,
    wallet: WalletContextState,
    matchPdaStr: string,
    roomId?: string,
  ) => Promise<void>;
  joinRandomQueueOnChain: (
    connection: Connection,
    wallet: WalletContextState,
    wagerSol: number,
    preset: "kitchen_chaos" | "classic",
    boardSize: number,
  ) => Promise<void>;
  leaveRandomQueue: (walletPk?: PublicKey | null) => void;
  syncOnChainMatchAccount: (
    connection: Connection,
    matchPdaStr: string,
    viewerWallet?: PublicKey | null,
    hintTxSig?: string,
  ) => Promise<void>;
  revealTurnFallbackOnChain: (
    connection: Connection,
    wallet: WalletContextState,
  ) => Promise<void>;
  cancelUnmatchedOnChain: (
    connection: Connection,
    wallet: WalletContextState,
  ) => Promise<void>;
  claimTimeoutOnChain: (
    connection: Connection,
    wallet: WalletContextState,
  ) => Promise<void>;
}

let replaySeq = 1;

function computeRoleForSeat(matchState: EngineMatchState, seat: 0 | 1): Role {
  if (matchState.round_number === 1) {
    return seat === 0 ? "cat" : "mouse";
  }
  return seat === 0 ? "mouse" : "cat";
}

function recomputeTargets(
  matchState: EngineMatchState | null,
  ruleset: Ruleset | null,
  role: Role,
  steps: Direction[],
  queuedAbility: AbilityAction | null = null,
): LegalTargets | null {
  if (!matchState || !ruleset || matchState.outcome.result !== "in_progress") {
    return null;
  }
  const espressoActive = role === "cat" && queuedAbility?.kind === "espresso_dash";
  try {
    return wasmComputeLegalTargets(matchState.round, ruleset, role, steps, espressoActive);
  } catch {
    return null;
  }
}

export const useGameStore = create<GameStoreState>((set, get) => ({
  wasmReady: false,
  sessionMode: "practice_ai",
  presetChoice: "kitchen_chaos",
  boardSizeChoice: 7,

  ruleset: null,
  matchState: null,

  localSeat: 0,
  hotseatActiveSeat: 0,
  hotseatSeat0LockedPlan: null,

  equippedOutfit: 1, // Default preview with Chef Toque in Practice Mode!
  opponentOutfit: 2,
  claimedOutfitStyle: null,
  claimedOutfitAsset: null,

  toolMode: "move",
  queuedSteps: [],
  queuedAbility: null,
  legalTargets: null,
  plannerMessage: null,

  isAnimatingReplay: false,
  pendingReplay: null,

  onchainMatchPda: null,
  onchainRoomId: null,
  onchainDecoded: null,
  localLockSubmittedKey: null,
  localRevealSubmittedKey: null,
  lastConfirmedTxSig: null,
  peerIntentStatus: null,
  chainStatusBanner: null,
  isBusyTx: false,
  inMatchmakingQueue: false,

  bootEngine: async () => {
    await ensureEngineWasm();
    set({ wasmReady: true });

    // Check URL query params for a shared Solana invite link (`?match=<pda>&room=<id>`)
    const params = new URLSearchParams(window.location.search);
    const invitedMatch = params.get("match");
    const invitedRoom = params.get("room");
    if (invitedMatch) {
      set({
        sessionMode: "onchain",
        onchainMatchPda: invitedMatch,
        onchainRoomId: invitedRoom || invitedMatch,
        chainStatusBanner: "Friend challenge loaded! Connect your wallet & click Join Challenge.",
      });
      return;
    }

    get().startPracticeMatch("practice_ai", "kitchen_chaos", 7);

    if (params.get("preview") === "action") {
      const st = get();
      if (st.matchState && st.ruleset) {
        const demoMatch = structuredClone(st.matchState);
        demoMatch.round.turn_number = 7;
        demoMatch.round.cat_speed = 3;
        demoMatch.round.cat_pos = { row: 2, col: 1 };
        demoMatch.round.mouse_pos = { row: 4, col: 5 };
        demoMatch.round.mouse_bonus_moves = 2;
        demoMatch.round.cat_abilities = { charges: [0, 1, 1, 0, 0, 0] };
        demoMatch.round.board.cells[3 * 7 + 3] = { kind: "blocked", remaining_turns: 2 };
        demoMatch.round.board.cells[1 * 7 + 4] = { kind: "butter", remaining_turns: 3 };
        demoMatch.round.board.cells[4 * 7 + 2] = { kind: "mouse_trap", remaining_turns: 3 };
        const steps: Direction[] = ["down", "right"];
        const demoAbility: AbilityAction = { kind: "shoe_snipe", target: { row: 3, col: 6 } };
        set({
          matchState: demoMatch,
          queuedSteps: steps,
          queuedAbility: demoAbility,
          legalTargets: recomputeTargets(demoMatch, st.ruleset, "cat", steps, demoAbility),
          plannerMessage: null,
        });
      }
    }
  },

  startPracticeMatch: (mode, preset, boardSize) => {
    if (!get().wasmReady) return;
    const ruleset = wasmBuildRuleset(preset, boardSize, boardSize);
    const matchState = wasmCreateMatch(ruleset);
    const role = computeRoleForSeat(matchState, 0);
    const legalTargets = recomputeTargets(matchState, ruleset, role, []);

    set({
      sessionMode: mode,
      presetChoice: preset,
      boardSizeChoice: boardSize,
      ruleset,
      matchState,
      localSeat: 0,
      hotseatActiveSeat: 0,
      hotseatSeat0LockedPlan: null,
      toolMode: "move",
      queuedSteps: [],
      queuedAbility: null,
      legalTargets,
      plannerMessage: null,
      onchainMatchPda: null,
      onchainRoomId: null,
      onchainDecoded: null,
      localLockSubmittedKey: null,
      localRevealSubmittedKey: null,
      lastConfirmedTxSig: null,
      chainStatusBanner: null,
      peerIntentStatus: null,
    });
  },

  setEquippedOutfit: (style) => set({ equippedOutfit: style }),

  setToolMode: (tool) => {
    set({ toolMode: tool, plannerMessage: null });
  },

  toggleEspressoDash: () => {
    const state = get();
    if (!state.matchState || !state.ruleset || state.isAnimatingReplay) return;
    const activeSeat =
      state.sessionMode === "pass_and_play" ? state.hotseatActiveSeat : state.localSeat;
    const role = computeRoleForSeat(state.matchState, activeSeat);
    if (role !== "cat") return;

    const turningOff = state.queuedAbility?.kind === "espresso_dash";
    const nextAbility: AbilityAction | null = turningOff ? null : { kind: "espresso_dash" };
    const maxNormal = state.matchState.round.cat_speed;
    const nextSteps =
      turningOff && !state.queuedSteps.includes("stay") && state.queuedSteps.length > maxNormal
        ? state.queuedSteps.slice(0, maxNormal)
        : state.queuedSteps;
    const nextTargets = recomputeTargets(
      state.matchState,
      state.ruleset,
      role,
      nextSteps,
      nextAbility,
    );
    kitchenAudio.playStepTap("cat");
    set({
      toolMode: "move",
      queuedAbility: nextAbility,
      queuedSteps: nextSteps,
      legalTargets: nextTargets,
      plannerMessage: turningOff
        ? "Espresso Zoomies deactivated."
        : `Espresso Zoomies active! +${state.ruleset.espresso_bonus_steps} bonus Cat steps this turn!`,
    });
  },

  handleTileTap: (coord) => {
    const state = get();
    const { matchState, ruleset, toolMode, queuedSteps, legalTargets } = state;
    if (!matchState || !ruleset || !legalTargets || state.isAnimatingReplay) return;

    const activeSeat =
      state.sessionMode === "pass_and_play" ? state.hotseatActiveSeat : state.localSeat;
    const role = computeRoleForSeat(matchState, activeSeat);

    if (
      (toolMode === "cheese_crate" ||
        toolMode === "butter_slick" ||
        toolMode === "mouse_trap") &&
      role === "cat"
    ) {
      const ok = legalTargets.placeable_tiles.some(
        (t) => t.row === coord.row && t.col === coord.col,
      );
      if (!ok) {
        set({
          plannerMessage: "Choose an empty, unoccupied tile for that Kitchen item!",
        });
        return;
      }
      kitchenAudio.playStepTap("cat");
      const ability: AbilityAction =
        toolMode === "cheese_crate"
          ? { kind: "place_wall", target: coord }
          : toolMode === "butter_slick"
            ? { kind: "butter_slick", target: coord }
            : { kind: "place_trap", target: coord };
      const label =
        toolMode === "cheese_crate"
          ? "Cheese Crate"
          : toolMode === "butter_slick"
            ? "Butter Slick"
            : "Snap Mousetrap";

      // If Cat replaced an active Espresso Dash, trim excess steps to normal speed
      const trimmedSteps =
        !queuedSteps.includes("stay") && queuedSteps.length > matchState.round.cat_speed
          ? queuedSteps.slice(0, matchState.round.cat_speed)
          : queuedSteps;

      set({
        queuedSteps: trimmedSteps,
        queuedAbility: ability,
        legalTargets: recomputeTargets(matchState, ruleset, role, trimmedSteps, ability),
        toolMode: "move",
        plannerMessage: `${label} placed at (${coord.row + 1}, ${coord.col + 1})!`,
      });
      return;
    }

    if (toolMode === "shoe_snipe" && role === "cat") {
      const ok = legalTargets.snipe_tiles.some(
        (t) => t.row === coord.row && t.col === coord.col,
      );
      if (!ok) {
        set({
          plannerMessage: `Slipper Snipe requires Manhattan distance ${ruleset.snipe_min_range}–${ruleset.snipe_max_range} from where Cat finishes moving!`,
        });
        return;
      }
      kitchenAudio.playStepTap("cat");
      const trimmedSteps =
        !queuedSteps.includes("stay") && queuedSteps.length > matchState.round.cat_speed
          ? queuedSteps.slice(0, matchState.round.cat_speed)
          : queuedSteps;
      const ability: AbilityAction = { kind: "shoe_snipe", target: coord };
      set({
        queuedSteps: trimmedSteps,
        queuedAbility: ability,
        legalTargets: recomputeTargets(matchState, ruleset, role, trimmedSteps, ability),
        toolMode: "move",
        plannerMessage: `Blue Slipper aimed at (${coord.row + 1}, ${coord.col + 1})!`,
      });
      return;
    }

    if (toolMode === "rolling_pin" && role === "cat") {
      const endPos = legalTargets.projected_pos;
      let chosenDir: Direction | null = null;
      if (coord.row === endPos.row && coord.col !== endPos.col) {
        chosenDir = coord.col > endPos.col ? "right" : "left";
      } else if (coord.col === endPos.col && coord.row !== endPos.row) {
        chosenDir = coord.row > endPos.row ? "down" : "up";
      }
      if (!chosenDir || !legalTargets.rolling_pin_dirs.includes(chosenDir)) {
        set({
          plannerMessage:
            "Click any highlighted square directly UP, DOWN, LEFT, or RIGHT from where Cat finishes moving!",
        });
        return;
      }
      kitchenAudio.playStepTap("cat");
      const trimmedSteps =
        !queuedSteps.includes("stay") && queuedSteps.length > matchState.round.cat_speed
          ? queuedSteps.slice(0, matchState.round.cat_speed)
          : queuedSteps;
      const ability: AbilityAction = { kind: "rolling_pin", direction: chosenDir };
      set({
        queuedSteps: trimmedSteps,
        queuedAbility: ability,
        legalTargets: recomputeTargets(matchState, ruleset, role, trimmedSteps, ability),
        toolMode: "move",
        plannerMessage: `Rolling Pin aimed ${chosenDir.toUpperCase()} down the lane!`,
      });
      return;
    }

    // Move mode: clicking your own starting square toggles Stay Put
    const actorStart = role === "cat" ? matchState.round.cat_pos : matchState.round.mouse_pos;
    if (coord.row === actorStart.row && coord.col === actorStart.col) {
      if (queuedSteps.length === 0) {
        get().queueStay();
      } else {
        get().clearTurnPlan();
      }
      return;
    }

    const espressoExtra =
      role === "cat" && state.queuedAbility?.kind === "espresso_dash"
        ? ruleset.espresso_bonus_steps
        : 0;
    const budget =
      role === "cat"
        ? matchState.round.cat_speed + espressoExtra
        : 1 + matchState.round.mouse_bonus_moves;
    const allowDiag = role === "mouse" && ruleset.mouse_diagonal_movement;

    const baseSteps = queuedSteps.filter((s) => s !== "stay");
    let cursor = { ...actorStart };
    for (const s of baseSteps) {
      const [dr, dc] = stepDelta(s);
      cursor = {
        row: cursor.row + dr,
        col: cursor.col + dc,
      };
    }

    const selfPlacedWall =
      state.queuedAbility?.kind === "place_wall" ? state.queuedAbility.target : null;
    const key = `${coord.row}:${coord.col}`;

    // 1) Try extending from current path tip up to remaining budget (supports multi-tile clicks AND custom L/diagonal turns!)
    const remBudget = Math.max(0, budget - baseSteps.length);
    const fromTip = computeReachablePaths(
      matchState.round.board,
      cursor,
      remBudget,
      allowDiag,
      selfPlacedWall,
    );
    const appendPath = fromTip.pathsByTile.get(key);

    let chosenSteps: Direction[] | null = null;
    if (appendPath) {
      chosenSteps = [...baseSteps, ...appendPath];
    } else {
      // 2) Otherwise re-plot directly from actor's starting square to the clicked destination!
      const fromOrigin = computeReachablePaths(
        matchState.round.board,
        actorStart,
        budget,
        allowDiag,
        selfPlacedWall,
      );
      const reroutePath = fromOrigin.pathsByTile.get(key);
      if (reroutePath) {
        chosenSteps = reroutePath;
      }
    }

    if (!chosenSteps) {
      set({
        plannerMessage: `That square is beyond your ${budget}-step range this turn — click a green highlighted square!`,
      });
      return;
    }

    const nextTargets = recomputeTargets(
      matchState,
      ruleset,
      role,
      chosenSteps,
      state.queuedAbility,
    );
    if (!nextTargets) return;

    let nextAbility = state.queuedAbility;
    if (nextAbility?.kind === "shoe_snipe") {
      const snipeTarget = nextAbility.target;
      const stillValid = nextTargets.snipe_tiles.some(
        (t) => t.row === snipeTarget.row && t.col === snipeTarget.col,
      );
      if (!stillValid) nextAbility = null;
    } else if (nextAbility?.kind === "rolling_pin") {
      if (!nextTargets.rolling_pin_dirs.includes(nextAbility.direction)) {
        nextAbility = null;
      }
    }

    kitchenAudio.playStepTap(role);
    set({
      queuedSteps: chosenSteps,
      queuedAbility: nextAbility,
      legalTargets: nextTargets,
      plannerMessage: null,
    });
  },

  queueDirection: (dir) => {
    const state = get();
    if (!state.matchState || !state.ruleset || state.isAnimatingReplay) return;
    if (dir === "stay") {
      state.queueStay();
      return;
    }
    const activeSeat =
      state.sessionMode === "pass_and_play" ? state.hotseatActiveSeat : state.localSeat;
    const role = computeRoleForSeat(state.matchState, activeSeat);

    const baseSteps = state.queuedSteps.filter((s) => s !== "stay");
    const nextSteps = [...baseSteps, dir];
    const nextTargets = recomputeTargets(
      state.matchState,
      state.ruleset,
      role,
      nextSteps,
      state.queuedAbility,
    );
    if (!nextTargets) return;

    // Re-validate post-move directional/range abilities if Cat's projected end tile shifted
    let nextAbility = state.queuedAbility;
    if (nextAbility?.kind === "shoe_snipe") {
      const snipeTarget = nextAbility.target;
      const stillValid = nextTargets.snipe_tiles.some(
        (t) => t.row === snipeTarget.row && t.col === snipeTarget.col,
      );
      if (!stillValid) nextAbility = null;
    } else if (nextAbility?.kind === "rolling_pin") {
      if (!nextTargets.rolling_pin_dirs.includes(nextAbility.direction)) {
        nextAbility = null;
      }
    }

    kitchenAudio.playStepTap(role);
    set({
      queuedSteps: nextSteps,
      queuedAbility: nextAbility,
      legalTargets: nextTargets,
      plannerMessage: null,
    });
  },

  queueStay: () => {
    const state = get();
    if (!state.matchState || !state.ruleset || state.isAnimatingReplay) return;
    const activeSeat =
      state.sessionMode === "pass_and_play" ? state.hotseatActiveSeat : state.localSeat;
    const role = computeRoleForSeat(state.matchState, activeSeat);
    const nextSteps: Direction[] = ["stay"];
    const nextTargets = recomputeTargets(
      state.matchState,
      state.ruleset,
      role,
      nextSteps,
      state.queuedAbility,
    );
    kitchenAudio.playStepTap(role);
    set({
      queuedSteps: nextSteps,
      legalTargets: nextTargets,
      plannerMessage: null,
    });
  },

  undoLastStep: () => {
    const state = get();
    if (!state.matchState || !state.ruleset || state.isAnimatingReplay) return;
    const activeSeat =
      state.sessionMode === "pass_and_play" ? state.hotseatActiveSeat : state.localSeat;
    const role = computeRoleForSeat(state.matchState, activeSeat);

    if (state.queuedAbility) {
      const maxNormal = state.matchState.round.cat_speed;
      const trimmedSteps =
        role === "cat" && !state.queuedSteps.includes("stay") && state.queuedSteps.length > maxNormal
          ? state.queuedSteps.slice(0, maxNormal)
          : state.queuedSteps;
      const nextTargets = recomputeTargets(
        state.matchState,
        state.ruleset,
        role,
        trimmedSteps,
        null,
      );
      set({
        queuedAbility: null,
        queuedSteps: trimmedSteps,
        legalTargets: nextTargets,
        plannerMessage: null,
      });
      return;
    }
    const nextSteps = state.queuedSteps.slice(0, -1);
    const nextTargets = recomputeTargets(
      state.matchState,
      state.ruleset,
      role,
      nextSteps,
      state.queuedAbility,
    );
    set({ queuedSteps: nextSteps, legalTargets: nextTargets, plannerMessage: null });
  },

  clearTurnPlan: () => {
    const state = get();
    if (!state.matchState || !state.ruleset) return;
    const activeSeat =
      state.sessionMode === "pass_and_play" ? state.hotseatActiveSeat : state.localSeat;
    const role = computeRoleForSeat(state.matchState, activeSeat);
    set({
      queuedSteps: [],
      queuedAbility: null,
      toolMode: "move",
      legalTargets: recomputeTargets(state.matchState, state.ruleset, role, []),
      plannerMessage: null,
    });
  },

  finishReplayPlayback: () => {
    const state = get();
    if (!state.pendingReplay || !state.ruleset) {
      set({ isAnimatingReplay: false, pendingReplay: null });
      return;
    }
    const updated = state.pendingReplay.afterMatchState;
    const activeSeat = state.sessionMode === "pass_and_play" ? 0 : state.localSeat;
    const nextRole = computeRoleForSeat(updated, activeSeat);
    const nextTargets = recomputeTargets(updated, state.ruleset, nextRole, []);

    let msg: string | null = null;
    if (updated.outcome.result === "winner") {
      msg =
        updated.outcome.winning_seat === state.localSeat
          ? "Victory! Faster Cat catch across both rounds!"
          : "Defeat! Opponent caught faster across the swapped rounds.";
    } else if (updated.outcome.result === "draw") {
      msg = "Exact tie! Both players caught in the same number of turns.";
    } else if (updated.round_number === 2 && updated.round.turn_number === 1) {
      msg = `Round 2 — Roles Swapped! You are now the ${nextRole.toUpperCase()}!`;
    }

    set({
      matchState: updated,
      isAnimatingReplay: false,
      pendingReplay: null,
      hotseatActiveSeat: 0,
      hotseatSeat0LockedPlan: null,
      queuedSteps: [],
      queuedAbility: null,
      toolMode: "move",
      legalTargets: nextTargets,
      plannerMessage: msg,
    });
  },

  lockTurnAction: async (connection, wallet) => {
    const state = get();
    const { matchState, ruleset } = state;
    if (!matchState || !ruleset || state.isAnimatingReplay || state.isBusyTx) return;
    if (matchState.outcome.result !== "in_progress") return;

    const activeSeat =
      state.sessionMode === "pass_and_play" ? state.hotseatActiveSeat : state.localSeat;
    const role = computeRoleForSeat(matchState, activeSeat);

    const effectiveSteps: Direction[] =
      state.queuedSteps.length > 0 ? state.queuedSteps : ["stay"];
    const plan: TurnPlan = {
      steps: effectiveSteps,
      ability: state.queuedAbility,
    };

    const check = wasmValidatePlan(matchState.round, ruleset, role, plan);
    if (!check.ok) {
      set({ plannerMessage: check.error || "Invalid turn plan" });
      return;
    }

    kitchenAudio.playLockClunk();

    // --- Mode 1: Instant Practice vs Tactical AI ---
    if (state.sessionMode === "practice_ai") {
      const botRole: Role = role === "cat" ? "mouse" : "cat";
      const botPlan = wasmChooseBotPlan(matchState.round, ruleset, botRole);
      const seat0Plan = state.localSeat === 0 ? plan : botPlan;
      const seat1Plan = state.localSeat === 0 ? botPlan : plan;

      const outcome = wasmPlayLocalTurn(matchState, ruleset, seat0Plan, seat1Plan);
      set({
        isAnimatingReplay: true,
        pendingReplay: {
          id: replaySeq++,
          events: outcome.events,
          afterMatchState: outcome.match_state,
        },
      });
      return;
    }

    // --- Mode 2: Local 2-Player Hotseat (Pass-and-Play) ---
    if (state.sessionMode === "pass_and_play") {
      if (state.hotseatActiveSeat === 0) {
        const seat1Role = computeRoleForSeat(matchState, 1);
        set({
          hotseatActiveSeat: 1,
          hotseatSeat0LockedPlan: plan,
          queuedSteps: [],
          queuedAbility: null,
          toolMode: "move",
          legalTargets: recomputeTargets(matchState, ruleset, seat1Role, []),
          plannerMessage: `Player 1 locked secretly! Player 2 (${seat1Role.toUpperCase()}): Plot your turn!`,
        });
        return;
      } else {
        const seat0Plan = state.hotseatSeat0LockedPlan ?? { steps: ["stay"], ability: null };
        const outcome = wasmPlayLocalTurn(matchState, ruleset, seat0Plan, plan);
        set({
          isAnimatingReplay: true,
          pendingReplay: {
            id: replaySeq++,
            events: outcome.events,
            afterMatchState: outcome.match_state,
          },
        });
        return;
      }
    }

    // --- Mode 3: Full On-Chain Solana Commit-Reveal (Session Key + Batch / Fallback) ---
    if (!connection || !wallet?.publicKey || !state.onchainMatchPda || !state.onchainDecoded) {
      set({ plannerMessage: "Connect your Solana wallet to submit on-chain moves." });
      return;
    }

    const lockTurnKey = `${state.onchainMatchPda}:r${matchState.round_number}:t${matchState.round.turn_number}`;
    if (state.localLockSubmittedKey === lockTurnKey) {
      return;
    }

    set({
      isBusyTx: true,
      localLockSubmittedKey: lockTurnKey,
      chainStatusBanner: "Committing hidden move with Session Key...",
    });
    try {
      const matchPda = new PublicKey(state.onchainMatchPda);
      const roundNum = matchState.round_number;
      const turnNum = matchState.round.turn_number;
      const seat = state.localSeat;

      const salt = generateRandomSalt();
      const commitment = wasmComputeCommitmentBytes(
        matchPda.toBytes(),
        roundNum,
        turnNum,
        seat,
        plan,
        salt,
      );

      await saveCommitSecret({
        matchPubkey: matchPda.toBase58(),
        roundNumber: roundNum,
        turnNumber: turnNum,
        seat,
        plan,
        saltHex: bytesToHex(salt),
        commitmentHex: bytesToHex(commitment),
      });

      const sessionKp = await getOrCreateMatchSessionKey(
        wallet.publicKey.toBase58(),
        matchPda.toBase58(),
      );

      // Broadcast intent to Coordinator room for fast co-signed batching if reachable
      const roomId = state.onchainRoomId || matchPda.toBase58();
      const coordReady = await coordinatorSocket.waitUntilReady(900);
      const relayed =
        coordReady &&
        coordinatorSocket.send(
          {
            type: "submit_lock_intent",
            room_id: roomId,
            round_number: roundNum,
            turn_number: turnNum,
            seat,
            session_signer: sessionKp.publicKey.toBase58(),
            commitment_hex: bytesToHex(commitment),
          },
          false,
        );

      // Fallback (direct trustless wallet submission when Coordinator is offline):
      if (!relayed) {
        const lockIx = await buildLockTurnIx({
          signer: wallet.publicKey,
          matchPda,
          seat,
          commitment,
        });
        const tx = new Transaction().add(lockIx);
        const sig = await wallet.sendTransaction(tx, connection);
        await connection.confirmTransaction(sig, "confirmed");
        set({ lastConfirmedTxSig: sig });
        await get().syncOnChainMatchAccount(connection, matchPda.toBase58(), wallet.publicKey);
        set({
          chainStatusBanner: "Move commitment locked on-chain! Waiting for opponent's lock...",
        });
      } else {
        set({
          chainStatusBanner:
            "Session Key signed hidden commitment! Waiting for opponent to batch on Solana...",
        });
      }
    } catch (err) {
      set({
        localLockSubmittedKey: null,
        chainStatusBanner: `Commit error: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      set({ isBusyTx: false });
    }
  },

  refreshClaimedOutfit: async (connection, walletPk) => {
    try {
      const [receiptPda] = deriveOutfitClaimPda(walletPk);
      const info = await connection.getAccountInfo(receiptPda);
      if (info?.data) {
        const decoded = decodeOutfitReceipt(new Uint8Array(info.data));
        set({
          claimedOutfitStyle: decoded.styleId,
          claimedOutfitAsset: decoded.asset.toBase58(),
          equippedOutfit: decoded.styleId,
        });
      }
    } catch {
      // No claim yet
    }
  },

  claimStarterOutfitOnChain: async (connection, wallet, styleId) => {
    if (!wallet.publicKey) {
      set({ chainStatusBanner: "Connect a Solana wallet first to claim your starter NFT!" });
      return;
    }
    set({ isBusyTx: true, chainStatusBanner: "Minting Metaplex Core starter outfit NFT..." });
    try {
      const [configPda] = deriveConfigPda();
      const cfgInfo = await connection.getAccountInfo(configPda);
      if (!cfgInfo?.data) {
        throw new Error("GlobalConfig PDA is not initialized on this RPC cluster yet.");
      }
      const cfg = decodeGlobalConfig(new Uint8Array(cfgInfo.data));
      const assetKp = Keypair.generate();

      const ix = await buildClaimStarterOutfitIx({
        player: wallet.publicKey,
        outfitAsset: assetKp.publicKey,
        outfitCollection: cfg.outfitCollection,
        styleId,
      });

      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
      const tx = new Transaction({
        feePayer: wallet.publicKey,
        blockhash,
        lastValidBlockHeight,
      }).add(ix);
      tx.partialSign(assetKp);

      const sig = await wallet.sendTransaction(tx, connection);
      await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");

      set({
        claimedOutfitStyle: styleId,
        claimedOutfitAsset: assetKp.publicKey.toBase58(),
        equippedOutfit: styleId,
        chainStatusBanner: `Minted starter mpl-core NFT (${assetKp.publicKey.toBase58().slice(0, 8)}...)!`,
      });
    } catch (err) {
      set({
        chainStatusBanner: `Outfit claim failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      set({ isBusyTx: false });
    }
  },

  createOnChainChallenge: async (
    connection,
    wallet,
    wagerSol,
    preset,
    boardSize,
    customMatchId,
    roomId,
  ) => {
    if (!wallet.publicKey) {
      set({ chainStatusBanner: "Connect your Solana wallet first!" });
      return null;
    }
    set({ isBusyTx: true, chainStatusBanner: "Creating on-chain match & authorizing Session Key..." });
    try {
      const ruleset = wasmBuildRuleset(preset, boardSize, boardSize);
      const matchId = customMatchId ?? BigInt(Date.now());
      const wagerLamports = BigInt(Math.round(wagerSol * LAMPORTS_PER_SOL));

      const [predictedPda] = deriveMatchPda(wallet.publicKey, matchId);
      const sessionKp = await getOrCreateMatchSessionKey(
        wallet.publicKey.toBase58(),
        predictedPda.toBase58(),
      );
      const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 7200);

      const state = get();
      const useOutfit: OutfitStyleId =
        state.claimedOutfitAsset && state.equippedOutfit === state.claimedOutfitStyle
          ? state.equippedOutfit
          : 0;

      const { ix, matchPda } = await buildCreateMatchIx({
        creator: wallet.publicKey,
        matchId,
        wagerLamports,
        ruleset,
        sessionKey: sessionKp.publicKey,
        sessionExpiresAt: expiresAt,
        equippedOutfit: useOutfit,
        outfitAsset: useOutfit !== 0 && state.claimedOutfitAsset
          ? new PublicKey(state.claimedOutfitAsset)
          : null,
      });

      const tx = new Transaction().add(ix);
      const sig = await wallet.sendTransaction(tx, connection);
      await connection.confirmTransaction(sig, "confirmed");

      const activeRoom = roomId || matchPda.toBase58();
      coordinatorSocket.connect();
      coordinatorSocket.send({
        type: "subscribe_room",
        room_id: activeRoom,
        wallet: wallet.publicKey.toBase58(),
      });
      coordinatorSocket.send({
        type: "announce_match_created",
        room_id: activeRoom,
        match_pubkey: matchPda.toBase58(),
        creator: wallet.publicKey.toBase58(),
      });

      const shareUrl = `${window.location.origin}${window.location.pathname}?match=${matchPda.toBase58()}&room=${activeRoom}`;
      window.history.replaceState({}, "", shareUrl);

      await get().syncOnChainMatchAccount(connection, matchPda.toBase58(), wallet.publicKey);
      set({
        sessionMode: "onchain",
        onchainMatchPda: matchPda.toBase58(),
        onchainRoomId: activeRoom,
        localSeat: 0,
        chainStatusBanner: `Challenge created! Share link ready (${matchPda.toBase58().slice(0, 8)}...)`,
      });
      return shareUrl;
    } catch (err) {
      set({
        chainStatusBanner: `Create match failed: ${err instanceof Error ? err.message : String(err)}`,
      });
      return null;
    } finally {
      set({ isBusyTx: false });
    }
  },

  joinOnChainChallenge: async (connection, wallet, matchPdaStr, roomId) => {
    if (!wallet.publicKey) {
      set({ chainStatusBanner: "Connect your Solana wallet first!" });
      return;
    }
    set({ isBusyTx: true, chainStatusBanner: "Joining on-chain challenge & authorizing Session Key..." });
    try {
      const matchPda = new PublicKey(matchPdaStr.trim());
      const sessionKp = await getOrCreateMatchSessionKey(
        wallet.publicKey.toBase58(),
        matchPda.toBase58(),
      );
      const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 7200);
      const state = get();
      const useOutfit: OutfitStyleId =
        state.claimedOutfitAsset && state.equippedOutfit === state.claimedOutfitStyle
          ? state.equippedOutfit
          : 0;

      const ix = await buildJoinMatchIx({
        opponent: wallet.publicKey,
        matchPda,
        sessionKey: sessionKp.publicKey,
        sessionExpiresAt: expiresAt,
        equippedOutfit: useOutfit,
        outfitAsset: useOutfit !== 0 && state.claimedOutfitAsset
          ? new PublicKey(state.claimedOutfitAsset)
          : null,
      });

      const tx = new Transaction().add(ix);
      const sig = await wallet.sendTransaction(tx, connection);
      await connection.confirmTransaction(sig, "confirmed");

      const activeRoom = roomId || matchPda.toBase58();
      coordinatorSocket.connect();
      coordinatorSocket.send({
        type: "subscribe_room",
        room_id: activeRoom,
        wallet: wallet.publicKey.toBase58(),
      });

      await get().syncOnChainMatchAccount(connection, matchPda.toBase58(), wallet.publicKey);
      set({
        sessionMode: "onchain",
        onchainMatchPda: matchPda.toBase58(),
        onchainRoomId: activeRoom,
        localSeat: 1,
        chainStatusBanner: "Match live on Solana! Session Key active — zero wallet popups during play!",
      });
    } catch (err) {
      set({
        chainStatusBanner: `Join failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      set({ isBusyTx: false });
    }
  },

  joinRandomQueueOnChain: async (connection, wallet, wagerSol, preset, boardSize) => {
    if (!wallet.publicKey) {
      set({ chainStatusBanner: "Connect your Solana wallet to enter random matchmaking!" });
      return;
    }
    const ruleset = wasmBuildRuleset(preset, boardSize, boardSize);
    const wagerLamports = Math.round(wagerSol * LAMPORTS_PER_SOL);
    set({
      inMatchmakingQueue: true,
      chainStatusBanner: "Connecting to Coordinator matchmaking server...",
    });

    const ready = await coordinatorSocket.waitUntilReady(2500);
    if (!ready) {
      set({
        inMatchmakingQueue: false,
        chainStatusBanner:
          "Coordinator offline (run `pnpm dev:coordinator` or set VITE_COORDINATOR_WS_URL, or use Invite Link).",
      });
      return;
    }

    const unsub = coordinatorSocket.onEvent(async (ev) => {
      if (ev.type === "queue_matched" && wallet.publicKey) {
        unsub();
        set({ inMatchmakingQueue: false });
        if (ev.creator_wallet === wallet.publicKey.toBase58()) {
          await get().createOnChainChallenge(
            connection,
            wallet,
            wagerSol,
            preset,
            boardSize,
            BigInt(ev.suggested_match_id),
            ev.room_id,
          );
        } else {
          coordinatorSocket.send({
            type: "subscribe_room",
            room_id: ev.room_id,
            wallet: wallet.publicKey.toBase58(),
          });
          set({
            sessionMode: "onchain",
            onchainRoomId: ev.room_id,
            chainStatusBanner: "Opponent matched! Waiting for creator to initialize match PDA...",
          });
        }
      }
    });

    const sent = coordinatorSocket.send(
      {
        type: "join_queue",
        wallet: wallet.publicKey.toBase58(),
        display_name: wallet.publicKey.toBase58().slice(0, 6),
        wager_lamports: wagerLamports,
        ruleset,
      },
      false,
    );
    if (!sent) {
      unsub();
    }
    set({
      inMatchmakingQueue: sent,
      chainStatusBanner: sent
        ? "Searching for opponent with matching ruleset & wager..."
        : "Coordinator connection lost — retry or use Friend Invite Link.",
    });
  },

  leaveRandomQueue: (walletPk) => {
    if (walletPk) {
      coordinatorSocket.send(
        {
          type: "leave_queue",
          wallet: walletPk.toBase58(),
        },
        false,
      );
    }
    set({ inMatchmakingQueue: false, chainStatusBanner: "Left matchmaking queue." });
  },

  syncOnChainMatchAccount: async (connection, matchPdaStr, viewerWallet, hintTxSig) => {
    const pk = new PublicKey(matchPdaStr);
    const info = await connection.getAccountInfo(pk);
    if (!info?.data) return;

    const prevState = get();
    const prevDecoded =
      prevState.onchainMatchPda === matchPdaStr ? prevState.onchainDecoded : null;
    const decoded = decodeMatchAccount(new Uint8Array(info.data));
    let seat: 0 | 1 = prevState.localSeat;
    if (viewerWallet) {
      if (decoded.players[0].equals(viewerWallet)) seat = 0;
      else if (decoded.players[1].equals(viewerWallet)) seat = 1;
    }

    const role = computeRoleForSeat(decoded.engine, seat);
    const targets = recomputeTargets(decoded.engine, decoded.ruleset, role, []);
    const turnKey = `${matchPdaStr}:r${decoded.engine.round_number}:t${decoded.engine.round.turn_number}`;

    const turnAdvanced =
      Boolean(prevDecoded) &&
      (decoded.engine.round_number !== prevDecoded!.engine.round_number ||
        decoded.engine.round.turn_number !== prevDecoded!.engine.round.turn_number ||
        decoded.engine.outcome.result !== prevDecoded!.engine.outcome.result);

    let replayEvents = null;
    let resolvedSig = hintTxSig ?? prevState.lastConfirmedTxSig;
    if (turnAdvanced) {
      try {
        let sigToInspect = hintTxSig;
        if (!sigToInspect) {
          const sigs = await connection.getSignaturesForAddress(pk, { limit: 3 }, "confirmed");
          sigToInspect = sigs[0]?.signature;
        }
        if (sigToInspect) {
          resolvedSig = sigToInspect;
          const txInfo = await connection.getTransaction(sigToInspect, {
            commitment: "confirmed",
            maxSupportedTransactionVersion: 0,
          });
          const decodedEv = await decodeTurnResolvedEventFromLogs(txInfo?.meta?.logMessages);
          if (decodedEv && decodedEv.replayEvents.length > 0) {
            replayEvents = decodedEv.replayEvents;
          }
        }
      } catch {
        // Fallback to instant state sync if RPC log fetch is unavailable
      }
    }

    let nextBanner = prevState.chainStatusBanner;
    if (decoded.lifecycle === "settled") {
      nextBanner =
        decoded.engine.outcome.result === "draw"
          ? "Match settled in a draw — stakes refunded equally with 0% fee!"
          : decoded.engine.outcome.result === "winner" &&
              decoded.engine.outcome.winning_seat === seat
            ? "Victory! On-chain pot settled automatically to your wallet!"
            : "Match settled on-chain! View full summary & Solscan transaction.";
    } else if (decoded.lifecycle === "cancelled") {
      nextBanner = "Challenge cancelled — stake refunded with zero fee.";
    } else if (decoded.lifecycle === "closed_by_timeout") {
      nextBanner = "Match closed by deadline recovery — funds settled on-chain.";
    } else if (decoded.lifecycle === "active" && decoded.phase === "awaiting_locks") {
      if (turnAdvanced) {
        nextBanner =
          decoded.engine.round_number === 2 && decoded.engine.round.turn_number === 1
            ? `Round 2 — Roles swapped! You are now the ${role.toUpperCase()}!`
            : `Turn ${decoded.engine.round.turn_number} live! Plot your hidden move.`;
      } else if (decoded.hasCommitted[seat] && !decoded.hasCommitted[seat === 0 ? 1 : 0]) {
        nextBanner = "Your move is locked on-chain! Waiting for opponent's lock...";
      }
    } else if (decoded.lifecycle === "active" && decoded.phase === "awaiting_reveals") {
      nextBanner = decoded.revealedPlans[seat]
        ? "Your move is revealed! Waiting for opponent to reveal..."
        : "Both locks confirmed on-chain! Revealing move...";
    }

    const keepLockKey =
      decoded.lifecycle === "active" &&
      decoded.phase === "awaiting_locks" &&
      prevState.localLockSubmittedKey === turnKey
        ? prevState.localLockSubmittedKey
        : null;
    const keepRevealKey =
      decoded.lifecycle === "active" &&
      decoded.phase === "awaiting_reveals" &&
      prevState.localRevealSubmittedKey === turnKey
        ? prevState.localRevealSubmittedKey
        : null;

    if (replayEvents && prevState.matchState && !prevState.isAnimatingReplay) {
      set({
        sessionMode: "onchain",
        onchainMatchPda: matchPdaStr,
        onchainDecoded: decoded,
        localSeat: seat,
        ruleset: decoded.ruleset,
        equippedOutfit: decoded.equippedOutfits[seat],
        opponentOutfit: decoded.equippedOutfits[seat === 0 ? 1 : 0],
        localLockSubmittedKey: null,
        localRevealSubmittedKey: null,
        lastConfirmedTxSig: resolvedSig,
        chainStatusBanner: nextBanner,
        isAnimatingReplay: true,
        pendingReplay: {
          id: replaySeq++,
          events: replayEvents,
          afterMatchState: decoded.engine,
        },
      });
    } else {
      set({
        sessionMode: "onchain",
        onchainMatchPda: matchPdaStr,
        onchainDecoded: decoded,
        localSeat: seat,
        ruleset: decoded.ruleset,
        matchState: decoded.engine,
        equippedOutfit: decoded.equippedOutfits[seat],
        opponentOutfit: decoded.equippedOutfits[seat === 0 ? 1 : 0],
        legalTargets: targets,
        localLockSubmittedKey: keepLockKey,
        localRevealSubmittedKey: keepRevealKey,
        lastConfirmedTxSig: resolvedSig,
        chainStatusBanner: nextBanner,
        queuedSteps: turnAdvanced ? [] : prevState.queuedSteps,
        queuedAbility: turnAdvanced ? null : prevState.queuedAbility,
      });
    }

    // If both commitments are locked on-chain (`awaiting_reveals`) and our local reveal secret
    // is stored in IndexedDB, auto-submit our reveal once per turn!
    if (
      decoded.lifecycle === "active" &&
      decoded.phase === "awaiting_reveals" &&
      !decoded.revealedPlans[seat] &&
      viewerWallet &&
      get().localRevealSubmittedKey !== turnKey
    ) {
      const saved = await loadCommitSecret(
        matchPdaStr,
        decoded.engine.round_number,
        decoded.engine.round.turn_number,
        seat,
      );
      if (saved) {
        const sessionKp = await getOrCreateMatchSessionKey(
          viewerWallet.toBase58(),
          matchPdaStr,
        );
        const roomId = get().onchainRoomId || matchPdaStr;
        const coordReady = await coordinatorSocket.waitUntilReady(600);
        const sentWs =
          coordReady &&
          coordinatorSocket.send(
            {
              type: "submit_reveal_intent",
              room_id: roomId,
              round_number: saved.roundNumber,
              turn_number: saved.turnNumber,
              seat,
              session_signer: sessionKp.publicKey.toBase58(),
              plan: saved.plan,
              salt_hex: saved.saltHex,
            },
            false,
          );

        if (sentWs) {
          set({ localRevealSubmittedKey: turnKey });
        } else {
          set({
            chainStatusBanner:
              "Coordinator offline — click 'Reveal Move (Wallet)' to reveal directly on Solana!",
          });
        }
      }
    }
  },

  revealTurnFallbackOnChain: async (connection, wallet) => {
    const state = get();
    if (!wallet.publicKey || !state.onchainMatchPda || !state.onchainDecoded) return;
    const decoded = state.onchainDecoded;
    const seat = state.localSeat;
    if (decoded.lifecycle !== "active" || decoded.phase !== "awaiting_reveals") return;

    set({ isBusyTx: true, chainStatusBanner: "Submitting direct wallet reveal on Solana..." });
    try {
      const saved = await loadCommitSecret(
        state.onchainMatchPda,
        decoded.engine.round_number,
        decoded.engine.round.turn_number,
        seat,
      );
      if (!saved) {
        throw new Error(
          "Saved move secret not found in this browser for the current turn.",
        );
      }
      const matchPda = new PublicKey(state.onchainMatchPda);
      const ix = await buildRevealTurnIx({
        signer: wallet.publicKey,
        matchPda,
        creatorWallet: decoded.players[0],
        opponentWallet: decoded.players[1],
        treasury: decoded.treasurySnapshot,
        seat,
        plan: saved.plan,
        salt: hexToBytes(saved.saltHex),
      });
      const sig = await wallet.sendTransaction(new Transaction().add(ix), connection);
      await connection.confirmTransaction(sig, "confirmed");
      set({ lastConfirmedTxSig: sig });
      await get().syncOnChainMatchAccount(
        connection,
        state.onchainMatchPda,
        wallet.publicKey,
        sig,
      );
    } catch (err) {
      set({
        chainStatusBanner: `Wallet reveal failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      set({ isBusyTx: false });
    }
  },

  cancelUnmatchedOnChain: async (connection, wallet) => {
    const state = get();
    if (!wallet.publicKey || !state.onchainMatchPda) return;
    set({ isBusyTx: true, chainStatusBanner: "Cancelling unmatched challenge & refunding stake..." });
    try {
      const ix = await buildCancelMatchIx({
        creator: wallet.publicKey,
        matchPda: new PublicKey(state.onchainMatchPda),
      });
      const sig = await wallet.sendTransaction(new Transaction().add(ix), connection);
      await connection.confirmTransaction(sig, "confirmed");
      await get().syncOnChainMatchAccount(connection, state.onchainMatchPda, wallet.publicKey);
      set({ chainStatusBanner: "Challenge cancelled — stake refunded with zero fee." });
    } catch (err) {
      set({
        chainStatusBanner: `Cancel failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      set({ isBusyTx: false });
    }
  },

  claimTimeoutOnChain: async (connection, wallet) => {
    const state = get();
    if (!wallet.publicKey || !state.onchainMatchPda || !state.onchainDecoded) return;
    set({ isBusyTx: true, chainStatusBanner: "Claiming expired match timeout recovery..." });
    try {
      const ix = await buildClaimTimeoutIx({
        caller: wallet.publicKey,
        matchPda: new PublicKey(state.onchainMatchPda),
        creatorWallet: state.onchainDecoded.players[0],
        opponentWallet:
          state.onchainDecoded.players[1].equals(PublicKey.default)
            ? state.onchainDecoded.players[0]
            : state.onchainDecoded.players[1],
      });
      const sig = await wallet.sendTransaction(new Transaction().add(ix), connection);
      await connection.confirmTransaction(sig, "confirmed");
      await get().syncOnChainMatchAccount(connection, state.onchainMatchPda, wallet.publicKey);
      set({ chainStatusBanner: "Timeout closure confirmed — funds settled under deadline rules!" });
    } catch (err) {
      set({
        chainStatusBanner: `Timeout claim failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      set({ isBusyTx: false });
    }
  },
}));

export { buildBatchLockTurnsIx, buildBatchRevealTurnsIx, hexToBytes };
