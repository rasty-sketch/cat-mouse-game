import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import type { EngineMatchState, Ruleset } from "../engine/types";
import type { DecodedMatchAccount } from "../solana/borshCodec";
import type { PlaySessionMode } from "../store/gameStore";

interface MatchSummaryModalProps {
  sessionMode: PlaySessionMode;
  localSeat: 0 | 1;
  matchState: EngineMatchState;
  ruleset: Ruleset | null;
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
  ruleset,
  onchainDecoded,
  onchainMatchPda,
  lastConfirmedTxSig,
  onRematch,
  onClose,
}: MatchSummaryModalProps) {
  const lifecycle = onchainDecoded?.lifecycle;
  const outcome = matchState.outcome;
  const maxTurns = ruleset?.max_turns ?? 12;

  const opponentJoined = Boolean(
    onchainDecoded && !onchainDecoded.players[1].equals(PublicKey.default),
  );

  // Determine exact timeout resolution path from on-chain state
  let timeoutKind: "join_expired" | "forfeit_seat0" | "forfeit_seat1" | "mutual_split" | null =
    null;
  if (lifecycle === "closed_by_timeout" && onchainDecoded) {
    if (!opponentJoined) {
      timeoutKind = "join_expired";
    } else {
      const seat0Acted =
        onchainDecoded.phase === "awaiting_locks"
          ? onchainDecoded.hasCommitted[0]
          : Boolean(onchainDecoded.revealedPlans[0]);
      const seat1Acted =
        onchainDecoded.phase === "awaiting_locks"
          ? onchainDecoded.hasCommitted[1]
          : Boolean(onchainDecoded.revealedPlans[1]);
      if (seat0Acted && !seat1Acted) timeoutKind = "forfeit_seat0";
      else if (!seat0Acted && seat1Acted) timeoutKind = "forfeit_seat1";
      else timeoutKind = "mutual_split";
    }
  }

  let headline = "Match Complete";
  let subtitle = "";

  if (lifecycle === "cancelled") {
    headline = "Challenge Cancelled";
    subtitle = "Match closed before an opponent joined — 100% of stake refunded with zero fee.";
  } else if (lifecycle === "closed_by_timeout") {
    headline =
      timeoutKind === "forfeit_seat0"
        ? localSeat === 0
          ? "Forfeit Victory!"
          : "Forfeit Loss"
        : timeoutKind === "forfeit_seat1"
          ? localSeat === 1
            ? "Forfeit Victory!"
            : "Forfeit Loss"
          : "Closed by Deadline Recovery";
    subtitle =
      timeoutKind === "join_expired"
        ? "Join deadline expired before an opponent joined — 100% of Creator's stake refunded with zero fee."
        : timeoutKind === "forfeit_seat0"
          ? "Seat 2 missed the turn deadline — Seat 1 received the full pot with zero platform fee."
          : timeoutKind === "forfeit_seat1"
            ? "Seat 1 missed the turn deadline — Seat 2 received the full pot with zero platform fee."
            : "Neither player completed the turn before the deadline — stakes refunded equally with zero fee.";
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

  const potLamports = onchainDecoded
    ? opponentJoined
      ? onchainDecoded.wagerLamports * 2n
      : onchainDecoded.wagerLamports
    : 0n;
  const feeLamports =
    onchainDecoded && lifecycle === "settled" && outcome.result === "winner"
      ? (potLamports * BigInt(onchainDecoded.feeBpsSnapshot)) / 10_000n
      : 0n;
  const winnerPayout = potLamports - feeLamports;

  let settlementSummary = "";
  if (onchainDecoded) {
    if (onchainDecoded.wagerLamports === 0n) {
      settlementSummary = "Friendly Match (0 SOL Wager)";
    } else if (lifecycle === "cancelled" || timeoutKind === "join_expired") {
      settlementSummary = `Refunded ${formatSol(onchainDecoded.wagerLamports)} to Creator (0% Fee)`;
    } else if (timeoutKind === "forfeit_seat0") {
      settlementSummary = `Seat 1 Paid ${formatSol(potLamports)} by Forfeit (0% Fee)`;
    } else if (timeoutKind === "forfeit_seat1") {
      settlementSummary = `Seat 2 Paid ${formatSol(potLamports)} by Forfeit (0% Fee)`;
    } else if (lifecycle === "settled" && outcome.result === "winner") {
      settlementSummary = `Winner Paid ${formatSol(winnerPayout)} (Fee: ${formatSol(feeLamports)} @ ${(onchainDecoded.feeBpsSnapshot / 100).toFixed(2)}%)`;
    } else {
      settlementSummary = `Pot ${formatSol(potLamports)} Split Equally (0% Fee)`;
    }
  }

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="recipe-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="match-summary-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="match-summary-title">{headline}</h2>
        <p className="recipe-sub">{subtitle}</p>

        <div className="choice-grid">
          <div className="choice-card" style={{ cursor: "default" }}>
            <strong>Round 1 (Seat 1 as Cat)</strong>
            <span>
              Score:{" "}
              {matchState.cat_scores_by_seat[0] === 0
                ? "Not completed"
                : matchState.cat_scores_by_seat[0] > maxTurns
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
                : matchState.cat_scores_by_seat[1] > maxTurns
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
              <strong>{settlementSummary}</strong>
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
