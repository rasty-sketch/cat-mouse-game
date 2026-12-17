import { useEffect, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import type { WalletName } from "@solana/wallet-adapter-base";
import { useGameStore } from "../store/gameStore";

interface WalletSelectModalProps {
  onClose: () => void;
}

export function WalletSelectModal({ onClose }: WalletSelectModalProps) {
  const { connection } = useConnection();
  const wallet = useWallet();
  const walletBalanceSol = useGameStore((s) => s.walletBalanceSol);
  const isAirdropping = useGameStore((s) => s.isAirdropping);
  const requestDevnetAirdrop = useGameStore((s) => s.requestDevnetAirdrop);
  const refreshWalletBalance = useGameStore((s) => s.refreshWalletBalance);

  const [pendingName, setPendingName] = useState<WalletName | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Two-step React selection -> connect avoids WalletNotSelectedError from calling connect() synchronously after select()
  useEffect(() => {
    if (!pendingName) return;
    if (wallet.wallet?.adapter.name !== pendingName) return;

    let cancelled = false;
    void (async () => {
      try {
        await wallet.connect();
        if (!cancelled) {
          setPendingName(null);
          onClose();
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
          setPendingName(null);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [onClose, pendingName, wallet]);

  useEffect(() => {
    if (wallet.publicKey) {
      void refreshWalletBalance(connection, wallet.publicKey);
    }
  }, [connection, refreshWalletBalance, wallet.publicKey]);

  const detectedWallets = wallet.wallets;

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        className="recipe-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wallet-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="wallet-modal-title">Connect Solana Devnet Wallet</h2>
        <p className="recipe-sub">
          Switch Phantom / Solflare / Backpack to <strong>Solana Devnet</strong> (Testnet mode)
          for free on-chain matches, test-SOL wagers, and free Metaplex Core starter outfits.
          Session keys keep gameplay popup-free after entry!
        </p>

        {wallet.connected && wallet.publicKey ? (
          <div style={{ marginBottom: "0.85rem" }}>
            <span className="section-label" style={{ marginTop: 0 }}>
              Connected Wallet ({wallet.wallet?.adapter.name ?? "Solana"}) &bull; Devnet Balance:{" "}
              <strong>
                {walletBalanceSol !== null ? `${walletBalanceSol.toFixed(4)} SOL` : "Loading..."}
              </strong>
            </span>
            <input className="field-input" readOnly value={wallet.publicKey.toBase58()} />
            <div style={{ marginTop: "0.65rem", display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
              <button
                type="button"
                className="wood-chip-btn accent-amber"
                disabled={isAirdropping}
                onClick={() => wallet.publicKey && void requestDevnetAirdrop(connection, wallet.publicKey)}
              >
                {isAirdropping ? "Requesting 1 SOL..." : "Request 1 Free Devnet SOL"}
              </button>
              <a
                href="https://faucet.solana.com/"
                target="_blank"
                rel="noreferrer"
                className="wood-chip-btn"
                style={{ textDecoration: "none" }}
              >
                Solana Web Faucet ↗
              </a>
              <button
                type="button"
                className="wood-chip-btn"
                onClick={async () => {
                  await wallet.disconnect();
                  onClose();
                }}
              >
                Disconnect Wallet
              </button>
            </div>
          </div>
        ) : detectedWallets.length > 0 ? (
          <div className="choice-grid">
            {detectedWallets.map((w) => {
              const name = w.adapter.name;
              const isSelected = pendingName === name;
              return (
                <button
                  key={name}
                  type="button"
                  className={`choice-card ${isSelected ? "active" : ""}`}
                  disabled={Boolean(pendingName)}
                  onClick={() => {
                    setErrorMsg(null);
                    setPendingName(name);
                    wallet.select(name);
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "0.55rem" }}>
                    {w.adapter.icon && (
                      <img
                        src={w.adapter.icon}
                        alt={name}
                        style={{ width: 26, height: 26, borderRadius: 6 }}
                      />
                    )}
                    <strong>{isSelected ? `Connecting ${name}...` : name}</strong>
                  </div>
                  <span>{w.readyState === "Installed" ? "Detected in browser" : w.readyState}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="choice-card" style={{ cursor: "default" }}>
            <strong>No Solana browser wallet detected</strong>
            <span>
              Install Phantom, Solflare, or Backpack (switched to Devnet) to play on-chain — or
              close this window to keep playing Offline Practice &amp; 2P Pass-and-Play!
            </span>
          </div>
        )}

        {errorMsg && (
          <p className="recipe-sub" style={{ color: "#b92d20", marginTop: "0.75rem", marginBottom: 0 }}>
            Connection failed: {errorMsg}
          </p>
        )}

        <div className="modal-actions">
          <button type="button" className="wood-chip-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
