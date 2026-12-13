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
  const localLockSubmittedKey = useGameStore((s) => s.localLockSubmittedKey);
  const lastConfirmedTxSig = useGameStore((s) => s.lastConfirmedTxSig);
  const isBusyTx = useGameStore((s) => s.isBusyTx);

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
  const revealTurnFallbackOnChain = useGameStore((s) => s.revealTurnFallbackOnChain);
  const cancelUnmatchedOnChain = useGameStore((s) => s.cancelUnmatchedOnChain);
  const claimTimeoutOnChain = useGameStore((s) => s.claimTimeoutOnChain);

  useEffect(() => {
    void bootEngine();
  }, [bootEngine]);

  // Load on-chain match even BEFORE wallet connects so friends & spectators immediately see board + entry terms!
  useEffect(() => {
    if (onchainMatchPda) {
      void syncOnChainMatchAccount(connection, onchainMatchPda, wallet.publicKey);
    }
  }, [connection, onchainMatchPda, syncOnChainMatchAccount, wallet.publicKey]);

  useEffect(() => {
    if (wallet.publicKey) {
      void refreshClaimedOutfit(connection, wallet.publicKey);
    }
  }, [connection, refreshClaimedOutfit, wallet.publicKey]);

  // Live 1s clock for on-chain join & turn deadline countdowns
  useEffect(() => {
    if (sessionMode !== "onchain") return;
    const id = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [sessionMode]);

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
      wallet.publicKey &&
        onchainDecoded &&
        (onchainDecoded.players[0].equals(wallet.publicKey) ||
          onchainDecoded.players[1].equals(wallet.publicKey)),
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

  // Run animated replay sequence when a turn resolves!
  useEffect(() => {
    const stage = stageInstanceRef.current;
    if (!pendingReplay || !stage || !ruleset) return;

    const afterState = pendingReplay.afterMatchState;
    const nextRole =
      afterState.round_number === 1
        ? activeSeat === 0
          ? "cat"
          : "mouse"
        : activeSeat === 0
          ? "mouse"
          : "cat";

    const afterSnap: StageSceneSnapshot = {
      round: afterState.round,
      ruleset,
      activeRole: nextRole,
      toolMode: "move",
      queuedSteps: [],
      queuedAbility: null,
      legalTargets: null,
      catOutfit,
      mouseOutfit,
      interactive: afterState.outcome.result === "in_progress",
    };

    void stage.playTurnReplay(pendingReplay.events, afterSnap).then(() => {
      finishReplayPlayback();
    });
  }, [
    activeSeat,
    catOutfit,
    finishReplayPlayback,
    mouseOutfit,
    pendingReplay,
    ruleset,
  ]);

  const anyModalOpen = showSetup || showWardrobe || showWalletModal || showRules;

  // Crisp WASD / Arrow / Space / Backspace / Enter keyboard controls!
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (anyModalOpen || !canInteract) return;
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
    undoLastStep,
    wallet,
  ]);

  const bannerText = peerIntentStatus || chainStatusBanner || plannerMessage;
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
  const showSummary =
    Boolean(isFinished && matchState && !isAnimatingReplay && summaryKey && summaryDismissedForKey !== summaryKey);

  const activeDeadline =
    sessionMode === "onchain" && onchainDecoded
      ? onchainDecoded.lifecycle === "waiting_for_opponent"
        ? onchainDecoded.joinDeadline
        : onchainDecoded.lifecycle === "active"
          ? onchainDecoded.turnDeadline
          : null
      : null;
  const deadlineSecsLeft = activeDeadline !== null ? activeDeadline - nowSec : null;
  const canClaimTimeoutNow =
    sessionMode === "onchain" &&
    isLocalParticipant &&
    activeDeadline !== null &&
    deadlineSecsLeft !== null &&
    deadlineSecsLeft < 0;

  const canRevealFallback =
    sessionMode === "onchain" &&
    isLocalParticipant &&
    onchainDecoded?.lifecycle === "active" &&
    onchainDecoded?.phase === "awaiting_reveals" &&
    !onchainDecoded.revealedPlans[localSeat];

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
            <button
              type="button"
              className="wood-chip-btn accent-amber"
              onClick={() => setShowSetup(true)}
            >
              {sessionMode === "practice_ai"
                ? `Vs Bot (${ruleset?.board_width ?? 7}×${ruleset?.board_height ?? 7})`
                : sessionMode === "pass_and_play"
                  ? "2P Hotseat"
                  : "On-Chain Solana"}{" "}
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
              {wallet.publicKey
                ? `${wallet.publicKey.toBase58().slice(0, 4)}..${wallet.publicKey.toBase58().slice(-4)}`
                : "Connect Wallet"}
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
        {sessionMode === "onchain" && onchainDecoded?.lifecycle === "waiting_for_opponent" ? (
          <div className="status-toast interactive-toast">
            <span>
              Open Challenge: <strong>{formatWagerSol(onchainDecoded.wagerLamports)}</strong> &bull;{" "}
              {onchainDecoded.ruleset.preset === "classic" ? "Classic" : "Kitchen Chaos"}{" "}
              {onchainDecoded.ruleset.board_width}×{onchainDecoded.ruleset.board_height} &bull; Fee{" "}
              {(onchainDecoded.feeBpsSnapshot / 100).toFixed(2)}%
              {deadlineSecsLeft !== null ? ` • Join: ${formatCountdown(deadlineSecsLeft)}` : ""}
            </span>
            {wallet.publicKey && onchainDecoded.players[0].equals(wallet.publicKey) ? (
              <button
                type="button"
                className="wood-chip-btn"
                disabled={isBusyTx}
                onClick={() => void cancelUnmatchedOnChain(connection, wallet)}
              >
                Cancel &amp; Refund
              </button>
            ) : !wallet.publicKey ? (
              <button
                type="button"
                className="wood-chip-btn accent-amber"
                onClick={() => setShowWalletModal(true)}
              >
                Connect Wallet to Join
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
                      .joinOnChainChallenge(connection, wallet, onchainMatchPda)
                  }
                >
                  Accept &amp; Join ({formatWagerSol(onchainDecoded.wagerLamports)})
                </button>
              )
            )}
          </div>
        ) : (
          <div className={`status-toast ${bannerText ? "is-visible" : ""}`}>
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

          {canRevealFallback && (
            <button
              type="button"
              className="ability-token selected"
              disabled={isBusyTx}
              onClick={() => void revealTurnFallbackOnChain(connection, wallet)}
              title="Submit your saved move reveal directly with your main wallet if Coordinator batching stalls"
            >
              Reveal Move (Wallet)
            </button>
          )}

          {sessionMode === "onchain" &&
            isLocalParticipant &&
            (onchainDecoded?.lifecycle === "active" ||
              onchainDecoded?.lifecycle === "waiting_for_opponent") && (
              <button
                type="button"
                className={`ability-token ${canClaimTimeoutNow ? "selected" : ""}`}
                disabled={isBusyTx}
                onClick={() => void claimTimeoutOnChain(connection, wallet)}
                title={
                  canClaimTimeoutNow
                    ? "Deadline has passed — click to recover stakes or claim forfeit!"
                    : "Available once the join or turn deadline expires"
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

      {showSetup && <MatchSetupModal onClose={() => setShowSetup(false)} />}
      {showWardrobe && <WardrobeModal onClose={() => setShowWardrobe(false)} />}
      {showWalletModal && <WalletSelectModal onClose={() => setShowWalletModal(false)} />}
      {showRules && <RulesModal onClose={() => setShowRules(false)} />}
      {showSummary && matchState && (
        <MatchSummaryModal
          sessionMode={sessionMode}
          localSeat={localSeat}
          matchState={matchState}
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
