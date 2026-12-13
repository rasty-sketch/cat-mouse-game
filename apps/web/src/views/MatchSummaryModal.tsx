import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import type { EngineMatchState } from "../engine/types";
import type { DecodedMatchAccount } from "../solana/borshCodec";
import type { PlaySessionMode } from "../store/gameStore";

interface MatchSummaryModalProps {
  sessionMode: PlaySessionMode;
  localSeat: 0 | 1;
  matchState: EngineMatchState;
  onchainDecoded: DecodedMatchAccount | null;
  onchainMatchPda: string | null;
  lastConfirmedTxSig: string | null;
  onRematch: () => void;
  onClose: () => void;
}

function formatSol(lamports: bigint): string {
  const sol = Number(lamports) / LAMPORTS_PER_SOL;
  return sol === 0 ? "0 SOL" : `${sol.toFixed(4).replace(/\.?0+$/, "")} SOL`;
}

export function MatchSummaryModal({
  sessionMode,
  localSeat,
  matchState,
  onchainDecoded,
  onchainMatchPda,
  lastConfirmedTxSig,
  onRematch,
  onClose,
}: MatchSummaryModalProps) {
  const lifecycle = onchainDecoded?.lifecycle;
  const outcome = matchState.outcome;

  let headline = "Match Complete";
  let subtitle = "";

  if (lifecycle === "cancelled") {
    headline = "Challenge Cancelled";
    subtitle = "Match closed before an opponent joined — 100% of stake refunded with zero fee.";
  } else if (lifecycle === "closed_by_timeout") {
    headline = "Closed by Deadline Recovery";
    subtitle = "Timeout rules settled the escrow automatically with zero platform fee.";
  } else if (outcome.result === "draw") {
    headline = "Exact Draw!";
    subtitle = "Both players caught in the exact same number of turns. Stakes refunded with 0% fee.";
  } else if (outcome.result === "winner") {
    const youWon = sessionMode !== "pass_and_play" && outcome.winning_seat === localSeat;
    headline =
      sessionMode === "pass_and_play"
        ? `Player ${outcome.winning_seat + 1} Wins!`
        : youWon
          ? "Victory!"
          : "Defeat!";
    subtitle = `Seat ${outcome.winning_seat + 1} caught faster across both swapped rounds.`;
  }

  const potLamports = onchainDecoded ? onchainDecoded.wagerLamports * 2n : 0n;
  const feeLamports =
    onchainDecoded && outcome.result === "winner"
      ? (potLamports * BigInt(onchainDecoded.feeBpsSnapshot)) / 10_000n
      : 0n;
  const winnerPayout = potLamports - feeLamports;

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="recipe-modal" onClick={(e) => e.stopPropagation()}>
        <h2>{headline}</h2>
        <p className="recipe-sub">{subtitle}</p>

        <div className="choice-grid">
          <div className="choice-card" style={{ cursor: "default" }}>
            <strong>Round 1 (Seat 1 as Cat)</strong>
            <span>
              Score:{" "}
              {matchState.cat_scores_by_seat[0] === 0
                ? "Not completed"
                : matchState.cat_scores_by_seat[0] > 12
                  ? `${matchState.cat_scores_by_seat[0]} (Mouse Escaped!)`
                  : `Caught on Turn ${matchState.cat_scores_by_seat[0]}`}
            </span>
          </div>
          <div className="choice-card" style={{ cursor: "default" }}>
            <strong>Round 2 (Seat 2 as Cat)</strong>
            <span>
              Score:{" "}
              {matchState.cat_scores_by_seat[1] === 0
                ? "Not completed"
                : matchState.cat_scores_by_seat[1] > 12
                  ? `${matchState.cat_scores_by_seat[1]} (Mouse Escaped!)`
                  : `Caught on Turn ${matchState.cat_scores_by_seat[1]}`}
            </span>
          </div>
        </div>

        {sessionMode === "onchain" && onchainDecoded && (
          <div style={{ marginTop: "0.85rem" }}>
            <span className="section-label" style={{ marginTop: 0 }}>
              On-Chain Escrow Settlement (Solana Devnet)
            </span>
            <div className="choice-card" style={{ cursor: "default" }}>
              <strong>
                {onchainDecoded.wagerLamports === 0n
                  ? "Friendly Match (0 SOL Wager)"
                  : lifecycle === "cancelled"
                    ? `Refunded ${formatSol(onchainDecoded.wagerLamports)} to Creator (0% Fee)`
                    : outcome.result === "winner"
                      ? `Winner Paid ${formatSol(winnerPayout)} (Fee: ${formatSol(feeLamports)} @ ${(onchainDecoded.feeBpsSnapshot / 100).toFixed(2)}%)`
                      : `Pot ${formatSol(potLamports)} Split Equally (0% Fee)`}
              </strong>
              <span style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", marginTop: "0.35rem" }}>
                {onchainMatchPda && (
                  <a
                    href={`https://solscan.io/account/${onchainMatchPda}?cluster=devnet`}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: "#8c2017", fontWeight: 800 }}
                  >
                    View Match PDA on Solscan ↗
                  </a>
                )}
                {lastConfirmedTxSig && (
                  <a
                    href={`https://solscan.io/tx/${lastConfirmedTxSig}?cluster=devnet`}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: "#8c2017", fontWeight: 800 }}
                  >
                    View Settlement Tx ↗
                  </a>
                )}
              </span>
            </div>
          </div>
        )}

        <div className="modal-actions">
          <button type="button" className="wood-chip-btn" onClick={onClose}>
            Inspect Final Board
          </button>
          <button type="button" className="wood-chip-btn accent-amber" onClick={onRematch}>
            {sessionMode === "onchain" ? "New Solana Match" : "Play Rematch!"}
          </button>
        </div>
      </div>
    </div>
  );
}
