import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { OUTFIT_CATALOG } from "../engine/types";
import { getOutfitDataUri } from "../stage/artwork";
import { useGameStore } from "../store/gameStore";

interface WardrobeModalProps {
  onClose: () => void;
}

export function WardrobeModal({ onClose }: WardrobeModalProps) {
  const { connection } = useConnection();
  const wallet = useWallet();

  const equippedOutfit = useGameStore((s) => s.equippedOutfit);
  const claimedOutfitStyle = useGameStore((s) => s.claimedOutfitStyle);
  const claimedOutfitAsset = useGameStore((s) => s.claimedOutfitAsset);
  const sessionMode = useGameStore((s) => s.sessionMode);
  const isBusyTx = useGameStore((s) => s.isBusyTx);
  const setEquippedOutfit = useGameStore((s) => s.setEquippedOutfit);
  const claimStarterOutfitOnChain = useGameStore((s) => s.claimStarterOutfitOnChain);

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="recipe-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Kitchen Wardrobe (Cosmetic Outfits)</h2>
        <p className="recipe-sub">
          Outfits change your Cat &amp; Mouse tabletop look with zero competitive advantage.
          Each wallet can mint 1 free Metaplex Core (<code>mpl-core</code>) starter NFT on Solana!
        </p>

        <div className="choice-grid">
          {OUTFIT_CATALOG.map((item) => {
            const previewUri = getOutfitDataUri(item.styleId);
            const isSelected = equippedOutfit === item.styleId;
            const isClaimedNft = claimedOutfitStyle === item.styleId;

            return (
              <div
                key={item.styleId}
                className={`choice-card ${isSelected ? "active" : ""}`}
                onClick={() => setEquippedOutfit(item.styleId)}
              >
                {previewUri && (
                  <img
                    src={previewUri}
                    alt={item.name}
                    className="outfit-preview-img"
                  />
                )}
                <strong>
                  {item.name} {isSelected ? "✓" : ""}
                </strong>
                <span>{item.tagline}</span>
                <div style={{ marginTop: "0.55rem", display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                  <span className="token-charge-pill">
                    {isClaimedNft ? "Owned NFT" : item.badge}
                  </span>
                  {item.styleId !== 0 && !claimedOutfitStyle && wallet.publicKey && (
                    <button
                      type="button"
                      className="wood-chip-btn accent-amber"
                      disabled={isBusyTx}
                      onClick={(e) => {
                        e.stopPropagation();
                        void claimStarterOutfitOnChain(
                          connection,
                          wallet,
                          item.styleId as 1 | 2 | 3,
                        );
                      }}
                    >
                      Mint Free Starter NFT
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {claimedOutfitAsset && (
          <p className="recipe-sub" style={{ marginTop: "0.9rem", marginBottom: 0 }}>
            Minted <code>mpl-core</code> Asset: <code>{claimedOutfitAsset}</code>
          </p>
        )}
        {sessionMode !== "onchain" && (
          <p className="recipe-sub" style={{ marginTop: "0.65rem", marginBottom: 0 }}>
            Tip: In Practice &amp; Pass-and-Play modes, you can freely preview any hat right now!
          </p>
        )}

        <div className="modal-actions">
          <button type="button" className="wood-chip-btn" onClick={onClose}>
            Back to Table
          </button>
        </div>
      </div>
    </div>
  );
}
