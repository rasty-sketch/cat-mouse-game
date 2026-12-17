import { useEffect, useRef, useState } from "react";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import {
  CAT_ABILITY_CATALOG,
  getAbilityCharges,
  getNextSpinTurn,
} from "./engine/abilityCatalog";
import { kitchenAudio } from "./audio/kitchenAudio";
import { KitchenStage, type StageSceneSnapshot } from "./stage/KitchenStage";
import { useGameStore } from "./store/gameStore";
import { useCoordinatorBatchRelay } from "./solana/useCoordinatorBatchRelay";
import { getExistingGuestPublicKey, resolveActiveMatchSigner } from "./solana/guestWallet";
import { MatchSetupModal } from "./views/MatchSetupModal";
import { MatchSummaryModal } from "./views/MatchSummaryModal";
import { RulesModal } from "./views/RulesModal";
import { WalletSelectModal } from "./views/WalletSelectModal";
import { WardrobeModal } from "./views/WardrobeModal";

function formatCountdown(secondsRemaining: number): string {
  if (secondsRemaining <= 0) return "EXPIRED";
  const mins = Math.floor(secondsRemaining / 60);
  const secs = secondsRemaining % 60;
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, "0")}s` : `${secs}s`;
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatWagerSol(lamports: bigint): string {
  if (lamports === 0n) return "0 SOL (Friendly)";
  const sol = Number(lamports) / LAMPORTS_PER_SOL;
  return `${sol.toFixed(4).replace(/\.?0+$/, "")} SOL`;
}

export function App() {
  const { connection } = useConnection();
  const wallet = useWallet();
  useCoordinatorBatchRelay(connection, wallet);

  const stageHostRef = useRef<HTMLDivElement | null>(null);
  const stageInstanceRef = useRef<KitchenStage | null>(null);

  const [showSetup, setShowSetup] = useState(false);
  const [showWardrobe, setShowWardrobe] = useState(false);
  const [showWalletModal, setShowWalletModal] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [summaryDismissedForKey, setSummaryDismissedForKey] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [inviteCopyFeedback, setInviteCopyFeedback] = useState<string>("");
  const copyTimerRef = useRef<number | null>(null);

  const wasmReady = useGameStore((s) => s.wasmReady);
  const sessionMode = useGameStore((s) => s.sessionMode);
  const ruleset = useGameStore((s) => s.ruleset);
  const matchState = useGameStore((s) => s.matchState);
  const localSeat = useGameStore((s) => s.localSeat);
  const hotseatActiveSeat = useGameStore((s) => s.hotseatActiveSeat);
  const equippedOutfit = useGameStore((s) => s.equippedOutfit);
  const opponentOutfit = useGameStore((s) => s.opponentOutfit);
  const toolMode = useGameStore((s) => s.toolMode);
  const queuedSteps = useGameStore((s) => s.queuedSteps);
  const queuedAbility = useGameStore((s) => s.queuedAbility);
  const legalTargets = useGameStore((s) => s.legalTargets);
  const plannerMessage = useGameStore((s) => s.plannerMessage);
  const chainStatusBanner = useGameStore((s) => s.chainStatusBanner);
  const peerIntentStatus = useGameStore((s) => s.peerIntentStatus);
  const isAnimatingReplay = useGameStore((s) => s.isAnimatingReplay);
  const pendingReplay = useGameStore((s) => s.pendingReplay);
  const onchainDecoded = useGameStore((s) => s.onchainDecoded);
  const onchainMatchPda = useGameStore((s) => s.onchainMatchPda);
  const onchainRoomId = useGameStore((s) => s.onchainRoomId);
  const localLockSubmittedKey = useGameStore((s) => s.localLockSubmittedKey);
  const lastConfirmedTxSig = useGameStore((s) => s.lastConfirmedTxSig);
  const isBusyTx = useGameStore((s) => s.isBusyTx);
  const coordinatorConnected = useGameStore((s) => s.coordinatorConnected);
  const coordinatorCosignEnabled = useGameStore((s) => s.coordinatorCosignEnabled);
  const usingGuestSigner = useGameStore((s) => s.usingGuestSigner);
  const onlineCount = useGameStore((s) => s.onlineCount);
  const lobbyWaiting = useGameStore((s) => s.lobbyWaiting);
  const inMatchmakingQueue = useGameStore((s) => s.inMatchmakingQueue);
  const queueStartedAtMs = useGameStore((s) => s.queueStartedAtMs);
  const matchmakingPhase = useGameStore((s) => s.matchmakingPhase);
  const matchedOpponentShort = useGameStore((s) => s.matchedOpponentShort);
  const walletBalanceSol = useGameStore((s) => s.walletBalanceSol);

  const bootEngine = useGameStore((s) => s.bootEngine);
  const queueDirection = useGameStore((s) => s.queueDirection);
  const queueStay = useGameStore((s) => s.queueStay);
  const undoLastStep = useGameStore((s) => s.undoLastStep);
  const setToolMode = useGameStore((s) => s.setToolMode);
  const toggleEspressoDash = useGameStore((s) => s.toggleEspressoDash);
  const lockTurnAction = useGameStore((s) => s.lockTurnAction);
  const finishReplayPlayback = useGameStore((s) => s.finishReplayPlayback);
  const startPracticeMatch = useGameStore((s) => s.startPracticeMatch);
  const refreshClaimedOutfit = useGameStore((s) => s.refreshClaimedOutfit);
  const syncOnChainMatchAccount = useGameStore((s) => s.syncOnChainMatchAccount);
  const lockTurnFallbackOnChain = useGameStore((s) => s.lockTurnFallbackOnChain);
  const revealTurnFallbackOnChain = useGameStore((s) => s.revealTurnFallbackOnChain);
  const cancelUnmatchedOnChain = useGameStore((s) => s.cancelUnmatchedOnChain);
  const claimTimeoutOnChain = useGameStore((s) => s.claimTimeoutOnChain);
  const joinRandomQueueOnChain = useGameStore((s) => s.joinRandomQueueOnChain);
  const leaveRandomQueue = useGameStore((s) => s.leaveRandomQueue);

  const effectivePlayer = resolveActiveMatchSigner(wallet, onchainDecoded, usingGuestSigner);
  const effectivePubkey = effectivePlayer?.publicKey ?? wallet.publicKey ?? getExistingGuestPublicKey();

  useEffect(() => {
    void bootEngine();
  }, [bootEngine]);

  // Load on-chain match even BEFORE wallet connects so friends & spectators immediately see board + entry terms!
  useEffect(() => {
    if (onchainMatchPda) {
      void syncOnChainMatchAccount(connection, onchainMatchPda, effectivePubkey);
    }
  }, [connection, effectivePubkey, onchainMatchPda, syncOnChainMatchAccount]);

  // Refresh claimed NFT & Devnet SOL balance on wallet change (and clear stale state on disconnect/switch!)
  useEffect(() => {
    void refreshClaimedOutfit(connection, wallet.publicKey ?? null);
  }, [connection, refreshClaimedOutfit, wallet.publicKey]);

  // Live 1s clock for on-chain join/turn deadlines & matchmaking search timer
  useEffect(() => {
    if (sessionMode !== "onchain" && !inMatchmakingQueue) return;
    setNowSec(Math.floor(Date.now() / 1000));
    const id = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [sessionMode, inMatchmakingQueue]);

  // Mount HiDPI 2D Kitchen Tabletop Stage synchronously
  useEffect(() => {
    const el = stageHostRef.current;
    if (!el) return;
    const stage = new KitchenStage((coord) => {
      useGameStore.getState().handleTileTap(coord);
    });
    stageInstanceRef.current = stage;
    stage.mount(el);
    return () => {
      stage.destroy();
      stageInstanceRef.current = null;
    };
  }, []);

  const activeSeat = sessionMode === "pass_and_play" ? hotseatActiveSeat : localSeat;
  const activeRole =
    matchState
      ? matchState.round_number === 1
        ? activeSeat === 0
          ? "cat"
          : "mouse"
        : activeSeat === 0
          ? "mouse"
          : "cat"
      : "cat";

  const catOutfit =
    matchState?.round_number === 1
      ? localSeat === 0
        ? equippedOutfit
        : opponentOutfit
      : localSeat === 1
        ? equippedOutfit
        : opponentOutfit;

  const mouseOutfit =
    matchState?.round_number === 1
      ? localSeat === 1
        ? equippedOutfit
        : opponentOutfit
      : localSeat === 0
        ? equippedOutfit
        : opponentOutfit;

  const currentTurnKey =
    onchainMatchPda && matchState
      ? `${onchainMatchPda}:r${matchState.round_number}:t${matchState.round.turn_number}`
      : null;

  const isLocalParticipant =
    sessionMode !== "onchain" ||
    Boolean(
      effectivePubkey &&
        onchainDecoded &&
        (onchainDecoded.players[0].equals(effectivePubkey) ||
          onchainDecoded.players[1].equals(effectivePubkey)),
    );

  const canInteract =
    Boolean(matchState && ruleset) &&
    matchState!.outcome.result === "in_progress" &&
    !isAnimatingReplay &&
    (sessionMode !== "onchain" ||
      (isLocalParticipant &&
        onchainDecoded?.lifecycle === "active" &&
        onchainDecoded?.phase === "awaiting_locks" &&
        !onchainDecoded.hasCommitted[localSeat] &&
        localLockSubmittedKey !== currentTurnKey));

  // Keep 2D Canvas scene synced with store state
  useEffect(() => {
    const stage = stageInstanceRef.current;
    if (!stage || !matchState || !ruleset || isAnimatingReplay) return;
    const snap: StageSceneSnapshot = {
      round: matchState.round,
      ruleset,
      activeRole,
      toolMode,
      queuedSteps,
      queuedAbility,
      legalTargets,
      catOutfit,
      mouseOutfit,
      interactive: canInteract,
    };
    stage.updateScene(snap);
  }, [
    activeRole,
    canInteract,
    catOutfit,
    isAnimatingReplay,
    legalTargets,
    matchState,
    mouseOutfit,
    queuedAbility,
    queuedSteps,
    ruleset,
    toolMode,
  ]);

  // Refs prevent cosmetic outfit updates from re-running an active replay animation!
  const replayMetaRef = useRef({ localSeat, equippedOutfit, opponentOutfit, sessionMode });
  replayMetaRef.current = { localSeat, equippedOutfit, opponentOutfit, sessionMode };

  // Run animated replay sequence when a turn resolves!
  useEffect(() => {
    const stage = stageInstanceRef.current;
    if (!pendingReplay || !stage || !ruleset) return;

    const afterState = pendingReplay.afterMatchState;
    const meta = replayMetaRef.current;
    const nextSeat = meta.sessionMode === "pass_and_play" ? 0 : meta.localSeat;
    const nextRole =
      afterState.round_number === 1
        ? nextSeat === 0
          ? "cat"
          : "mouse"
        : nextSeat === 0
          ? "mouse"
          : "cat";

    // Compute post-replay outfits from afterState.round_number so Round 1 -> Round 2 never flickers!
    const nextCatOutfit =
      afterState.round_number === 1
        ? meta.localSeat === 0
          ? meta.equippedOutfit
          : meta.opponentOutfit
        : meta.localSeat === 1
          ? meta.equippedOutfit
          : meta.opponentOutfit;
    const nextMouseOutfit =
      afterState.round_number === 1
        ? meta.localSeat === 1
          ? meta.equippedOutfit
          : meta.opponentOutfit
        : meta.localSeat === 0
          ? meta.equippedOutfit
          : meta.opponentOutfit;

    const afterSnap: StageSceneSnapshot = {
      round: afterState.round,
      ruleset,
      activeRole: nextRole,
      toolMode: "move",
      queuedSteps: [],
      queuedAbility: null,
      legalTargets: null,
      catOutfit: nextCatOutfit,
      mouseOutfit: nextMouseOutfit,
      interactive: afterState.outcome.result === "in_progress",
    };

    void stage.playTurnReplay(pendingReplay.events, afterSnap).then(() => {
      finishReplayPlayback();
    });
  }, [finishReplayPlayback, pendingReplay, ruleset]);

  const anyModalOpen = showSetup || showWardrobe || showWalletModal || showRules;

  // Esc dismisses open modals or cancels active ability targeting mode; WASD/Arrows plot moves
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (showWalletModal) {
          setShowWalletModal(false);
          return;
        }
        if (showWardrobe) {
          setShowWardrobe(false);
          return;
        }
        if (showRules) {
          setShowRules(false);
          return;
        }
        if (showSetup) {
          setShowSetup(false);
          return;
        }
        if (toolMode !== "move") {
          setToolMode("move");
          return;
        }
      }

      if (anyModalOpen || !canInteract) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }

      if (e.key === "ArrowUp" || e.key === "w" || e.key === "W") {
        e.preventDefault();
        queueDirection("up");
      } else if (e.key === "ArrowDown" || e.key === "s" || e.key === "S") {
        e.preventDefault();
        queueDirection("down");
      } else if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") {
        e.preventDefault();
        queueDirection("left");
      } else if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") {
        e.preventDefault();
        queueDirection("right");
      } else if (
        activeRole === "mouse" &&
        ruleset?.mouse_diagonal_movement &&
        (e.key === "q" || e.key === "Q")
      ) {
        e.preventDefault();
        queueDirection("up_left");
      } else if (
        activeRole === "mouse" &&
        ruleset?.mouse_diagonal_movement &&
        (e.key === "e" || e.key === "E")
      ) {
        e.preventDefault();
        queueDirection("up_right");
      } else if (
        activeRole === "mouse" &&
        ruleset?.mouse_diagonal_movement &&
        (e.key === "z" || e.key === "Z")
      ) {
        e.preventDefault();
        queueDirection("down_left");
      } else if (
        activeRole === "mouse" &&
        ruleset?.mouse_diagonal_movement &&
        (e.key === "c" || e.key === "C")
      ) {
        e.preventDefault();
        queueDirection("down_right");
      } else if (e.key === " ") {
        e.preventDefault();
        queueStay();
      } else if (e.key === "Backspace") {
        e.preventDefault();
        undoLastStep();
      } else if (e.key === "Enter") {
        e.preventDefault();
        void lockTurnAction(connection, wallet);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeRole,
    anyModalOpen,
    canInteract,
    connection,
    lockTurnAction,
    queueDirection,
    queueStay,
    ruleset?.mouse_diagonal_movement,
    setToolMode,
    showRules,
    showSetup,
    showWalletModal,
    showWardrobe,
    toolMode,
    undoLastStep,
    wallet,
  ]);

  const bannerText = plannerMessage || peerIntentStatus || chainStatusBanner;
  const roundNum = matchState?.round_number ?? 1;
  const turnNum = matchState?.round.turn_number ?? 1;
  const maxTurns = ruleset?.max_turns ?? 12;
  const catSpeed = matchState?.round.cat_speed ?? 1;
  const espressoExtra =
    activeRole === "cat" && queuedAbility?.kind === "espresso_dash"
      ? (ruleset?.espresso_bonus_steps ?? 0)
      : 0;
  const catEffectiveSteps = catSpeed + espressoExtra;
  const mouseBank = matchState?.round.mouse_bonus_moves ?? 0;
  const mouseMoves = 1 + mouseBank;
  const nextSpinTurn = ruleset
    ? getNextSpinTurn(
        turnNum,
        maxTurns,
        ruleset.spin_interval_turns,
        ruleset.spin_before_final_turn,
      )
    : null;

  const isOnchainTerminal =
    sessionMode === "onchain" &&
    onchainDecoded !== null &&
    (onchainDecoded.lifecycle === "settled" ||
      onchainDecoded.lifecycle === "cancelled" ||
      onchainDecoded.lifecycle === "closed_by_timeout");
  const isFinished =
    Boolean(matchState && matchState.outcome.result !== "in_progress") || isOnchainTerminal;

  const summaryKey = isFinished
    ? `${sessionMode}:${onchainMatchPda ?? "local"}:${onchainDecoded?.lifecycle ?? "done"}:${matchState?.cat_scores_by_seat.join("-") ?? ""}`
    : null;
  const showSummary = Boolean(
    isFinished && matchState && !isAnimatingReplay && summaryKey && summaryDismissedForKey !== summaryKey,
  );

  const activeDeadline =
    sessionMode === "onchain" && onchainDecoded
      ? onchainDecoded.lifecycle === "waiting_for_opponent"
        ? onchainDecoded.joinDeadline
        : onchainDecoded.lifecycle === "active"
          ? onchainDecoded.turnDeadline
          : null
      : null;
  const deadlineSecsLeft = activeDeadline !== null ? activeDeadline - nowSec : null;
  // 2s grace buffer prevents premature clicks from failing due to Solana Devnet clock skew
  const canClaimTimeoutNow =
    sessionMode === "onchain" &&
    isLocalParticipant &&
    activeDeadline !== null &&
    deadlineSecsLeft !== null &&
    deadlineSecsLeft <= -2;

  // Escape hatch: if you locked off-chain via Coordinator, opponent is stalling, or fee-payer went dry
  const canDirectLockFallback =
    sessionMode === "onchain" &&
    isLocalParticipant &&
    onchainDecoded?.lifecycle === "active" &&
    onchainDecoded?.phase === "awaiting_locks" &&
    !onchainDecoded.hasCommitted[localSeat] &&
    localLockSubmittedKey === currentTurnKey &&
    (!coordinatorCosignEnabled || (deadlineSecsLeft !== null && deadlineSecsLeft <= 25));

  const canRevealFallback =
    sessionMode === "onchain" &&
    isLocalParticipant &&
    onchainDecoded?.lifecycle === "active" &&
    onchainDecoded?.phase === "awaiting_reveals" &&
    !onchainDecoded.revealedPlans[localSeat];

  const otherWaitingCount = lobbyWaiting.filter(
    (entry) =>
      !effectivePubkey ||
      !effectivePubkey.toBase58().startsWith(entry.wallet_short.slice(0, 4)),
  ).length;

  const handleCopyInviteLink = async () => {
    if (!onchainMatchPda) return;
    const room = onchainRoomId || onchainMatchPda;
    const url = `${window.location.origin}${window.location.pathname}?match=${onchainMatchPda}&room=${room}`;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    try {
      await navigator.clipboard.writeText(url);
      setInviteCopyFeedback("Copied!");
    } catch {
      setInviteCopyFeedback("Copy failed");
    }
    copyTimerRef.current = window.setTimeout(() => {
      setInviteCopyFeedback("");
      copyTimerRef.current = null;
    }, 2200);
  };

  const handleRematch = () => {
    setSummaryDismissedForKey(summaryKey);
    if (sessionMode === "onchain") {
      setShowSetup(true);
    } else {
      startPracticeMatch(
        sessionMode,
        ruleset?.preset === "classic" ? "classic" : "kitchen_chaos",
        ruleset?.board_width ?? 7,
      );
    }
  };

  const walletLabel = wallet.publicKey
    ? `${wallet.publicKey.toBase58().slice(0, 4)}..${wallet.publicKey.toBase58().slice(-4)}${
        walletBalanceSol !== null ? ` (${walletBalanceSol.toFixed(2)}◎)` : ""
      }`
    : effectivePlayer?.isGuest || usingGuestSigner
      ? "Guest (0◎ Free) · Wallet"
      : "Connect Wallet";

  return (
    <div className="tabletop-shell">
      {/* Riveted Parchment Header Plaques + Hand-Lettered Logo */}
      <header className="hud-top-bar">
        <div className="parchment-plaque">
          <span className="plaque-headline">
            ROUND {roundNum} &bull; TURN {turnNum}/{maxTurns}
          </span>
          <span className="plaque-sub">
            YOU ARE THE {activeRole.toUpperCase()} &bull; SCORES:{" "}
            {matchState
              ? `${matchState.cat_scores_by_seat[0] || "–"} vs ${matchState.cat_scores_by_seat[1] || "–"}`
              : "–"}
          </span>
        </div>

        <div className="title-cluster">
          <h1 className="game-logo">Cat &amp; Mouse</h1>
          <div className="top-pill-strip">
            {sessionMode !== "onchain" && !inMatchmakingQueue && (
              <button
                type="button"
                className="wood-chip-btn accent-sage"
                disabled={isBusyTx}
                title="Instant Free Random Match on Solana Devnet — Coordinator fee-payer sponsors rent & gas (0 SOL needed!)"
                onClick={() =>
                  void joinRandomQueueOnChain(connection, wallet, 0, "kitchen_chaos", 7)
                }
              >
                {coordinatorConnected && <span className="live-dot" aria-hidden="true" />}
                Quick Match (Free · 0◎)
              </button>
            )}
            <button
              type="button"
              className="wood-chip-btn accent-amber"
              onClick={() => setShowSetup(true)}
            >
              {sessionMode === "practice_ai"
                ? `Lobby / Mode`
                : sessionMode === "pass_and_play"
                  ? "2P Hotseat"
                  : "On-Chain Devnet"}
              {coordinatorConnected && otherWaitingCount > 0
                ? ` (${otherWaitingCount} waiting!)`
                : coordinatorConnected && onlineCount > 0
                  ? ` (${onlineCount} online)`
                  : ""}{" "}
              ▾
            </button>
            <button
              type="button"
              className="wood-chip-btn"
              onClick={() => setShowWardrobe(true)}
            >
              Wardrobe
            </button>
            <button
              type="button"
              className="wood-chip-btn"
              onClick={() => setShowRules(true)}
            >
              Rules
            </button>
            <button
              type="button"
              className="wood-chip-btn accent-sage"
              onClick={() => setShowWalletModal(true)}
            >
              {walletLabel}
            </button>
            <button
              type="button"
              className="wood-chip-btn"
              onClick={() => {
                kitchenAudio.muted = !muted;
                setMuted(!muted);
              }}
            >
              {muted ? "Muted" : "SFX On"}
            </button>
          </div>
        </div>

        <div className="parchment-plaque align-right">
          <span className="plaque-headline">
            CAT SPEED: {catSpeed}
            {espressoExtra > 0 ? ` (+${espressoExtra})` : ""}
          </span>
          <span className="plaque-sub">
            MOUSE BANK: +{mouseBank} ({mouseMoves} MAX)
            {deadlineSecsLeft !== null
              ? ` • TIMER: ${formatCountdown(deadlineSecsLeft)}`
              : nextSpinTurn
                ? ` • SPIN @ T${nextSpinTurn}`
                : ""}
          </span>
        </div>
      </header>

      {/* Dedicated Center Arena — Floating Toast Overlays Never Shift Board Height! */}
      <main className="board-arena">
        {inMatchmakingQueue ? (
          <div className="status-toast interactive-toast" role="status" aria-live="polite">
            <span>
              <span className="live-dot" aria-hidden="true" />
              <strong>Searching Devnet Lobby</strong>{" "}
              {queueStartedAtMs ? `(${formatElapsed(Date.now() - queueStartedAtMs)})` : ""} — keep
              practicing while we match you!
            </span>
            <button
              type="button"
              className="wood-chip-btn"
              onClick={() => leaveRandomQueue(effectivePubkey)}
            >
              Cancel Queue
            </button>
          </div>
        ) : matchmakingPhase === "matched_creating" ||
          matchmakingPhase === "matched_waiting_creator" ||
          matchmakingPhase === "matched_joining" ? (
          <div className="status-toast interactive-toast" role="status" aria-live="polite">
            <span>
              <span className="live-dot" aria-hidden="true" />
              {matchmakingPhase === "matched_creating"
                ? `Matched with ${matchedOpponentShort ?? "opponent"}! Approve 1 wallet signature to open match...`
                : matchmakingPhase === "matched_waiting_creator"
                  ? `Matched with ${matchedOpponentShort ?? "opponent"}! Waiting for creator to open match on Solana...`
                  : `Match ready! Approve 1 wallet signature to join & play...`}
            </span>
            <button
              type="button"
              className="wood-chip-btn"
              onClick={() => startPracticeMatch("practice_ai", "kitchen_chaos", 7)}
            >
              Cancel
            </button>
          </div>
        ) : sessionMode === "onchain" && onchainDecoded?.lifecycle === "waiting_for_opponent" ? (
          <div className="status-toast interactive-toast" role="status" aria-live="polite">
            <span>
              Open Challenge: <strong>{formatWagerSol(onchainDecoded.wagerLamports)}</strong> &bull;{" "}
              {onchainDecoded.ruleset.preset === "classic" ? "Classic" : "Kitchen Chaos"}{" "}
              {onchainDecoded.ruleset.board_width}×{onchainDecoded.ruleset.board_height} &bull; Fee{" "}
              {(onchainDecoded.feeBpsSnapshot / 100).toFixed(2)}%
              {deadlineSecsLeft !== null ? ` • Join: ${formatCountdown(deadlineSecsLeft)}` : ""}
            </span>
            {effectivePubkey && onchainDecoded.players[0].equals(effectivePubkey) ? (
              <>
                <button
                  type="button"
                  className="wood-chip-btn accent-amber"
                  onClick={() => void handleCopyInviteLink()}
                >
                  {inviteCopyFeedback || "Copy Invite Link"}
                </button>
                <button
                  type="button"
                  className="wood-chip-btn"
                  disabled={isBusyTx}
                  onClick={() => void cancelUnmatchedOnChain(connection, wallet)}
                >
                  Cancel &amp; Refund
                </button>
              </>
            ) : !wallet.publicKey && onchainDecoded.wagerLamports > 0n ? (
              <button
                type="button"
                className="wood-chip-btn accent-amber"
                onClick={() => setShowWalletModal(true)}
              >
                Connect Wallet to Join ({formatWagerSol(onchainDecoded.wagerLamports)})
              </button>
            ) : (
              onchainMatchPda && (
                <button
                  type="button"
                  className="wood-chip-btn accent-amber"
                  disabled={isBusyTx}
                  onClick={() =>
                    void useGameStore
                      .getState()
                      .joinOnChainChallenge(
                        connection,
                        wallet,
                        onchainMatchPda,
                        onchainRoomId ?? undefined,
                      )
                  }
                >
                  Accept &amp; Join (
                  {onchainDecoded.wagerLamports === 0n
                    ? "Free · 0 SOL"
                    : formatWagerSol(onchainDecoded.wagerLamports)}
                  )
                </button>
              )
            )}
          </div>
        ) : (
          <div
            className={`status-toast ${bannerText ? "is-visible" : ""}`}
            role="status"
            aria-live="polite"
          >
            {bannerText ?? ""}
          </div>
        )}
        <div className="stage-canvas-host" ref={stageHostRef} />
      </main>

      {/* Bottom Tabletop Controls: Ability Tokens + Carved Red LOCK MOVE Button */}
      <footer className="hud-bottom-dock">
        <div className="ability-tray">
          <button
            type="button"
            className={`ability-token ${toolMode === "move" ? "selected" : ""}`}
            disabled={!canInteract}
            onClick={() => setToolMode("move")}
          >
            <span>Plot Steps</span>
            <span className="token-charge-pill">
              {queuedSteps.includes("stay")
                ? "HOLD"
                : `${queuedSteps.length}/${activeRole === "cat" ? catEffectiveSteps : mouseMoves}`}
            </span>
          </button>

          <button
            type="button"
            className={`ability-token ${queuedSteps.includes("stay") ? "selected" : ""}`}
            disabled={!canInteract}
            onClick={() => queueStay()}
          >
            <span>
              {activeRole === "mouse" && ruleset?.mouse_stay_stamina
                ? "Stay (+1 Bank)"
                : "Stay Put"}
            </span>
          </button>

          {activeRole === "cat" &&
            ruleset &&
            matchState &&
            ruleset.spin_interval_turns > 0 &&
            (() => {
              const ownedAbilities = CAT_ABILITY_CATALOG.filter(
                (ab) => getAbilityCharges(matchState.round.cat_abilities, ab.kind) > 0,
              );
              return (
                <>
                  {ownedAbilities.map((ab) => {
                    const charges = getAbilityCharges(
                      matchState.round.cat_abilities,
                      ab.kind,
                    );
                    const isQueued =
                      (ab.kind === "cheese_crate" && queuedAbility?.kind === "place_wall") ||
                      (ab.kind === "shoe_snipe" && queuedAbility?.kind === "shoe_snipe") ||
                      (ab.kind === "rolling_pin" && queuedAbility?.kind === "rolling_pin") ||
                      (ab.kind === "butter_slick" && queuedAbility?.kind === "butter_slick") ||
                      (ab.kind === "mouse_trap" && queuedAbility?.kind === "place_trap") ||
                      (ab.kind === "espresso_dash" && queuedAbility?.kind === "espresso_dash");
                    const isToolActive = ab.targetType !== "self_buff" && toolMode === ab.kind;
                    return (
                      <button
                        key={ab.kind}
                        type="button"
                        title={ab.shortHint}
                        className={`ability-token ${isToolActive || isQueued ? "selected" : ""}`}
                        disabled={!canInteract || charges === 0}
                        onClick={() => {
                          if (ab.kind === "espresso_dash") {
                            toggleEspressoDash();
                          } else {
                            setToolMode(toolMode === ab.kind ? "move" : ab.kind);
                          }
                        }}
                      >
                        <span>{ab.label}</span>
                        <span className="token-charge-pill">{charges}x</span>
                      </button>
                    );
                  })}
                  {ownedAbilities.length === 0 && nextSpinTurn !== null && (
                    <button
                      type="button"
                      className="ability-token"
                      disabled
                      title="Cat earns a random Kitchen Power every 3 turns & right before the final turn!"
                    >
                      <span>Kitchen Spin</span>
                      <span className="token-charge-pill">T{nextSpinTurn}</span>
                    </button>
                  )}
                </>
              );
            })()}
        </div>

        <div className="lock-housing-tab">
          {!isFinished ? (
            <button
              type="button"
              className="lock-move-btn"
              disabled={!wasmReady || !canInteract || isBusyTx}
              onClick={() => void lockTurnAction(connection, wallet)}
            >
              {isAnimatingReplay
                ? "RESOLVING..."
                : isBusyTx
                  ? "SIGNING..."
                  : localLockSubmittedKey === currentTurnKey && sessionMode === "onchain"
                    ? "LOCKED..."
                    : "LOCK MOVE"}
            </button>
          ) : (
            <button type="button" className="lock-move-btn" onClick={handleRematch}>
              REMATCH!
            </button>
          )}
        </div>

        <div className="ability-tray right-tray">
          <button
            type="button"
            className="ability-token"
            disabled={!canInteract || (queuedSteps.length === 0 && !queuedAbility)}
            onClick={() => undoLastStep()}
          >
            Undo
          </button>

          {canDirectLockFallback && (
            <button
              type="button"
              className="ability-token selected"
              disabled={isBusyTx}
              onClick={() => void lockTurnFallbackOnChain(connection, wallet)}
              title="Opponent is taking long — lock directly on Solana now so you can claim forfeit if they miss the deadline"
            >
              Lock On-Chain
            </button>
          )}

          {canRevealFallback && (
            <button
              type="button"
              className="ability-token selected"
              disabled={isBusyTx}
              onClick={() => void revealTurnFallbackOnChain(connection, wallet)}
              title="Submit your saved move reveal directly on Solana if Coordinator batching stalls"
            >
              Reveal Move
            </button>
          )}

          {sessionMode === "onchain" &&
            isLocalParticipant &&
            (onchainDecoded?.lifecycle === "active" ||
              onchainDecoded?.lifecycle === "waiting_for_opponent") && (
              <button
                type="button"
                className={`ability-token ${canClaimTimeoutNow ? "selected" : ""}`}
                disabled={isBusyTx || !canClaimTimeoutNow}
                onClick={() => void claimTimeoutOnChain(connection, wallet)}
                title={
                  canClaimTimeoutNow
                    ? "Deadline has passed — click to recover stakes or claim forfeit!"
                    : "Unlocks automatically once the join or turn countdown expires"
                }
              >
                {canClaimTimeoutNow ? "Claim Timeout!" : "Claim Timeout"}
              </button>
            )}

          {isFinished && (
            <button
              type="button"
              className="ability-token"
              onClick={() => setSummaryDismissedForKey(null)}
            >
              Summary
            </button>
          )}
        </div>
      </footer>

      {showSetup && (
        <MatchSetupModal
          onClose={() => setShowSetup(false)}
          onOpenWallet={() => {
            setShowSetup(false);
            setShowWalletModal(true);
          }}
        />
      )}
      {showWardrobe && (
        <WardrobeModal
          onClose={() => setShowWardrobe(false)}
          onOpenWallet={() => {
            setShowWardrobe(false);
            setShowWalletModal(true);
          }}
        />
      )}
      {showWalletModal && <WalletSelectModal onClose={() => setShowWalletModal(false)} />}
      {showRules && <RulesModal onClose={() => setShowRules(false)} />}
      {showSummary && matchState && (
        <MatchSummaryModal
          sessionMode={sessionMode}
          localSeat={localSeat}
          matchState={matchState}
          ruleset={ruleset}
          onchainDecoded={onchainDecoded}
          onchainMatchPda={onchainMatchPda}
          lastConfirmedTxSig={lastConfirmedTxSig}
          onRematch={handleRematch}
          onClose={() => setSummaryDismissedForKey(summaryKey)}
        />
      )}
    </div>
  );
}
