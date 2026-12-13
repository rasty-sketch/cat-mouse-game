import { Keypair } from "@solana/web3.js";
import type { TurnPlan } from "../engine/types";

const DB_NAME = "cat_mouse_tabletop_vault_v1";
const STORE_SESSIONS = "sessions";
const STORE_COMMITS = "commits";

export interface StoredCommitSecret {
  matchPubkey: string;
  roundNumber: number;
  turnNumber: number;
  seat: number;
  plan: TurnPlan;
  saltHex: string;
  commitmentHex: string;
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        db.createObjectStore(STORE_SESSIONS);
      }
      if (!db.objectStoreNames.contains(STORE_COMMITS)) {
        db.createObjectStore(STORE_COMMITS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function generateRandomSalt(): Uint8Array {
  const salt = new Uint8Array(32);
  crypto.getRandomValues(salt);
  return salt;
}

/**
 * Retrieves or generates a match-scoped ephemeral `Keypair` stored in `IndexedDB`.
 * Ensures page refreshes during an active match retain popup-free Session Key signing.
 */
export async function getOrCreateMatchSessionKey(
  walletBase58: string,
  matchKeyOrSeed: string,
): Promise<Keypair> {
  const storageKey = `${walletBase58}:${matchKeyOrSeed}`;
  try {
    const db = await openVaultDb();
    const existing = await new Promise<Uint8Array | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_SESSIONS, "readonly");
      const req = tx.objectStore(STORE_SESSIONS).get(storageKey);
      req.onsuccess = () => resolve(req.result as Uint8Array | undefined);
      req.onerror = () => reject(req.error);
    });
    if (existing && existing.length === 64) {
      return Keypair.fromSecretKey(new Uint8Array(existing));
    }

    const fresh = Keypair.generate();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SESSIONS, "readwrite");
      tx.objectStore(STORE_SESSIONS).put(fresh.secretKey, storageKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return fresh;
  } catch {
    return Keypair.generate();
  }
}

export async function saveCommitSecret(secret: StoredCommitSecret): Promise<void> {
  const key = `${secret.matchPubkey}:r${secret.roundNumber}:t${secret.turnNumber}:s${secret.seat}`;
  try {
    const db = await openVaultDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_COMMITS, "readwrite");
      tx.objectStore(STORE_COMMITS).put(secret, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    localStorage.setItem(`cm_commit_${key}`, JSON.stringify(secret));
  }
}

export async function loadCommitSecret(
  matchPubkey: string,
  roundNumber: number,
  turnNumber: number,
  seat: number,
): Promise<StoredCommitSecret | null> {
  const key = `${matchPubkey}:r${roundNumber}:t${turnNumber}:s${seat}`;
  try {
    const db = await openVaultDb();
    const res = await new Promise<StoredCommitSecret | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_COMMITS, "readonly");
      const req = tx.objectStore(STORE_COMMITS).get(key);
      req.onsuccess = () => resolve(req.result as StoredCommitSecret | undefined);
      req.onerror = () => reject(req.error);
    });
    if (res) return res;
  } catch {
    // Fallback below
  }
  const raw = localStorage.getItem(`cm_commit_${key}`);
  return raw ? (JSON.parse(raw) as StoredCommitSecret) : null;
}
