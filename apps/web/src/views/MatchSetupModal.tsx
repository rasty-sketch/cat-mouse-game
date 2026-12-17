import { useEffect, useRef, useState } from "react";
import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useGameStore } from "../store/gameStore";
import { getExistingGuestPublicKey } from "../solana/guestWallet";

interface MatchSetupModalProps {
  onClose: () => void;
  onOpenWallet: () => void;
}

function formatWagerLabel(lamports: number): string {
  if (lamports === 0) return "Free (0 SOL)";
  const sol = lamports / LAMPORTS_PER_SOL;
  return `${sol.toFixed(4).replace(/\.?0+$/, "")} SOL`;
}

function formatWaitAgo(sinceMs: number): string {
  const secs = Math.max(0, Math.floor((Date.now() - sinceMs) / 1000));
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

export function MatchSetupModal({ onClose, onOpenWallet }: MatchSetupModalProps) {
  const { connection } = useConnection();
  const wallet = useWallet();

  const presetChoice = useGameStore((s) => s.presetChoice);
  const boardSizeChoice = useGameStore((s) => s.boardSizeChoice);
  const isBusyTx = useGameStore((s) => s.isBusyTx);
  const isAirdropping = useGameStore((s) => s.isAirdropping);
  const inMatchmakingQueue = useGameStore((s) => s.inMatchmakingQueue);
  const matchmakingPhase = useGameStore((s) => s.matchmakingPhase);
  const coordinatorConnected = useGameStore((s) => s.coordinatorConnected);
  const coordinatorCosignEnabled = useGameStore((s) => s.coordinatorCosignEnabled);
  const feePayerBalanceSol = useGameStore((s) => s.feePayerBalanceSol);
  const onlineCount = useGameStore((s) => s.onlineCount);
  const lobbyWaiting = useGameStore((s) => s.lobbyWaiting);
  const walletBalanceSol = useGameStore((s) => s.walletBalanceSol);

  const startPracticeMatch = useGameStore((s) => s.startPracticeMatch);
  const createOnChainChallenge = useGameStore((s) => s.createOnChainChallenge);
  const joinOnChainChallenge = useGameStore((s) => s.joinOnChainChallenge);
  const joinRandomQueueOnChain = useGameStore((s) => s.joinRandomQueueOnChain);
  const acceptLobbyEntryOnChain = useGameStore((s) => s.acceptLobbyEntryOnChain);
  const leaveRandomQueue = useGameStore((s) => s.leaveRandomQueue);
  const requestDevnetAirdrop = useGameStore((s) => s.requestDevnetAirdrop);

  const [preset, setPreset] = useState<"kitchen_chaos" | "classic">(presetChoice);
  const [boardSize, setBoardSize] = useState<number>(boardSizeChoice);
  const [wagerSol, setWagerSol] = useState<number>(0);
  const [joinPdaInput, setJoinPdaInput] = useState<string>("");
  const [createdInviteLink, setCreatedInviteLink] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string>("");
  const copyTimerRef = useRef<number | null>(null);

  // Auto-close modal seamlessly the moment matchmaking pairs you into a live match!
  useEffect(() => {
    if (
      matchmakingPhase === "matched_creating" ||
      matchmakingPhase === "matched_waiting_creator" ||
      matchmakingPhase === "matched_joining"
    ) {
      onClose();
    }
  }, [matchmakingPhase, onClose]);

  const activeIdentityPk = wallet.publicKey ?? getExistingGuestPublicKey();
  const myWalletShort = activeIdentityPk
    ? `${activeIdentityPk.toBase58().slice(0, 4)}..${activeIdentityPk.toBase58().slice(-4)}`
    : null;

  const handleCopyLink = async (link: string) => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    try {
      await navigator.clipboard.writeText(link);
      setCopyStatus("Copied!");
    } catch {
      setCopyStatus("Copy failed");
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyStatus("");
      copyTimerRef.current = null;
    }, 2000);
  };

  // Only warn about low Devnet SOL when player actually picks a paid wager (or if sponsorship is offline)
  const lowSol =
    wallet.publicKey !== null &&
    walletBalanceSol !== null &&
    (wagerSol > 0 ? walletBalanceSol < wagerSol + 0.005 : !coordinatorCosignEnabled && walletBalanceSol < 0.005);

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="recipe-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="match-setup-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="match-setup-title">Tabletop Match Setup</h2>
        <p className="recipe-sub">
          Free Random Matchmaking on Solana Devnet is <strong>100% gas &amp; rent sponsored</strong>{" "}
          by the Coordinator fee-payer (<strong>0 SOL needed</strong> — play instantly or with your
          wallet!). Wagered matches also use the Coordinator fee-payer for all turns so you never
          get 48 popups.
        </p>

        {/* Live Coordinator + Devnet Wallet Status Bar */}
        <div className="lobby-status-strip">
          <div className="lobby-status-pill">
            <span
              className={`live-dot ${coordinatorConnected ? "" : "is-offline"}`}
              aria-hidden="true"
            />
            <strong>
              {coordinatorConnected
                ? coordinatorCosignEnabled
                  ? `Fee-Payer Live${feePayerBalanceSol !== null ? ` (${feePayerBalanceSol.toFixed(2)}◎)` : ""} · Free Matchmaking & 0-Popup Turns`
                  : "Coordinator Connected · Matchmaking Ready"
                : "Coordinator Reconnecting..."}
            </strong>
            {coordinatorConnected && (
              <span className="lobby-meta">
                {onlineCount} online &bull; {lobbyWaiting.length} in queue
              </span>
            )}
          </div>

          {!wallet.publicKey ? (
            <button
              type="button"
              className="wood-chip-btn accent-sage"
              onClick={onOpenWallet}
            >
              Connect Wallet (Optional for Free)
            </button>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" }}>
              <span className="token-charge-pill">
                {walletBalanceSol !== null ? `${walletBalanceSol.toFixed(3)} SOL` : "Devnet"}
              </span>
              <button
                type="button"
                className={`wood-chip-btn ${lowSol ? "accent-amber" : ""}`}
                disabled={isAirdropping}
                onClick={() => wallet.publicKey && void requestDevnetAirdrop(connection, wallet.publicKey)}
              >
                {isAirdropping ? "Airdropping..." : "Get Free Devnet SOL"}
              </button>
            </div>
          )}
        </div>

        {lowSol && (
          <p className="recipe-sub" style={{ color: "#9c261b", marginBottom: "0.75rem" }}>
            Your Devnet balance is low ({walletBalanceSol?.toFixed(4)} SOL). Make sure Phantom /
            Solflare is set to <strong>Solana Devnet</strong>, click{" "}
            <strong>Get Free Devnet SOL</strong>, or use{" "}
            <a
              href="https://faucet.solana.com/"
              target="_blank"
              rel="noreferrer"
              style={{ color: "#8c2017", fontWeight: 800 }}
            >
              faucet.solana.com ↗
            </a>
            .
          </p>
        )}

        {/* Live Waiting Players Lobby — 1-Click Instant Pairing! */}
        <span className="section-label">Live Devnet Matchmaking Lobby</span>
        {lobbyWaiting.length > 0 ? (
          <div className="lobby-list">
            {lobbyWaiting.map((entry) => {
              const isSelf = myWalletShort === entry.wallet_short;
              return (
                <div key={entry.entry_id} className="lobby-row">
                  <div className="lobby-row-info">
                    <strong>
                      {entry.wallet_short} {isSelf ? "(You)" : ""}
                    </strong>
                    <span>
                      {entry.ruleset.preset === "classic" ? "Classic" : "Kitchen Chaos"}{" "}
                      {entry.ruleset.board_width}×{entry.ruleset.board_height} &bull;{" "}
                      {formatWagerLabel(entry.wager_lamports)} &bull; waiting{" "}
                      {formatWaitAgo(entry.waiting_since_ms)}
                    </span>
                  </div>
                  {isSelf ? (
                    <button
                      type="button"
                      className="wood-chip-btn"
                      onClick={() => leaveRandomQueue(activeIdentityPk)}
                    >
                      Leave Queue
                    </button>
                  ) : !wallet.publicKey && entry.wager_lamports > 0 ? (
                    <button
                      type="button"
                      className="wood-chip-btn accent-sage"
                      onClick={onOpenWallet}
                    >
                      Connect Wallet ({formatWagerLabel(entry.wager_lamports)})
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="wood-chip-btn accent-amber"
                      disabled={isBusyTx}
                      onClick={() => void acceptLobbyEntryOnChain(connection, wallet, entry)}
                    >
                      {entry.wager_lamports === 0 ? "Match Now! (Free)" : "Match Now!"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="lobby-empty-row">
            <span>
              No open players waiting right now — click <strong>Quick Match (Free)</strong> to open
              the sponsored queue (0 SOL needed, works even without a wallet!).
            </span>
            {!inMatchmakingQueue && (
              <button
                type="button"
                className="wood-chip-btn accent-sage"
                disabled={isBusyTx}
                onClick={() => {
                  setPreset("kitchen_chaos");
                  setBoardSize(7);
                  setWagerSol(0);
                  void joinRandomQueueOnChain(connection, wallet, 0, "kitchen_chaos", 7);
                }}
              >
                Quick Match (7×7 · Free · 0 SOL)
              </button>
            )}
          </div>
        )}

        <hr style={{ border: "none", borderTop: "2px dashed #bfa47b", margin: "1rem 0" }} />

        <span className="section-label">1. Ruleset Mode</span>
        <div className="choice-grid">
          <button
            type="button"
            className={`choice-card ${preset === "kitchen_chaos" ? "active" : ""}`}
            onClick={() => setPreset("kitchen_chaos")}
          >
            <strong>Kitchen Chaos (Tactical)</strong>
            <span>
              8-dir Mouse, uncapped Stay stamina bank, &amp; random 6-power Cat Kitchen Spins
              (Crate, Slipper, Rolling Pin, Butter, Snap Trap, Espresso +2)!
            </span>
          </button>
          <button
            type="button"
            className={`choice-card ${preset === "classic" ? "active" : ""}`}
            onClick={() => setPreset("classic")}
          >
            <strong>Classic (Pure Mind-Game)</strong>
            <span>
              LOI Baseline: Cat speed 1 → 2 → 3, pure simultaneous path prediction, 12 turns.
            </span>
          </button>
        </div>

        <span className="section-label">2. Board Dimensions</span>
        <div className="top-pill-strip" style={{ justifyContent: "flex-start" }}>
          {[6, 7, 8].map((sz) => (
            <button
              key={sz}
              type="button"
              className={`wood-chip-btn ${boardSize === sz ? "accent-amber" : ""}`}
              onClick={() => setBoardSize(sz)}
            >
              {sz}×{sz} Tiles {sz === 7 ? "(Standard)" : ""}
            </button>
          ))}
        </div>

        <span className="section-label">3. On-Chain Solana Devnet Match (Custom Wager / Invite)</span>
        <div className="top-pill-strip" style={{ justifyContent: "flex-start", marginBottom: "0.7rem" }}>
          {[0, 0.05, 0.1, 0.25].map((amt) => (
            <button
              key={amt}
              type="button"
              className={`wood-chip-btn ${wagerSol === amt ? "accent-amber" : ""}`}
              onClick={() => setWagerSol(amt)}
            >
              {amt === 0 ? "0 SOL (Free · Sponsored)" : `${amt} SOL Wager`}
            </button>
          ))}
        </div>

        <div className="top-pill-strip" style={{ justifyContent: "flex-start", marginBottom: "0.75rem" }}>
          {!inMatchmakingQueue ? (
            <button
              type="button"
              className="wood-chip-btn accent-sage"
              disabled={isBusyTx}
              onClick={() => {
                if (wagerSol > 0 && !wallet.publicKey) {
                  onOpenWallet();
                  return;
                }
                void joinRandomQueueOnChain(connection, wallet, wagerSol, preset, boardSize);
              }}
            >
              {wagerSol === 0 ? "Find Free Random Match (0 SOL)" : `Find ${wagerSol} SOL Match`}
            </button>
          ) : (
            <button
              type="button"
              className="wood-chip-btn"
              onClick={() => leaveRandomQueue(activeIdentityPk)}
            >
              Cancel Queue Search...
            </button>
          )}

          <button
            type="button"
            className="wood-chip-btn accent-amber"
            disabled={isBusyTx}
            onClick={async () => {
              if (wagerSol > 0 && !wallet.publicKey) {
                onOpenWallet();
                return;
              }
              const link = await createOnChainChallenge(
                connection,
                wallet,
                wagerSol,
                preset,
                boardSize,
              );
              if (link) {
                setCreatedInviteLink(link);
                void handleCopyLink(link);
              }
            }}
          >
            {wagerSol === 0 ? "Create Free Invite Link (0 SOL)" : "Create Friend Invite Link"}
          </button>
        </div>

        {createdInviteLink && (
          <div style={{ marginBottom: "0.8rem" }}>
            <span className="section-label" style={{ marginTop: 0 }}>
              Invite Link:
            </span>
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
              <input className="field-input" readOnly value={createdInviteLink} />
              <button
                type="button"
                className="wood-chip-btn accent-amber"
                onClick={() => void handleCopyLink(createdInviteLink)}
              >
                Copy
              </button>
              <span role="status" className="copy-status-text">
                {copyStatus}
              </span>
            </div>
          </div>
        )}

        <div style={{ display: "flex", gap: "0.5rem" }}>
          <input
            className="field-input"
            placeholder="Paste Friend Invite URL or Challenge Match PDA..."
            value={joinPdaInput}
            onChange={(e) => setJoinPdaInput(e.target.value)}
          />
          <button
            type="button"
            className="wood-chip-btn accent-amber"
            disabled={!joinPdaInput.trim() || isBusyTx}
            onClick={async () => {
              await joinOnChainChallenge(connection, wallet, joinPdaInput.trim());
              onClose();
            }}
          >
            Join Match
          </button>
        </div>

        <hr style={{ border: "none", borderTop: "2px dashed #bfa47b", margin: "1rem 0" }} />

        <span className="section-label">4. Instant Off-Chain Play (No Wallet Required)</span>
        <div className="top-pill-strip" style={{ justifyContent: "flex-start" }}>
          <button
            type="button"
            className="wood-chip-btn accent-sage"
            onClick={() => {
              startPracticeMatch("practice_ai", preset, boardSize);
              onClose();
            }}
          >
            Play vs Tactical Kitchen Bot
          </button>
          <button
            type="button"
            className="wood-chip-btn"
            onClick={() => {
              startPracticeMatch("pass_and_play", preset, boardSize);
              onClose();
            }}
          >
            2-Player Pass &amp; Play (Same Screen)
          </button>
        </div>

        <div className="modal-actions">
          <button type="button" className="wood-chip-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
