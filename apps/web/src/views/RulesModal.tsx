import { CAT_ABILITY_CATALOG } from "../engine/abilityCatalog";

interface RulesModalProps {
  onClose: () => void;
}

export function RulesModal({ onClose }: RulesModalProps) {
  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="recipe-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rules-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="rules-modal-title">How to Play Cat &amp; Mouse</h2>
        <p className="recipe-sub">
          Simultaneous-move mind-game across <strong>2 swapped rounds</strong> (12 turns max each).
          Both players lock secret plans at the same time — the player who catches faster as the Cat
          wins!
        </p>

        <span className="section-label">Core Match Rules</span>
        <div className="choice-grid">
          <div className="choice-card" style={{ cursor: "default" }}>
            <strong>Swapped Roles &amp; Scoring</strong>
            <span>
              Round 1: Creator is Cat, Opponent is Mouse. Round 2: Roles swap! Score = turn of catch
              (or <strong>13</strong> if Mouse escapes all 12 turns). Lower score wins; equal scores
              draw with 0% fee refund.
            </span>
          </div>
          <div className="choice-card" style={{ cursor: "default" }}>
            <strong>Asymmetric Movement</strong>
            <span>
              <strong>Cat:</strong> 4 cardinal directions, speed ramps <strong>1 → 2 → 3</strong>{" "}
              (Turns 1–2, 3–4, 5+). Landing on or crossing the Mouse catches it!
              <br />
              <strong>Mouse:</strong> 1 base step (8 directions in Kitchen Chaos). Choosing{" "}
              <strong>Stay</strong> banks <strong>+1 persistent bonus step</strong> (uncapped).
            </span>
          </div>
        </div>

        <span className="section-label">Kitchen Chaos — Random Spin Powers (Turns 3, 6, 9 &amp; 11)</span>
        <div className="choice-grid">
          {CAT_ABILITY_CATALOG.map((ab) => (
            <div key={ab.kind} className="choice-card" style={{ cursor: "default" }}>
              <strong>{ab.label}</strong>
              <span>{ab.shortHint}</span>
            </div>
          ))}
        </div>

        <span className="section-label">Controls</span>
        <div className="choice-card" style={{ cursor: "default" }}>
          <strong>Click Tiles or Use Keyboard</strong>
          <span>
            Click any green square to auto-plot a route (click your own tile to Stay). Keyboard:{" "}
            <code>WASD</code> / <code>Arrows</code> move, <code>Q E Z C</code> move diagonally as
            Mouse, <code>Space</code> stays, <code>Backspace</code> undoes, <code>Enter</code> locks
            your move!
          </span>
        </div>

        <div className="modal-actions">
          <button type="button" className="wood-chip-btn accent-amber" onClick={onClose}>
            Got It — Back to Table!
          </button>
        </div>
      </div>
    </div>
  );
}
