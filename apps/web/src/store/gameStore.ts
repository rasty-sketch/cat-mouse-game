import { create } from "zustand";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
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
  parseMatchInviteInput,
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
import { coordinatorSocket, type LobbyQueueItem } from "../solana/coordinatorClient";
import {
  getExistingGuestPublicKey,
  resolveActiveMatchSigner,
  resolveFreePlaySigner,
} from "../solana/guestWallet";

export type PlaySessionMode = "practice_ai" | "pass_and_play" | "onchain";
export type MatchmakingPhase =
  | "idle"
  | "searching"
  | "matched_creating"
  | "matched_waiting_creator"
  | "matched_joining";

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

  // Replay animation handoff to 2D Canvas stage
  isAnimatingReplay: boolean;
  pendingReplay: ReplayTrigger | null;
  lastAnimatedTurnKey: string | null;

  // Live Coordinator & Lobby state
  coordinatorConnected: boolean;
  coordinatorCosignEnabled: boolean;
  feePayerBalanceSol: number | null;
  usingGuestSigner: boolean;
  onlineCount: number;
  lobbyWaiting: LobbyQueueItem[];
  roomPeerCount: number;
  matchmakingPhase: MatchmakingPhase;
  matchedOpponentShort: string | null;
  queueStartedAtMs: number | null;
  queueEntryId: string | null;

  // Wallet Devnet balance & faucet helper
  walletBalanceSol: number | null;
  isAirdropping: boolean;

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

  // On-chain entry, wallet balance, wardrobe & recovery actions
  refreshWalletBalance: (connection: Connection, walletPk: PublicKey | null) => Promise<void>;
  requestDevnetAirdrop: (connection: Connection, walletPk: PublicKey) => Promise<boolean>;
  refreshClaimedOutfit: (connection: Connection, walletPk: PublicKey | null) => Promise<void>;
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
    matchPdaOrLink: string,
    roomId?: string,
  ) => Promise<void>;
  joinRandomQueueOnChain: (
    connection: Connection,
    wallet: WalletContextState,
    wagerSol: number,
    preset: "kitchen_chaos" | "classic",
    boardSize: number,
  ) => Promise<void>;
  acceptLobbyEntryOnChain: (
    connection: Connection,
    wallet: WalletContextState,
    entry: LobbyQueueItem,
  ) => Promise<void>;
  leaveRandomQueue: (walletPk?: PublicKey | null) => void;
  syncOnChainMatchAccount: (
    connection: Connection,
    matchPdaStr: string,
    viewerWallet?: PublicKey | null,
    hintTxSig?: string,
  ) => Promise<void>;
  lockTurnFallbackOnChain: (
    connection: Connection,
    wallet: WalletContextState,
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
let activeQueueUnsub: (() => void) | null = null;
let joinInFlightPda: string | null = null;

// Serializes concurrent on-chain sync calls (WS + accountChange + poll) to prevent double replays/reveals
let syncRunning = false;
let pendingSyncReq: {
  connection: Connection;
  matchPdaStr: string;
  viewerWallet?: PublicKey | null;
  hintTxSig?: string;
} | null = null;

function clearQueueListener(): void {
  if (activeQueueUnsub) {
    activeQueueUnsub();
    activeQueueUnsub = null;
  }
}

function shortPubkey(pk: string): string {
  return pk.length > 10 ? `${pk.slice(0, 4)}..${pk.slice(-4)}` : pk;
}

function friendlySolanaError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes("User rejected") || raw.includes("rejected the request")) {
    return "Wallet signature cancelled.";
  }
  if (raw.includes("MatchNotOpenForJoin") || raw.includes("0x1779")) {
    return "This match is already active or closed.";
  }
  if (raw.includes("CannotPlayAgainstSelf")) {
    return "You cannot join your own match.";
  }
  if (raw.includes("JoinDeadlineExpired")) {
    return "This challenge's join timer has expired.";
  }
  if (raw.includes("Attempt to debit an account") || raw.includes("no record of a prior credit")) {
    return "Insufficient Devnet SOL (make sure your wallet is switched to Devnet and click Get Free Devnet SOL).";
  }
  if (raw.includes("0x1") && raw.toLowerCase().includes("insufficient")) {
    return "Insufficient Devnet SOL for wager + rent.";
  }
  // Keep toast messages crisp so raw RPC simulation dumps never cover the board
  const compact = raw.replace(/\s+/g, " ").trim();
  return compact.length > 140 ? `${compact.slice(0, 137)}...` : compact;
}

const MATCH_ACCOUNT_SIZE_BYTES = 617;
const MAX_SPONSORED_MATCH_RENT_LAMPORTS = 1_918_375;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function isUserRejection(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.includes("User rejected") || raw.includes("rejected the request");
}

async function sendAndConfirmWalletTx(
  connection: Connection,
  wallet: WalletContextState,
  tx: Transaction,
  extraSigners?: Keypair[],
): Promise<string> {
  if (!wallet.publicKey) {
    throw new Error("Wallet not connected");
  }
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  tx.feePayer = wallet.publicKey;
  tx.recentBlockhash = blockhash;
  tx.lastValidBlockHeight = lastValidBlockHeight;
  if (extraSigners && extraSigners.length > 0) {
    tx.partialSign(...extraSigners);
  }
  const sig = await wallet.sendTransaction(tx, connection, { preflightCommitment: "confirmed" });
  await connection.confirmTransaction(
    { signature: sig, blockhash, lastValidBlockHeight },
    "confirmed",
  );
  return sig;
}

/**
 * Sends a transaction sponsored by the Coordinator fee-payer by default (covering gas, and
 * optionally exact MatchAccount rent for free `0 SOL` matches).
 * - Guest signers sign locally with zero popups.
 * - Connected wallets sign once via `signTransaction` with 0 SOL net balance change.
 * - Falls back to direct wallet submission only if Coordinator co-sign is unavailable and the
 *   player has a connected wallet.
 */
async function sendSponsoredOrWalletTx(
  connection: Connection,
  signer: WalletContextState,
  instructions: TransactionInstruction[],
  options: {
    isGuest: boolean;
    preferSponsor: boolean;
    sponsorRentLamports?: number;
    localKeypairSigner?: Keypair;
  },
): Promise<{ sig: string; sponsored: boolean }> {
  const { isGuest, preferSponsor, sponsorRentLamports = 0, localKeypairSigner } = options;

  if (preferSponsor) {
    await coordinatorSocket.waitUntilReady(900);
    const feePayerStr = coordinatorSocket.feePayerPubkey;
    const canCoSign =
      coordinatorSocket.cosignEnabled &&
      Boolean(feePayerStr) &&
      (Boolean(localKeypairSigner) || isGuest || Boolean(signer.signTransaction));

    if (canCoSign && feePayerStr) {
      const feePayer = new PublicKey(feePayerStr);
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      const tx = new Transaction({ feePayer, blockhash, lastValidBlockHeight });

      if (sponsorRentLamports > 0 && signer.publicKey) {
        tx.add(
          SystemProgram.transfer({
            fromPubkey: feePayer,
            toPubkey: signer.publicKey,
            lamports: Math.min(sponsorRentLamports, MAX_SPONSORED_MATCH_RENT_LAMPORTS),
          }),
        );
      }
      for (const ix of instructions) {
        tx.add(ix);
      }

      let signedTx = tx;
      if (localKeypairSigner) {
        signedTx.partialSign(localKeypairSigner);
      } else if (signer.signTransaction) {
        signedTx = await signer.signTransaction(tx);
      }

      const partialB64 = bytesToBase64(
        signedTx.serialize({ requireAllSignatures: false, verifySignatures: false }),
      );

      let signedB64: string;
      try {
        signedB64 = await coordinatorSocket.requestFeePayerCoSign(partialB64);
      } catch (cosignErr) {
        if (isGuest || localKeypairSigner || isUserRejection(cosignErr)) {
          throw cosignErr;
        }
        // Coordinator unavailable or rate-limited — fall back to connected wallet paying directly
        const fallbackTx = new Transaction().add(...instructions);
        const sig = await sendAndConfirmWalletTx(connection, signer, fallbackTx);
        return { sig, sponsored: false };
      }

      const rawSigned = base64ToBytes(signedB64);
      const sig = await connection.sendRawTransaction(rawSigned, {
        skipPreflight: false,
        preflightCommitment: "confirmed",
      });
      await connection.confirmTransaction(
        { signature: sig, blockhash, lastValidBlockHeight },
        "confirmed",
      );
      return { sig, sponsored: true };
    }
  }

  if (isGuest || localKeypairSigner) {
    throw new Error(
      "Free gas-sponsored Coordinator is offline right now — connect a Solana Devnet wallet to play directly.",
    );
  }
  const directTx = new Transaction().add(...instructions);
  const sig = await sendAndConfirmWalletTx(connection, signer, directTx);
  return { sig, sponsored: false };
}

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
  lastAnimatedTurnKey: null,

  coordinatorConnected: false,
  coordinatorCosignEnabled: false,
  feePayerBalanceSol: null,
  usingGuestSigner: false,
  onlineCount: 0,
  lobbyWaiting: [],
  roomPeerCount: 0,
  matchmakingPhase: "idle",
  matchedOpponentShort: null,
  queueStartedAtMs: null,
  queueEntryId: null,

  walletBalanceSol: null,
  isAirdropping: false,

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
    const invitedMatch = params.get("match")?.trim();
    const invitedRoom = params.get("room")?.trim();
    if (invitedMatch) {
      set({
        sessionMode: "onchain",
        onchainMatchPda: invitedMatch,
        onchainRoomId: invitedRoom || invitedMatch,
        chainStatusBanner: "Friend challenge loaded! Connect your Devnet wallet & click Accept & Join.",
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
    const prevRoom = get().onchainRoomId;
    if (prevRoom) {
      coordinatorSocket.leaveRoom(prevRoom);
    }
    if (typeof window !== "undefined" && window.location.search.includes("match=")) {
      window.history.replaceState({}, "", window.location.pathname);
    }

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
      lastAnimatedTurnKey: null,
      onchainMatchPda: null,
      onchainRoomId: null,
      onchainDecoded: null,
      roomPeerCount: 0,
      matchmakingPhase: get().inMatchmakingQueue ? "searching" : "idle",
      matchedOpponentShort: null,
      localLockSubmittedKey: null,
      localRevealSubmittedKey: null,
      lastConfirmedTxSig: null,
      chainStatusBanner: get().inMatchmakingQueue ? get().chainStatusBanner : null,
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
      kitchenAudio.playStaminaChime();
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
    const activePlayer = resolveActiveMatchSigner(
      wallet,
      state.onchainDecoded,
      state.usingGuestSigner,
    );
    if (!connection || !activePlayer || !state.onchainMatchPda || !state.onchainDecoded) {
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
        activePlayer.publicKey.toBase58(),
        matchPda.toBase58(),
      );

      // Broadcast intent to Coordinator room for fast zero-popup co-signed batching if ready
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

      // Fallback (direct submission when Coordinator batch relay is unavailable):
      if (!relayed) {
        const useSponsoredSession =
          coordinatorSocket.cosignEnabled && Boolean(coordinatorSocket.feePayerPubkey);
        const lockIx = await buildLockTurnIx({
          signer: useSponsoredSession ? sessionKp.publicKey : activePlayer.publicKey,
          matchPda,
          seat,
          commitment,
        });
        const { sig } = await sendSponsoredOrWalletTx(
          connection,
          activePlayer.signer,
          [lockIx],
          {
            isGuest: activePlayer.isGuest,
            preferSponsor: useSponsoredSession,
            localKeypairSigner: useSponsoredSession ? sessionKp : undefined,
          },
        );
        set({ lastConfirmedTxSig: sig });
        await get().syncOnChainMatchAccount(connection, matchPda.toBase58(), activePlayer.publicKey);
        set({
          chainStatusBanner: "Move commitment locked on-chain! Waiting for opponent's lock...",
        });
      } else {
        set({
          chainStatusBanner:
            "Session Key signed hidden commitment! Waiting for opponent to lock...",
        });
      }
    } catch (err) {
      set({
        localLockSubmittedKey: null,
        chainStatusBanner: `Commit error: ${friendlySolanaError(err)}`,
      });
    } finally {
      set({ isBusyTx: false });
    }
  },

  refreshWalletBalance: async (connection, walletPk) => {
    if (!walletPk) {
      set({ walletBalanceSol: null });
      return;
    }
    try {
      const lamports = await connection.getBalance(walletPk, "confirmed");
      set({ walletBalanceSol: lamports / LAMPORTS_PER_SOL });
    } catch {
      // Ignore transient RPC error
    }
  },

  requestDevnetAirdrop: async (connection, walletPk) => {
    if (get().isAirdropping) return false;
    set({
      isAirdropping: true,
      chainStatusBanner: "Requesting 1 free Devnet SOL from Solana faucet...",
    });
    try {
      const sig = await connection.requestAirdrop(walletPk, LAMPORTS_PER_SOL);
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      await connection.confirmTransaction(
        { signature: sig, blockhash, lastValidBlockHeight },
        "confirmed",
      );
      await get().refreshWalletBalance(connection, walletPk);
      set({
        chainStatusBanner: "Received +1 Devnet SOL! You're ready to play on-chain.",
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const rateLimited = msg.includes("429") || msg.toLowerCase().includes("airdrop limit");
      set({
        chainStatusBanner: rateLimited
          ? "Solana Devnet RPC faucet is rate-limited — grab free Devnet SOL at faucet.solana.com."
          : `Devnet airdrop failed: ${msg}`,
      });
      return false;
    } finally {
      set({ isAirdropping: false });
    }
  },

  refreshClaimedOutfit: async (connection, walletPk) => {
    if (!walletPk) {
      set({
        claimedOutfitStyle: null,
        claimedOutfitAsset: null,
        walletBalanceSol: null,
      });
      return;
    }
    void get().refreshWalletBalance(connection, walletPk);
    try {
      const [receiptPda] = deriveOutfitClaimPda(walletPk);
      const info = await connection.getAccountInfo(receiptPda, "confirmed");
      if (info?.data) {
        const decoded = decodeOutfitReceipt(new Uint8Array(info.data));
        set({
          claimedOutfitStyle: decoded.styleId,
          claimedOutfitAsset: decoded.asset.toBase58(),
          equippedOutfit: decoded.styleId,
        });
      } else {
        set({
          claimedOutfitStyle: null,
          claimedOutfitAsset: null,
        });
      }
    } catch {
      set({
        claimedOutfitStyle: null,
        claimedOutfitAsset: null,
      });
    }
  },

  claimStarterOutfitOnChain: async (connection, wallet, styleId) => {
    if (!wallet.publicKey) {
      set({ chainStatusBanner: "Connect a Solana Devnet wallet first to claim your starter NFT!" });
      return;
    }
    set({ isBusyTx: true, chainStatusBanner: "Minting Metaplex Core starter outfit NFT..." });
    try {
      const [configPda] = deriveConfigPda();
      const cfgInfo = await connection.getAccountInfo(configPda, "confirmed");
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

      await sendAndConfirmWalletTx(connection, wallet, new Transaction().add(ix), [assetKp]);
      void get().refreshWalletBalance(connection, wallet.publicKey);

      set({
        claimedOutfitStyle: styleId,
        claimedOutfitAsset: assetKp.publicKey.toBase58(),
        equippedOutfit: styleId,
        chainStatusBanner: `Minted starter mpl-core NFT (${assetKp.publicKey.toBase58().slice(0, 8)}...)!`,
      });
    } catch (err) {
      set({
        chainStatusBanner: `Outfit claim failed: ${friendlySolanaError(err)}`,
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
    const isFree = wagerSol <= 0;
    if (!isFree && !wallet.publicKey) {
      set({ chainStatusBanner: "Connect your Solana Devnet wallet to create a wagered match!" });
      return null;
    }
    const player = isFree
      ? resolveFreePlaySigner(wallet)
      : { signer: wallet, publicKey: wallet.publicKey!, isGuest: false };

    await coordinatorSocket.waitUntilReady(900);
    const willSponsorFree =
      isFree && coordinatorSocket.cosignEnabled && Boolean(coordinatorSocket.feePayerPubkey);

    if (player.isGuest && !willSponsorFree) {
      set({
        chainStatusBanner:
          "Free gas-sponsored Coordinator is offline right now — connect a Solana Devnet wallet to create directly.",
      });
      return null;
    }

    set({
      isBusyTx: true,
      usingGuestSigner: player.isGuest,
      chainStatusBanner: player.isGuest
        ? "Opening free gas-sponsored Devnet match (0 SOL · 0 popups)..."
        : willSponsorFree
          ? "Approve 1 free signature (0 SOL — Coordinator sponsors rent & gas)..."
          : "Approve 1 wallet signature to create match & authorize Session Key...",
    });
    let matchConfirmedOnChain = false;
    try {
      const ruleset = wasmBuildRuleset(preset, boardSize, boardSize);
      const matchId = customMatchId ?? BigInt(Date.now());
      const wagerLamports = BigInt(Math.round(wagerSol * LAMPORTS_PER_SOL));

      const [predictedPda] = deriveMatchPda(player.publicKey, matchId);
      const sessionKp = await getOrCreateMatchSessionKey(
        player.publicKey.toBase58(),
        predictedPda.toBase58(),
      );
      const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 7200);

      const state = get();
      const useOutfit: OutfitStyleId =
        !player.isGuest && state.claimedOutfitAsset && state.equippedOutfit === state.claimedOutfitStyle
          ? state.equippedOutfit
          : 0;

      const { ix, matchPda } = await buildCreateMatchIx({
        creator: player.publicKey,
        matchId,
        wagerLamports,
        ruleset,
        sessionKey: sessionKp.publicKey,
        sessionExpiresAt: expiresAt,
        equippedOutfit: useOutfit,
        outfitAsset:
          useOutfit !== 0 && state.claimedOutfitAsset
            ? new PublicKey(state.claimedOutfitAsset)
            : null,
      });

      let rentLamports = 0;
      if (willSponsorFree) {
        const fetchedRent = await connection
          .getMinimumBalanceForRentExemption(MATCH_ACCOUNT_SIZE_BYTES)
          .catch(() => MAX_SPONSORED_MATCH_RENT_LAMPORTS);
        rentLamports = Math.min(fetchedRent, MAX_SPONSORED_MATCH_RENT_LAMPORTS);
      }

      const { sig, sponsored } = await sendSponsoredOrWalletTx(
        connection,
        player.signer,
        [ix],
        {
          isGuest: player.isGuest,
          preferSponsor: willSponsorFree,
          sponsorRentLamports: rentLamports,
        },
      );
      matchConfirmedOnChain = true;
      if (!player.isGuest) {
        void get().refreshWalletBalance(connection, player.publicKey);
      }

      const activeRoom = roomId || matchPda.toBase58();
      coordinatorSocket.connect();
      coordinatorSocket.send({
        type: "subscribe_room",
        room_id: activeRoom,
        wallet: player.publicKey.toBase58(),
      });
      coordinatorSocket.send({
        type: "announce_match_created",
        room_id: activeRoom,
        match_pubkey: matchPda.toBase58(),
        creator: player.publicKey.toBase58(),
      });

      const shareUrl = `${window.location.origin}${window.location.pathname}?match=${matchPda.toBase58()}&room=${activeRoom}`;
      window.history.replaceState({}, "", shareUrl);

      set({
        sessionMode: "onchain",
        onchainMatchPda: matchPda.toBase58(),
        onchainRoomId: activeRoom,
        localSeat: 0,
        lastConfirmedTxSig: sig,
        lastAnimatedTurnKey: null,
        matchmakingPhase: "idle",
        chainStatusBanner: roomId
          ? sponsored
            ? "Free match opened on Solana (0 SOL spent)! Waiting for your opponent to join..."
            : "Match opened on Solana! Waiting for your matched opponent to join..."
          : sponsored
            ? `Free gas-sponsored challenge ready! Share link (${matchPda.toBase58().slice(0, 8)}...)`
            : `Challenge created! Share link ready (${matchPda.toBase58().slice(0, 8)}...)`,
      });
      // Don't treat a transient post-confirm sync hiccup as match creation failure!
      try {
        await get().syncOnChainMatchAccount(connection, matchPda.toBase58(), player.publicKey);
      } catch {
        // Subscription & 4.5s safety poll will sync immediately
      }
      return shareUrl;
    } catch (err) {
      if (roomId && !matchConfirmedOnChain) {
        coordinatorSocket.send({
          type: "abort_match_setup",
          room_id: roomId,
          reason: "Matched creator cancelled or failed to initialize the match.",
        });
      }
      set({
        matchmakingPhase: "idle",
        chainStatusBanner: `Create match failed: ${friendlySolanaError(err)}`,
      });
      return null;
    } finally {
      set({ isBusyTx: false });
    }
  },

  joinOnChainChallenge: async (connection, wallet, matchPdaOrLink, roomId) => {
    let parsed: { matchPda: string; roomId: string | null };
    try {
      parsed = parseMatchInviteInput(matchPdaOrLink);
    } catch (err) {
      set({
        chainStatusBanner: `Invalid challenge address or invite link: ${friendlySolanaError(err)}`,
      });
      return;
    }

    const matchPdaStr = parsed.matchPda;
    if (joinInFlightPda === matchPdaStr) {
      return;
    }
    joinInFlightPda = matchPdaStr;

    const activeRoom = roomId || parsed.roomId || matchPdaStr;
    const matchPda = new PublicKey(matchPdaStr);

    try {
      // Persist match PDA & room IMMEDIATELY and inspect wager & lifecycle before picking signer
      set({
        sessionMode: "onchain",
        onchainMatchPda: matchPdaStr,
        onchainRoomId: activeRoom,
        isBusyTx: true,
        chainStatusBanner: "Loading match details from Solana Devnet...",
      });
      const shareUrl = `${window.location.origin}${window.location.pathname}?match=${matchPdaStr}&room=${activeRoom}`;
      window.history.replaceState({}, "", shareUrl);
      await get().syncOnChainMatchAccount(
        connection,
        matchPdaStr,
        wallet.publicKey ?? getExistingGuestPublicKey(),
      );

      const decoded = get().onchainDecoded;
      const isFreeMatch = !decoded || decoded.wagerLamports === 0n;
      if (!isFreeMatch && !wallet.publicKey) {
        set({
          matchmakingPhase: "idle",
          chainStatusBanner: "This match has a SOL wager — connect your Solana Devnet wallet to join!",
        });
        return;
      }

      const player = isFreeMatch
        ? resolveFreePlaySigner(wallet)
        : { signer: wallet, publicKey: wallet.publicKey!, isGuest: false };

      // Guard against duplicate auto-join or already-active/closed matches!
      if (decoded) {
        if (decoded.players[0].equals(player.publicKey)) {
          set({ matchmakingPhase: "idle", localSeat: 0 });
          return;
        }
        if (decoded.lifecycle === "active") {
          const alreadySeated = decoded.players[1].equals(player.publicKey);
          set({
            matchmakingPhase: "idle",
            usingGuestSigner: alreadySeated ? player.isGuest : get().usingGuestSigner,
            localSeat: alreadySeated ? 1 : get().localSeat,
            chainStatusBanner: alreadySeated
              ? "Match live on Solana! Plot your hidden move."
              : "This match is already active between two players (spectating).",
          });
          return;
        }
        if (decoded.lifecycle !== "waiting_for_opponent") {
          set({
            matchmakingPhase: "idle",
            chainStatusBanner: "This challenge is already closed.",
          });
          return;
        }
      }

      await coordinatorSocket.waitUntilReady(900);
      const willSponsorFree =
        isFreeMatch && coordinatorSocket.cosignEnabled && Boolean(coordinatorSocket.feePayerPubkey);

      if (player.isGuest && !willSponsorFree) {
        set({
          matchmakingPhase: "idle",
          chainStatusBanner:
            "Free gas-sponsored Coordinator is offline — connect a Devnet wallet to join directly.",
        });
        return;
      }

      set({
        usingGuestSigner: player.isGuest,
        chainStatusBanner: player.isGuest
          ? "Joining free gas-sponsored Devnet match (0 SOL · 0 popups)..."
          : willSponsorFree
            ? "Approve 1 free signature (0 SOL — Coordinator sponsors gas)..."
            : "Approve 1 wallet signature to join match & authorize Session Key...",
      });

      const sessionKp = await getOrCreateMatchSessionKey(
        player.publicKey.toBase58(),
        matchPdaStr,
      );
      const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 7200);
      const state = get();
      const useOutfit: OutfitStyleId =
        !player.isGuest && state.claimedOutfitAsset && state.equippedOutfit === state.claimedOutfitStyle
          ? state.equippedOutfit
          : 0;

      const ix = await buildJoinMatchIx({
        opponent: player.publicKey,
        matchPda,
        sessionKey: sessionKp.publicKey,
        sessionExpiresAt: expiresAt,
        equippedOutfit: useOutfit,
        outfitAsset:
          useOutfit !== 0 && state.claimedOutfitAsset
            ? new PublicKey(state.claimedOutfitAsset)
            : null,
      });

      const { sig, sponsored } = await sendSponsoredOrWalletTx(
        connection,
        player.signer,
        [ix],
        {
          isGuest: player.isGuest,
          preferSponsor: willSponsorFree,
        },
      );
      if (!player.isGuest) {
        void get().refreshWalletBalance(connection, player.publicKey);
      }

      coordinatorSocket.connect();
      coordinatorSocket.send({
        type: "subscribe_room",
        room_id: activeRoom,
        wallet: player.publicKey.toBase58(),
      });

      set({
        localSeat: 1,
        lastConfirmedTxSig: sig,
        lastAnimatedTurnKey: null,
        matchmakingPhase: "idle",
        chainStatusBanner: sponsored
          ? "Match live on Solana (0 SOL spent)! Zero wallet popups during play!"
          : "Match live on Solana! Session Key active — zero wallet popups during play!",
      });
      try {
        await get().syncOnChainMatchAccount(connection, matchPdaStr, player.publicKey);
      } catch {
        // Subscription & safety poll will sync immediately
      }
    } catch (err) {
      // Re-check on-chain state: if the match already became active with us seated, don't show a scary error!
      try {
        await get().syncOnChainMatchAccount(
          connection,
          matchPdaStr,
          wallet.publicKey ?? getExistingGuestPublicKey(),
        );
      } catch {
        // Ignore
      }
      const after = get().onchainDecoded;
      const myPk = wallet.publicKey ?? getExistingGuestPublicKey();
      if (after?.lifecycle === "active" && myPk && after.players[1].equals(myPk)) {
        set({
          localSeat: 1,
          matchmakingPhase: "idle",
          chainStatusBanner: "Match live on Solana! Plot your hidden move.",
        });
      } else {
        set({
          matchmakingPhase: "idle",
          chainStatusBanner: `Join failed: ${friendlySolanaError(err)}`,
        });
      }
    } finally {
      if (joinInFlightPda === matchPdaStr) {
        joinInFlightPda = null;
      }
      set({ isBusyTx: false });
    }
  },

  joinRandomQueueOnChain: async (connection, wallet, wagerSol, preset, boardSize) => {
    const isFree = wagerSol <= 0;
    if (!isFree && !wallet.publicKey) {
      set({ chainStatusBanner: "Connect your Solana Devnet wallet to enter a wagered queue!" });
      return;
    }
    const player = isFree
      ? resolveFreePlaySigner(wallet)
      : { signer: wallet, publicKey: wallet.publicKey!, isGuest: false };

    clearQueueListener();
    const myWalletStr = player.publicKey.toBase58();
    const ruleset = wasmBuildRuleset(preset, boardSize, boardSize);
    const wagerLamports = Math.round(wagerSol * LAMPORTS_PER_SOL);
    set({
      usingGuestSigner: player.isGuest,
      inMatchmakingQueue: true,
      matchmakingPhase: "searching",
      queueStartedAtMs: Date.now(),
      matchedOpponentShort: null,
      chainStatusBanner: "Connecting to Coordinator matchmaking server...",
    });

    const connected = await coordinatorSocket.waitUntilConnected(3000);
    if (!connected) {
      set({
        inMatchmakingQueue: false,
        matchmakingPhase: "idle",
        queueStartedAtMs: null,
        chainStatusBanner:
          "Coordinator unreachable right now — retry shortly or use Friend Invite Link.",
      });
      return;
    }

    activeQueueUnsub = coordinatorSocket.onEvent((ev) => {
      if (ev.type !== "queue_matched") return;
      clearQueueListener();
      const me = myWalletStr;
      const isCreator = ev.creator_wallet === me;
      const oppShort = shortPubkey(isCreator ? ev.opponent_wallet : ev.creator_wallet);
      kitchenAudio.playStaminaChime();

      set({
        inMatchmakingQueue: false,
        queueStartedAtMs: null,
        queueEntryId: null,
        matchedOpponentShort: oppShort,
        matchmakingPhase: isCreator ? "matched_creating" : "matched_waiting_creator",
        sessionMode: "onchain",
        onchainRoomId: ev.room_id,
        onchainMatchPda: null,
        chainStatusBanner: isCreator
          ? player.isGuest
            ? `Opponent found (${oppShort})! Opening free sponsored match automatically...`
            : `Opponent found (${oppShort})! Approve 1 free signature to open match...`
          : `Opponent found (${oppShort})! Waiting for creator to open match on Solana...`,
      });

      if (isCreator) {
        const matchedWagerSol = ev.wager_lamports / LAMPORTS_PER_SOL;
        const matchedPreset = ev.ruleset.preset === "classic" ? "classic" : "kitchen_chaos";
        void get().createOnChainChallenge(
          connection,
          player.signer,
          matchedWagerSol,
          matchedPreset,
          ev.ruleset.board_width,
          BigInt(ev.suggested_match_id),
          ev.room_id,
        );
      } else {
        coordinatorSocket.send({
          type: "subscribe_room",
          room_id: ev.room_id,
          wallet: me,
        });
      }
    });

    const sent = coordinatorSocket.send(
      {
        type: "join_queue",
        wallet: myWalletStr,
        display_name: player.isGuest ? `Guest ${shortPubkey(myWalletStr)}` : shortPubkey(myWalletStr),
        wager_lamports: wagerLamports,
        ruleset,
      },
      false,
    );
    if (!sent) {
      clearQueueListener();
      set({
        inMatchmakingQueue: false,
        matchmakingPhase: "idle",
        queueStartedAtMs: null,
        chainStatusBanner: "Coordinator connection lost — retry or use Friend Invite Link.",
      });
      return;
    }
    set({
      inMatchmakingQueue: true,
      matchmakingPhase: "searching",
      chainStatusBanner: isFree
        ? "Searching live Free Matchmaking queue (0 SOL · Gas & Rent Sponsored — practice while waiting!)..."
        : "Searching live lobby for opponent (feel free to close Setup & practice while waiting)...",
    });
  },

  acceptLobbyEntryOnChain: async (connection, wallet, entry) => {
    const isFree = entry.wager_lamports === 0;
    if (!isFree && !wallet.publicKey) {
      set({ chainStatusBanner: "Connect your Solana Devnet wallet to join this wagered challenge!" });
      return;
    }
    const player = isFree
      ? resolveFreePlaySigner(wallet)
      : { signer: wallet, publicKey: wallet.publicKey!, isGuest: false };

    clearQueueListener();
    const myWalletStr = player.publicKey.toBase58();
    const connected = await coordinatorSocket.waitUntilConnected(2500);
    if (!connected) {
      set({ chainStatusBanner: "Coordinator disconnected — reconnecting, please retry!" });
      return;
    }

    set({
      usingGuestSigner: player.isGuest,
      inMatchmakingQueue: false,
      queueStartedAtMs: null,
      matchmakingPhase: "matched_waiting_creator",
      matchedOpponentShort: entry.wallet_short,
      chainStatusBanner: `Pairing with ${entry.wallet_short}...`,
    });

    activeQueueUnsub = coordinatorSocket.onEvent((ev) => {
      if (ev.type === "error") {
        clearQueueListener();
        set({
          matchmakingPhase: "idle",
          matchedOpponentShort: null,
          chainStatusBanner: ev.message,
        });
        return;
      }
      if (ev.type !== "queue_matched") return;
      clearQueueListener();
      const me = myWalletStr;
      const isCreator = ev.creator_wallet === me;
      const oppShort = shortPubkey(isCreator ? ev.opponent_wallet : ev.creator_wallet);
      kitchenAudio.playStaminaChime();

      set({
        matchedOpponentShort: oppShort,
        matchmakingPhase: isCreator ? "matched_creating" : "matched_waiting_creator",
        sessionMode: "onchain",
        onchainRoomId: ev.room_id,
        onchainMatchPda: null,
        chainStatusBanner: isCreator
          ? player.isGuest
            ? `Paired with ${oppShort}! Opening free sponsored match automatically...`
            : `Paired with ${oppShort}! Approve 1 free signature to open match...`
          : `Paired with ${oppShort}! Waiting for creator to open match on Solana...`,
      });

      if (isCreator) {
        const matchedWagerSol = ev.wager_lamports / LAMPORTS_PER_SOL;
        const matchedPreset = ev.ruleset.preset === "classic" ? "classic" : "kitchen_chaos";
        void get().createOnChainChallenge(
          connection,
          player.signer,
          matchedWagerSol,
          matchedPreset,
          ev.ruleset.board_width,
          BigInt(ev.suggested_match_id),
          ev.room_id,
        );
      } else {
        coordinatorSocket.send({
          type: "subscribe_room",
          room_id: ev.room_id,
          wallet: me,
        });
      }
    });

    coordinatorSocket.send(
      {
        type: "accept_queue_entry",
        entry_id: entry.entry_id,
        wallet: myWalletStr,
        display_name: player.isGuest ? `Guest ${shortPubkey(myWalletStr)}` : shortPubkey(myWalletStr),
      },
      false,
    );
  },

  leaveRandomQueue: (walletPk) => {
    clearQueueListener();
    const effectivePk = walletPk ?? getExistingGuestPublicKey();
    if (effectivePk) {
      coordinatorSocket.send(
        {
          type: "leave_queue",
          wallet: effectivePk.toBase58(),
        },
        false,
      );
    }
    set({
      inMatchmakingQueue: false,
      matchmakingPhase: "idle",
      queueStartedAtMs: null,
      queueEntryId: null,
      matchedOpponentShort: null,
      chainStatusBanner: "Left matchmaking queue.",
    });
  },

  syncOnChainMatchAccount: async (connection, matchPdaStr, viewerWallet, hintTxSig) => {
    if (syncRunning) {
      pendingSyncReq = { connection, matchPdaStr, viewerWallet, hintTxSig };
      return;
    }
    syncRunning = true;

    try {
      let currentReq: {
        connection: Connection;
        matchPdaStr: string;
        viewerWallet?: PublicKey | null;
        hintTxSig?: string;
      } | null = { connection, matchPdaStr, viewerWallet, hintTxSig };

      while (currentReq) {
        const req = currentReq;
        currentReq = null;

        const pk = new PublicKey(req.matchPdaStr);
        const info = await req.connection.getAccountInfo(pk, "confirmed");
        if (!info?.data) {
          if (pendingSyncReq) {
            currentReq = pendingSyncReq;
            pendingSyncReq = null;
          }
          continue;
        }

        const prevState = get();
        const prevDecoded =
          prevState.onchainMatchPda === req.matchPdaStr ? prevState.onchainDecoded : null;
        const decoded = decodeMatchAccount(new Uint8Array(info.data));
        let seat: 0 | 1 = prevState.localSeat;
        if (req.viewerWallet) {
          if (decoded.players[0].equals(req.viewerWallet)) seat = 0;
          else if (decoded.players[1].equals(req.viewerWallet)) seat = 1;
        }

        const role = computeRoleForSeat(decoded.engine, seat);
        const turnKey = `${req.matchPdaStr}:r${decoded.engine.round_number}:t${decoded.engine.round.turn_number}`;

        const turnAdvanced =
          Boolean(prevDecoded) &&
          (decoded.engine.round_number !== prevDecoded!.engine.round_number ||
            decoded.engine.round.turn_number !== prevDecoded!.engine.round.turn_number ||
            decoded.engine.outcome.result !== prevDecoded!.engine.outcome.result);

        // Preserve legalTargets matching the user's current queuedSteps when turn hasn't advanced!
        const effectiveSteps = turnAdvanced ? [] : prevState.queuedSteps;
        const effectiveAbility = turnAdvanced ? null : prevState.queuedAbility;
        const targets = recomputeTargets(
          decoded.engine,
          decoded.ruleset,
          role,
          effectiveSteps,
          effectiveAbility,
        );

        let replayEvents: ReplayEvent[] | null = null;
        let resolvedSig = req.hintTxSig ?? prevState.lastConfirmedTxSig;
        const replayDedupKey = `${req.matchPdaStr}:r${decoded.engine.round_number}:t${decoded.engine.round.turn_number}:${decoded.engine.outcome.result}`;
        const canAnimateThisAdvance =
          turnAdvanced && prevState.lastAnimatedTurnKey !== replayDedupKey;

        if (canAnimateThisAdvance) {
          try {
            let sigToInspect = req.hintTxSig;
            if (!sigToInspect) {
              const sigs = await req.connection.getSignaturesForAddress(
                pk,
                { limit: 3 },
                "confirmed",
              );
              sigToInspect = sigs[0]?.signature;
            }
            if (sigToInspect) {
              resolvedSig = sigToInspect;
              // Retry briefly for Devnet RPC indexing lag right after confirmation
              for (let attempt = 0; attempt < 3; attempt++) {
                const txInfo = await req.connection.getTransaction(sigToInspect, {
                  commitment: "confirmed",
                  maxSupportedTransactionVersion: 0,
                });
                const decodedEv = await decodeTurnResolvedEventFromLogs(
                  txInfo?.meta?.logMessages,
                );
                if (decodedEv && decodedEv.replayEvents.length > 0) {
                  replayEvents = decodedEv.replayEvents;
                  break;
                }
                if (attempt < 2) {
                  await new Promise((r) => setTimeout(r, 350));
                }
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
          if (req.viewerWallet) {
            void get().refreshWalletBalance(req.connection, req.viewerWallet);
          }
        } else if (decoded.lifecycle === "cancelled") {
          nextBanner = "Challenge cancelled — stake refunded with zero fee.";
        } else if (decoded.lifecycle === "closed_by_timeout") {
          nextBanner = "Match closed by deadline recovery — funds settled on-chain.";
        } else if (decoded.lifecycle === "active" && decoded.phase === "awaiting_locks") {
          const isStaleSetupErr =
            Boolean(prevState.chainStatusBanner) &&
            /cancelled or failed|Join failed|Create match failed|MatchNotOpenForJoin/i.test(
              prevState.chainStatusBanner!,
            );
          if (prevDecoded?.lifecycle === "waiting_for_opponent" || isStaleSetupErr) {
            nextBanner = `Round ${decoded.engine.round_number} live — you are the ${role.toUpperCase()}! Plot your hidden move.`;
          } else if (turnAdvanced) {
            nextBanner =
              decoded.engine.round_number === 2 && decoded.engine.round.turn_number === 1
                ? `Round 2 — Roles swapped! You are now the ${role.toUpperCase()}!`
                : `Turn ${decoded.engine.round.turn_number} live! Plot your hidden move.`;
          } else if (decoded.hasCommitted[seat] && !decoded.hasCommitted[seat === 0 ? 1 : 0]) {
            nextBanner = "Your move is locked on-chain! Waiting for opponent's lock...";
          } else if (!decoded.hasCommitted[seat] && decoded.hasCommitted[seat === 0 ? 1 : 0]) {
            nextBanner = "Opponent locked on-chain! Plot & lock your move.";
          }
        } else if (decoded.lifecycle === "active" && decoded.phase === "awaiting_reveals") {
          nextBanner = decoded.revealedPlans[seat]
            ? "Your move is revealed! Waiting for opponent to reveal..."
            : "Both locks confirmed on-chain! Auto-revealing via Session Key...";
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
            onchainMatchPda: req.matchPdaStr,
            onchainDecoded: decoded,
            localSeat: seat,
            ruleset: decoded.ruleset,
            equippedOutfit: decoded.equippedOutfits[seat],
            opponentOutfit: decoded.equippedOutfits[seat === 0 ? 1 : 0],
            localLockSubmittedKey: null,
            localRevealSubmittedKey: null,
            lastConfirmedTxSig: resolvedSig,
            lastAnimatedTurnKey: replayDedupKey,
            matchmakingPhase: "idle",
            chainStatusBanner: nextBanner,
            peerIntentStatus: null,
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
            onchainMatchPda: req.matchPdaStr,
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
            lastAnimatedTurnKey: turnAdvanced ? replayDedupKey : prevState.lastAnimatedTurnKey,
            matchmakingPhase:
              decoded.lifecycle === "active" ? "idle" : prevState.matchmakingPhase,
            chainStatusBanner: nextBanner,
            peerIntentStatus: turnAdvanced ? null : prevState.peerIntentStatus,
            queuedSteps: effectiveSteps,
            queuedAbility: effectiveAbility,
          });
        }

        // Auto-submit reveal once per turn when both commitments are locked on-chain!
        if (
          decoded.lifecycle === "active" &&
          decoded.phase === "awaiting_reveals" &&
          !decoded.revealedPlans[seat] &&
          req.viewerWallet &&
          get().localRevealSubmittedKey !== turnKey
        ) {
          const saved = await loadCommitSecret(
            req.matchPdaStr,
            decoded.engine.round_number,
            decoded.engine.round.turn_number,
            seat,
          );
          if (saved) {
            const sessionKp = await getOrCreateMatchSessionKey(
              req.viewerWallet.toBase58(),
              req.matchPdaStr,
            );
            const roomId = get().onchainRoomId || req.matchPdaStr;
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

        if (pendingSyncReq) {
          currentReq = pendingSyncReq;
          pendingSyncReq = null;
        }
      }
    } finally {
      syncRunning = false;
    }
  },

  lockTurnFallbackOnChain: async (connection, wallet) => {
    const state = get();
    const activePlayer = resolveActiveMatchSigner(
      wallet,
      state.onchainDecoded,
      state.usingGuestSigner,
    );
    if (!activePlayer || !state.onchainMatchPda || !state.onchainDecoded) return;
    const decoded = state.onchainDecoded;
    const seat = state.localSeat;
    if (
      decoded.lifecycle !== "active" ||
      decoded.phase !== "awaiting_locks" ||
      decoded.hasCommitted[seat]
    ) {
      return;
    }

    set({
      isBusyTx: true,
      chainStatusBanner: "Submitting your saved lock directly to Solana...",
    });
    try {
      const saved = await loadCommitSecret(
        state.onchainMatchPda,
        decoded.engine.round_number,
        decoded.engine.round.turn_number,
        seat,
      );
      if (!saved) {
        throw new Error("No saved move commitment found for this turn.");
      }
      const matchPda = new PublicKey(state.onchainMatchPda);
      const useSponsoredSession =
        coordinatorSocket.cosignEnabled && Boolean(coordinatorSocket.feePayerPubkey);
      const sessionKp = useSponsoredSession
        ? await getOrCreateMatchSessionKey(activePlayer.publicKey.toBase58(), state.onchainMatchPda)
        : undefined;
      const lockIx = await buildLockTurnIx({
        signer: sessionKp ? sessionKp.publicKey : activePlayer.publicKey,
        matchPda,
        seat,
        commitment: hexToBytes(saved.commitmentHex),
      });
      const { sig } = await sendSponsoredOrWalletTx(
        connection,
        activePlayer.signer,
        [lockIx],
        {
          isGuest: activePlayer.isGuest,
          preferSponsor: useSponsoredSession,
          localKeypairSigner: sessionKp,
        },
      );
      set({ lastConfirmedTxSig: sig });
      await get().syncOnChainMatchAccount(connection, state.onchainMatchPda, activePlayer.publicKey);
      set({
        chainStatusBanner:
          "Move locked directly on Solana! If opponent stalls past deadline, you can claim forfeit.",
      });
    } catch (err) {
      set({
        chainStatusBanner: `Direct lock failed: ${friendlySolanaError(err)}`,
      });
    } finally {
      set({ isBusyTx: false });
    }
  },

  revealTurnFallbackOnChain: async (connection, wallet) => {
    const state = get();
    const activePlayer = resolveActiveMatchSigner(
      wallet,
      state.onchainDecoded,
      state.usingGuestSigner,
    );
    if (!activePlayer || !state.onchainMatchPda || !state.onchainDecoded) return;
    const decoded = state.onchainDecoded;
    const seat = state.localSeat;
    if (decoded.lifecycle !== "active" || decoded.phase !== "awaiting_reveals") return;

    set({ isBusyTx: true, chainStatusBanner: "Submitting direct reveal on Solana..." });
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
      const useSponsoredSession =
        coordinatorSocket.cosignEnabled && Boolean(coordinatorSocket.feePayerPubkey);
      const sessionKp = useSponsoredSession
        ? await getOrCreateMatchSessionKey(activePlayer.publicKey.toBase58(), state.onchainMatchPda)
        : undefined;
      const ix = await buildRevealTurnIx({
        signer: sessionKp ? sessionKp.publicKey : activePlayer.publicKey,
        matchPda,
        creatorWallet: decoded.players[0],
        opponentWallet: decoded.players[1],
        treasury: decoded.treasurySnapshot,
        seat,
        plan: saved.plan,
        salt: hexToBytes(saved.saltHex),
      });
      const { sig } = await sendSponsoredOrWalletTx(
        connection,
        activePlayer.signer,
        [ix],
        {
          isGuest: activePlayer.isGuest,
          preferSponsor: useSponsoredSession,
          localKeypairSigner: sessionKp,
        },
      );
      set({ lastConfirmedTxSig: sig });
      await get().syncOnChainMatchAccount(
        connection,
        state.onchainMatchPda,
        activePlayer.publicKey,
        sig,
      );
    } catch (err) {
      set({
        chainStatusBanner: `Direct reveal failed: ${friendlySolanaError(err)}`,
      });
    } finally {
      set({ isBusyTx: false });
    }
  },

  cancelUnmatchedOnChain: async (connection, wallet) => {
    const state = get();
    const activePlayer = resolveActiveMatchSigner(
      wallet,
      state.onchainDecoded,
      state.usingGuestSigner,
    );
    if (!activePlayer || !state.onchainMatchPda) return;
    set({ isBusyTx: true, chainStatusBanner: "Cancelling unmatched challenge..." });
    try {
      const ix = await buildCancelMatchIx({
        creator: activePlayer.publicKey,
        matchPda: new PublicKey(state.onchainMatchPda),
      });
      const isFree = !state.onchainDecoded || state.onchainDecoded.wagerLamports === 0n;
      const { sig } = await sendSponsoredOrWalletTx(connection, activePlayer.signer, [ix], {
        isGuest: activePlayer.isGuest,
        preferSponsor: isFree,
      });
      set({ lastConfirmedTxSig: sig });
      if (!activePlayer.isGuest) {
        void get().refreshWalletBalance(connection, activePlayer.publicKey);
      }
      await get().syncOnChainMatchAccount(connection, state.onchainMatchPda, activePlayer.publicKey);
      set({ chainStatusBanner: "Challenge cancelled — stake refunded with zero fee." });
    } catch (err) {
      set({
        chainStatusBanner: `Cancel failed: ${friendlySolanaError(err)}`,
      });
    } finally {
      set({ isBusyTx: false });
    }
  },

  claimTimeoutOnChain: async (connection, wallet) => {
    const state = get();
    const activePlayer = resolveActiveMatchSigner(
      wallet,
      state.onchainDecoded,
      state.usingGuestSigner,
    );
    if (!activePlayer || !state.onchainMatchPda || !state.onchainDecoded) return;
    set({ isBusyTx: true, chainStatusBanner: "Claiming expired match timeout recovery..." });
    try {
      const ix = await buildClaimTimeoutIx({
        caller: activePlayer.publicKey,
        matchPda: new PublicKey(state.onchainMatchPda),
        creatorWallet: state.onchainDecoded.players[0],
        opponentWallet: state.onchainDecoded.players[1].equals(PublicKey.default)
          ? state.onchainDecoded.players[0]
          : state.onchainDecoded.players[1],
      });
      const isFree = state.onchainDecoded.wagerLamports === 0n;
      const { sig } = await sendSponsoredOrWalletTx(connection, activePlayer.signer, [ix], {
        isGuest: activePlayer.isGuest,
        preferSponsor: isFree,
      });
      set({ lastConfirmedTxSig: sig });
      if (!activePlayer.isGuest) {
        void get().refreshWalletBalance(connection, activePlayer.publicKey);
      }
      await get().syncOnChainMatchAccount(connection, state.onchainMatchPda, activePlayer.publicKey);
      set({ chainStatusBanner: "Timeout closure confirmed — funds settled under deadline rules!" });
    } catch (err) {
      set({
        chainStatusBanner: `Timeout claim failed: ${friendlySolanaError(err)}`,
      });
    } finally {
      set({ isBusyTx: false });
    }
  },
}));

export { buildBatchLockTurnsIx, buildBatchRevealTurnsIx, hexToBytes };
