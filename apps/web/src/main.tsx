import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { Buffer } from "buffer";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import type { Adapter } from "@solana/wallet-adapter-base";
import { App } from "./App";
import "./styles/tabletop.css";

(globalThis as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;

const DEFAULT_RPC_URL =
  import.meta.env.VITE_SOLANA_RPC_URL || "https://api.devnet.solana.com";

function RootProviders() {
  // Wallet Standard auto-detects Phantom, Backpack, Solflare, etc. with zero legacy bundle bloat.
  const wallets = useMemo<Adapter[]>(() => [], []);
  const connectionConfig = useMemo(() => ({ commitment: "confirmed" as const }), []);

  return (
    <ConnectionProvider endpoint={DEFAULT_RPC_URL} config={connectionConfig}>
      <WalletProvider wallets={wallets} autoConnect>
        <App />
      </WalletProvider>
    </ConnectionProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RootProviders />
  </StrictMode>,
);
