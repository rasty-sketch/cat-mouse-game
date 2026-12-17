import { Keypair, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import type { WalletContextState } from "@solana/wallet-adapter-react";
import type { DecodedMatchAccount } from "./borshCodec";

const GUEST_STORAGE_KEY = "cat_mouse_devnet_guest_kp_v1";

let cachedGuestKp: Keypair | null = null;

/**
 * Returns a Devnet Free-Play guest Keypair scoped to this browser tab (`sessionStorage`),
 * surviving page reloads while allowing two tabs in the same browser to match against each other.
 * Never holds user SOL — every free transaction is gas- & rent-sponsored by the Coordinator fee-payer.
 */
export function getOrCreateGuestKeypair(): Keypair {
  if (cachedGuestKp) return cachedGuestKp;
  try {
    const raw = window.sessionStorage.getItem(GUEST_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as number[];
      if (Array.isArray(arr) && arr.length === 64) {
        cachedGuestKp = Keypair.fromSecretKey(Uint8Array.from(arr));
        return cachedGuestKp;
      }
    }
  } catch {
    // Ignore storage parse / quota errors
  }

  const kp = Keypair.generate();
  cachedGuestKp = kp;
  try {
    window.sessionStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(Array.from(kp.secretKey)));
  } catch {
    // Fallback to in-memory keypair only
  }
  return kp;
}

export function getExistingGuestPublicKey(): PublicKey | null {
  if (cachedGuestKp) return cachedGuestKp.publicKey;
  try {
    const raw = window.sessionStorage.getItem(GUEST_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as number[];
      if (Array.isArray(arr) && arr.length === 64) {
        cachedGuestKp = Keypair.fromSecretKey(Uint8Array.from(arr));
        return cachedGuestKp.publicKey;
      }
    }
  } catch {
    // Ignore
  }
  return null;
}

/**
 * Minimal WalletContextState-compatible signer backed by the local Devnet Guest Keypair.
 * Signs legacy transactions locally with zero wallet popups for Coordinator-sponsored free play.
 */
export function getGuestWalletAdapter(): WalletContextState {
  const kp = getOrCreateGuestKeypair();
  const signOne = async <T extends Transaction | VersionedTransaction>(tx: T): Promise<T> => {
    if (tx instanceof Transaction) {
      tx.partialSign(kp);
      return tx;
    }
    throw new Error("Guest free-play signer only supports legacy Solana transactions");
  };

  return {
    autoConnect: false,
    wallets: [],
    wallet: null,
    publicKey: kp.publicKey,
    connecting: false,
    connected: true,
    disconnecting: false,
    select: () => {},
    connect: async () => {},
    disconnect: async () => {},
    sendTransaction: async () => {
      throw new Error("Guest free-play transactions must be sponsored by the Coordinator fee-payer");
    },
    signTransaction: signOne,
    signAllTransactions: async <T extends Transaction | VersionedTransaction>(txs: T[]) => {
      const out: T[] = [];
      for (const tx of txs) {
        out.push(await signOne(tx));
      }
      return out;
    },
    signMessage: undefined,
    signIn: undefined,
  };
}

export interface ResolvedPlayerSigner {
  signer: WalletContextState;
  publicKey: PublicKey;
  isGuest: boolean;
}

/**
 * Resolves the player signer for free (`0 SOL`) matchmaking and free challenges:
 * - Prefers the connected Solana wallet if present (still 100% sponsored by Coordinator fee-payer!).
 * - Falls back to the instant tab-scoped Guest Devnet keypair if no wallet is connected.
 */
export function resolveFreePlaySigner(wallet?: WalletContextState | null): ResolvedPlayerSigner {
  if (wallet?.publicKey) {
    return { signer: wallet, publicKey: wallet.publicKey, isGuest: false };
  }
  const guest = getGuestWalletAdapter();
  return { signer: guest, publicKey: guest.publicKey!, isGuest: true };
}

/**
 * Resolves the active signer for an existing on-chain match (preserving Guest identity even if
 * the user connects a wallet mid-match, or returning the connected wallet otherwise).
 */
export function resolveActiveMatchSigner(
  wallet?: WalletContextState | null,
  decoded?: DecodedMatchAccount | null,
  usingGuestSigner?: boolean,
): ResolvedPlayerSigner | null {
  const guestPk = getExistingGuestPublicKey();
  if (
    decoded &&
    guestPk &&
    (decoded.players[0].equals(guestPk) || decoded.players[1].equals(guestPk))
  ) {
    const guest = getGuestWalletAdapter();
    return { signer: guest, publicKey: guest.publicKey!, isGuest: true };
  }
  if (wallet?.publicKey) {
    return { signer: wallet, publicKey: wallet.publicKey, isGuest: false };
  }
  if (usingGuestSigner || (decoded && decoded.wagerLamports === 0n)) {
    const guest = getGuestWalletAdapter();
    return { signer: guest, publicKey: guest.publicKey!, isGuest: true };
  }
  return null;
}
