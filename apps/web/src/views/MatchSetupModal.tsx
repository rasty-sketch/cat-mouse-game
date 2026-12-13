import { useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useGameStore } from "../store/gameStore";

interface MatchSetupModalProps {
  onClose: () => void;
}

export function MatchSetupModal({ onClose }: MatchSetupModalProps) {
  const { connection } = useConnection();
  const wallet = useWallet();

  const presetChoice = useGameStore((s) => s.presetChoice);
  const boardSizeChoice = useGameStore((s) => s.boardSizeChoice);
  const isBusyTx = useGameStore((s) => s.isBusyTx);
  const inMatchmakingQueue = useGameStore((s) => s.inMatchmakingQueue);
  const startPracticeMatch = useGameStore((s) => s.startPracticeMatch);
  const createOnChainChallenge = useGameStore((s) => s.createOnChainChallenge);
  const joinOnChainChallenge = useGameStore((s) => s.joinOnChainChallenge);
  const joinRandomQueueOnChain = useGameStore((s) => s.joinRandomQueueOnChain);
  const leaveRandomQueue = useGameStore((s) => s.leaveRandomQueue);

  const [preset, setPreset] = useState<"kitchen_chaos" | "classic">(presetChoice);
  const [boardSize, setBoardSize] = useState<number>(boardSizeChoice);
  const [wagerSol, setWagerSol] = useState<number>(0);
  const [joinPdaInput, setJoinPdaInput] = useState<string>("");
  const [createdInviteLink, setCreatedInviteLink] = useState<string | null>(null);

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="recipe-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Tabletop Match Setup</h2>
        <p className="recipe-sub">
          Play an instant practice game with zero wallet setup, pass-and-play locally, or launch
          a verifiable Solana match with popup-free Session Keys.
        </p>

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

        <span className="section-label">2. Board Dimensions (Modular Engine)</span>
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

        <span className="section-label">3. Instant Off-Chain Play (No Wallet Required)</span>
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

        <hr style={{ border: "none", borderTop: "2px dashed #bfa47b", margin: "1.15rem 0" }} />

        <span className="section-label">4. On-Chain Solana Match (Anchor + Session Keys)</span>
        <div className="top-pill-strip" style={{ justifyContent: "flex-start", marginBottom: "0.7rem" }}>
          {[0, 0.05, 0.1, 0.25].map((amt) => (
            <button
              key={amt}
              type="button"
              className={`wood-chip-btn ${wagerSol === amt ? "accent-amber" : ""}`}
              onClick={() => setWagerSol(amt)}
            >
              {amt === 0 ? "0 SOL (Friendly)" : `${amt} SOL Wager`}
            </button>
          ))}
        </div>

        <div className="top-pill-strip" style={{ justifyContent: "flex-start", marginBottom: "0.75rem" }}>
          <button
            type="button"
            className="wood-chip-btn accent-amber"
            disabled={isBusyTx}
            onClick={async () => {
              const link = await createOnChainChallenge(
                connection,
                wallet,
                wagerSol,
                preset,
                boardSize,
              );
              if (link) {
                setCreatedInviteLink(link);
                void navigator.clipboard?.writeText(link);
              }
            }}
          >
            Create Friend Invite Link
          </button>

          {!inMatchmakingQueue ? (
            <button
              type="button"
              className="wood-chip-btn accent-sage"
              disabled={isBusyTx}
              onClick={() =>
                void joinRandomQueueOnChain(connection, wallet, wagerSol, preset, boardSize)
              }
            >
              Find Random Solana Match
            </button>
          ) : (
            <button
              type="button"
              className="wood-chip-btn"
              onClick={() => leaveRandomQueue(wallet.publicKey)}
            >
              Cancel Queue Search...
            </button>
          )}
        </div>

        {createdInviteLink && (
          <div style={{ marginBottom: "0.8rem" }}>
            <span className="section-label" style={{ marginTop: 0 }}>
              Invite Link (Copied to Clipboard!):
            </span>
            <input className="field-input" readOnly value={createdInviteLink} />
          </div>
        )}

        <div style={{ display: "flex", gap: "0.5rem" }}>
          <input
            className="field-input"
            placeholder="Paste Challenge Match PDA to Join..."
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

        <div className="modal-actions">
          <button type="button" className="wood-chip-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
