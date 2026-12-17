/**
 * Strict, non-custodial Solana legacy transaction validator & Ed25519 co-signer.
 * Enforces exact parity with `crates/coordinator/src/cosigner.rs`:
 *   1. `account_keys[0]` MUST be the coordinator `fee_payer`.
 *   2. Every non-fee-payer required signer MUST already carry a valid Ed25519 signature.
 *   3. Supported flows (plus optional bounded ComputeBudget instructions):
 *      - 3 signers (`batch`): Single `batch_lock_turns` or `batch_reveal_turns` on `cat_mouse`
 *        (`fee_payer` strictly at account[0] and nowhere else).
 *      - 2 signers (`sponsored_create`): Single `create_match` on `cat_mouse` with
 *        `wager_lamports == 0`, optionally preceded by ONE `SystemProgram.transfer` from
 *        `fee_payer` -> `creator` of at most exact 617-byte `MatchAccount` rent (`1,918,375`
 *        lamports). Since `MatchAccount` is permanently initialized in the same atomic tx and
 *        has no close instruction, `creator` receives 0 net SOL.
 *      - 2 signers (`sponsored_gas`): Single `join_match`, `lock_turn`, `reveal_turn`,
 *        `cancel_match`, or `claim_timeout` on `cat_mouse` with NO `SystemProgram.transfer`
 *        and `fee_payer` excluded from instruction accounts (only covers network tx fee).
 */

export const DEFAULT_CAT_MOUSE_PROGRAM_ID = "BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v";
export const DEFAULT_SOLANA_RPC_URL = "https://api.devnet.solana.com";
export const MIN_FEE_PAYER_BALANCE_LAMPORTS = 50_000;
export const MATCH_ACCOUNT_RENT_LAMPORTS = 1_918_375n;
const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";
const SYSTEM_PROGRAM_BYTES = new Uint8Array(32); // 11111111111111111111111111111111

export async function fetchSolanaBalanceLamports(
  rpcUrl: string,
  pubkeyBase58: string,
): Promise<number | null> {
  try {
    const resp = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getBalance",
        params: [pubkeyBase58, { commitment: "confirmed" }],
      }),
    });
    if (!resp.ok) return null;
    const body = (await resp.json()) as { result?: { value?: number } };
    return typeof body.result?.value === "number" ? body.result.value : null;
  } catch {
    return null;
  }
}

export const MAX_COMPUTE_UNIT_LIMIT = 400_000;
export const MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS = 100_000n;

// RFC 8410 DER PKCS#8 header for a 32-byte Ed25519 private key seed
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE58_ALPHABET.length; i++) {
  BASE58_MAP[BASE58_ALPHABET.charCodeAt(i)] = i;
}

export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  if (zeros === bytes.length) return "1".repeat(zeros);
  const digits: number[] = [0];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      const val = digits[j] * 256 + carry;
      digits[j] = val % 58;
      carry = Math.floor(val / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) {
    out += BASE58_ALPHABET[digits[i]];
  }
  return out;
}

export function decodeBase58(str: string): Uint8Array {
  const trimmed = str.trim();
  if (trimmed.length === 0) return new Uint8Array(0);
  let zeros = 0;
  while (zeros < trimmed.length && trimmed[zeros] === "1") zeros++;
  const bytes: number[] = [0];
  for (let i = zeros; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    const val = code < 128 ? BASE58_MAP[code] : -1;
    if (val < 0) {
      throw new Error(`invalid base58 character at index ${i}`);
    }
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      const acc = bytes[j] * 58 + carry;
      bytes[j] = acc & 0xff;
      carry = acc >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  // Remove leading zero introduced by initial [0] if non-zero digits exist
  while (bytes.length > 1 && bytes[bytes.length - 1] === 0) {
    bytes.pop();
  }
  const hasNonZero = !(bytes.length === 1 && bytes[0] === 0);
  const out = new Uint8Array(zeros + (hasNonZero ? bytes.length : 0));
  for (let i = 0; i < (hasNonZero ? bytes.length : 0); i++) {
    out[zeros + i] = bytes[bytes.length - 1 - i];
  }
  return out;
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isAllZero(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

function readCompactU16(buf: Uint8Array, offset: number): [number, number] {
  let val = 0;
  let shift = 0;
  let pos = offset;
  for (let i = 0; i < 3; i++) {
    if (pos >= buf.length) {
      throw new Error("unexpected EOF reading compact-u16");
    }
    const byte = buf[pos++];
    val |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return [val, pos];
    }
    shift += 7;
  }
  throw new Error("invalid compact-u16 encoding");
}

async function anchorDiscriminator(ixName: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(`global:${ixName}`);
  const hash = await crypto.subtle.digest("SHA-256", encoded);
  return new Uint8Array(hash).slice(0, 8);
}

function validateComputeBudgetIx(data: Uint8Array): void {
  const tag = data[0];
  if (tag === 2 && data.length === 5) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const units = view.getUint32(1, true);
    if (units === 0 || units > MAX_COMPUTE_UNIT_LIMIT) {
      throw new Error(`compute unit limit ${units} exceeds cap ${MAX_COMPUTE_UNIT_LIMIT}`);
    }
    return;
  }
  if (tag === 3 && data.length === 9) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const microLamports = view.getBigUint64(1, true);
    if (microLamports > MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS) {
      throw new Error(
        `compute unit price ${microLamports.toString()} exceeds cap ${MAX_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS.toString()}`,
      );
    }
    return;
  }
  throw new Error("disallowed ComputeBudget instruction in batch transaction");
}

export interface ParsedFeePayer {
  secretSeed: Uint8Array; // 32 bytes
  publicKeyBytes: Uint8Array; // 32 bytes
  publicKeyBase58: string;
}

export function parseFeePayerKeypairJson(rawJson: string | undefined): ParsedFeePayer | null {
  if (!rawJson || !rawJson.trim()) return null;
  try {
    const arr = JSON.parse(rawJson) as unknown;
    if (!Array.isArray(arr) || arr.length !== 64) return null;
    const bytes = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      const n = Number(arr[i]);
      if (!Number.isInteger(n) || n < 0 || n > 255) return null;
      bytes[i] = n;
    }
    const secretSeed = bytes.slice(0, 32);
    const publicKeyBytes = bytes.slice(32, 64);
    return {
      secretSeed,
      publicKeyBytes,
      publicKeyBase58: encodeBase58(publicKeyBytes),
    };
  } catch {
    return null;
  }
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

async function importEd25519PrivateKey(secretSeed32: Uint8Array): Promise<CryptoKey> {
  const pkcs8 = new Uint8Array(new ArrayBuffer(ED25519_PKCS8_PREFIX.length + 32));
  pkcs8.set(ED25519_PKCS8_PREFIX, 0);
  pkcs8.set(secretSeed32, ED25519_PKCS8_PREFIX.length);
  return crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", false, ["sign"]);
}

async function verifyEd25519Signature(
  pubkey32: Uint8Array,
  signature64: Uint8Array,
  message: Uint8Array,
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      toArrayBufferView(pubkey32),
      "Ed25519",
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      toArrayBufferView(signature64),
      toArrayBufferView(message),
    );
  } catch {
    return false;
  }
}

export type CoSignKind = "batch" | "sponsored_create" | "sponsored_gas";

export interface CoSignResult {
  signedTxBase64: string;
  kind: CoSignKind;
  actorPubkey: string;
  sponsoredLamports: number;
}

export async function validateAndCoSignTx(
  txBase64: string,
  feePayer: ParsedFeePayer,
  expectedProgramIdBase58: string,
): Promise<CoSignResult> {
  let txBytes: Uint8Array;
  try {
    txBytes = base64ToBytes(txBase64);
  } catch {
    throw new Error("invalid base64 transaction");
  }
  if (txBytes.length < 140 || txBytes.length > 2048) {
    throw new Error("transaction byte length out of bounds for legacy sponsored tx");
  }

  let offset = 0;
  const [numSigs, afterSigCount] = readCompactU16(txBytes, offset);
  offset = afterSigCount;
  if (numSigs !== 2 && numSigs !== 3) {
    throw new Error("sponsored transaction must have 2 (single-player) or 3 (batch) required signers");
  }

  const sig0Offset = offset;
  if (offset + numSigs * 64 > txBytes.length) {
    throw new Error("transaction truncated inside signatures section");
  }
  const nonFeeSigs: Uint8Array[] = [];
  for (let s = 1; s < numSigs; s++) {
    nonFeeSigs.push(txBytes.slice(offset + s * 64, offset + (s + 1) * 64));
  }
  offset += numSigs * 64;

  const messageBytes = txBytes.slice(offset);
  if (messageBytes.length < 36) {
    throw new Error("transaction message too short");
  }
  if ((messageBytes[0] & 0x80) !== 0) {
    throw new Error("only legacy Solana transactions are supported for co-signing");
  }

  let mOff = 0;
  const numRequiredSignatures = messageBytes[mOff++];
  mOff += 2; // numReadonlySignedAccounts, numReadonlyUnsignedAccounts
  if (numRequiredSignatures !== numSigs) {
    throw new Error("transaction signature count does not match message header");
  }

  const [numKeys, afterKeysCount] = readCompactU16(messageBytes, mOff);
  mOff = afterKeysCount;
  if (numKeys < numSigs || mOff + numKeys * 32 + 32 > messageBytes.length) {
    throw new Error("invalid account_keys layout");
  }

  const accountKeys: Uint8Array[] = [];
  for (let i = 0; i < numKeys; i++) {
    accountKeys.push(messageBytes.slice(mOff, mOff + 32));
    mOff += 32;
  }

  // Verify fee_payer is account_keys[0]
  if (!bytesEqual(accountKeys[0], feePayer.publicKeyBytes)) {
    throw new Error("transaction account_keys[0] must be coordinator fee_payer");
  }

  // Skip 32-byte recentBlockhash
  mOff += 32;

  // Verify every non-fee-payer required signer has a valid Ed25519 signature over messageBytes
  for (let idx = 1; idx < numSigs; idx++) {
    const sig = nonFeeSigs[idx - 1];
    if (isAllZero(sig) || !(await verifyEd25519Signature(accountKeys[idx], sig, messageBytes))) {
      throw new Error(`missing or invalid Ed25519 signature for required signer index ${idx}`);
    }
  }

  const expectedProgramBytes = decodeBase58(expectedProgramIdBase58);
  const computeBudgetBytes = decodeBase58(COMPUTE_BUDGET_PROGRAM_ID);
  const [
    batchLockDisc,
    batchRevealDisc,
    createMatchDisc,
    joinMatchDisc,
    lockTurnDisc,
    revealTurnDisc,
    cancelMatchDisc,
    claimTimeoutDisc,
  ] = await Promise.all([
    anchorDiscriminator("batch_lock_turns"),
    anchorDiscriminator("batch_reveal_turns"),
    anchorDiscriminator("create_match"),
    anchorDiscriminator("join_match"),
    anchorDiscriminator("lock_turn"),
    anchorDiscriminator("reveal_turn"),
    anchorDiscriminator("cancel_match"),
    anchorDiscriminator("claim_timeout"),
  ]);

  const [numIxs, afterIxCount] = readCompactU16(messageBytes, mOff);
  mOff = afterIxCount;
  if (numIxs === 0 || numIxs > 4) {
    throw new Error("unexpected instruction count in sponsored transaction");
  }

  let gameIxCount = 0;
  let gameIxKind: CoSignKind | null = null;
  let gameIxIndex = -1;
  let rentTransferCount = 0;
  let rentTransferIndex = -1;
  let rentTransferLamports = 0;

  for (let i = 0; i < numIxs; i++) {
    if (mOff >= messageBytes.length) {
      throw new Error("truncated instruction header");
    }
    const programIdIndex = messageBytes[mOff++];
    if (programIdIndex >= accountKeys.length) {
      throw new Error("invalid program_id_index");
    }
    const progKey = accountKeys[programIdIndex];

    const [accLen, afterAccLen] = readCompactU16(messageBytes, mOff);
    mOff = afterAccLen;
    if (mOff + accLen > messageBytes.length) {
      throw new Error("truncated instruction accounts");
    }
    const accounts = messageBytes.slice(mOff, mOff + accLen);
    mOff += accLen;

    const [dataLen, afterDataLen] = readCompactU16(messageBytes, mOff);
    mOff = afterDataLen;
    if (mOff + dataLen > messageBytes.length) {
      throw new Error("truncated instruction data");
    }
    const data = messageBytes.slice(mOff, mOff + dataLen);
    mOff += dataLen;

    if (bytesEqual(progKey, computeBudgetBytes)) {
      if (accounts.length !== 0) {
        throw new Error("ComputeBudget instruction must not reference accounts");
      }
      validateComputeBudgetIx(data);
      continue;
    }

    if (bytesEqual(progKey, SYSTEM_PROGRAM_BYTES)) {
      if (numSigs !== 2) {
        throw new Error("SystemProgram instructions are never allowed in 3-signer batch transactions");
      }
      if (rentTransferCount > 0) {
        throw new Error("at most one rent sponsorship transfer is allowed per transaction");
      }
      if (accounts.length !== 2 || accounts[0] !== 0 || accounts[1] !== 1) {
        throw new Error("rent sponsorship transfer must be strictly from fee_payer to creator signer");
      }
      if (data.length !== 12) {
        throw new Error("invalid SystemProgram transfer instruction length");
      }
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const ixType = dv.getUint32(0, true);
      if (ixType !== 2) {
        throw new Error("only SystemProgram::Transfer is permitted for match rent sponsorship");
      }
      const lamports = dv.getBigUint64(4, true);
      if (lamports === 0n || lamports > MATCH_ACCOUNT_RENT_LAMPORTS) {
        throw new Error(
          `rent sponsorship transfer (${lamports.toString()}) exceeds exact MatchAccount rent cap (${MATCH_ACCOUNT_RENT_LAMPORTS.toString()})`,
        );
      }
      rentTransferCount++;
      rentTransferIndex = i;
      rentTransferLamports = Number(lamports);
      continue;
    }

    if (!bytesEqual(progKey, expectedProgramBytes)) {
      throw new Error(`disallowed program in sponsored transaction: ${encodeBase58(progKey)}`);
    }

    if (data.length < 8) {
      throw new Error("instruction data shorter than 8-byte discriminator");
    }
    const disc = data.slice(0, 8);

    if (numSigs === 3) {
      if (!bytesEqual(disc, batchLockDisc) && !bytesEqual(disc, batchRevealDisc)) {
        throw new Error("3-signer co-signing only allows batch_lock_turns and batch_reveal_turns");
      }
      if (accounts.length < 4 || accounts[0] !== 0) {
        throw new Error("batch instruction account[0] must be fee_payer");
      }
      for (let k = 1; k < accounts.length; k++) {
        if (accounts[k] === 0) {
          throw new Error("fee_payer cannot appear outside the fee_payer slot");
        }
      }
      gameIxKind = "batch";
    } else {
      // 2-signer sponsored single-player instruction (fee_payer NEVER inside instruction accounts)
      for (let k = 0; k < accounts.length; k++) {
        if (accounts[k] === 0) {
          throw new Error("fee_payer cannot appear inside single-player cat_mouse instruction accounts");
        }
      }
      if (accounts.length < 2 || accounts[0] !== 1) {
        throw new Error("single-player cat_mouse instruction account[0] must be the signed player/session key");
      }

      if (bytesEqual(disc, createMatchDisc)) {
        if (accounts.length !== 6) {
          throw new Error("create_match must reference exactly 6 accounts");
        }
        if (data.length < 24) {
          throw new Error("create_match instruction data truncated before wager_lamports");
        }
        const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const wagerLamports = dv.getBigUint64(16, true);
        if (wagerLamports !== 0n) {
          throw new Error("coordinator only sponsors free (0 SOL wager) create_match transactions");
        }
        gameIxKind = "sponsored_create";
      } else if (
        bytesEqual(disc, joinMatchDisc) ||
        bytesEqual(disc, lockTurnDisc) ||
        bytesEqual(disc, revealTurnDisc) ||
        bytesEqual(disc, cancelMatchDisc) ||
        bytesEqual(disc, claimTimeoutDisc)
      ) {
        gameIxKind = "sponsored_gas";
      } else {
        throw new Error("disallowed cat_mouse instruction for coordinator sponsorship");
      }
    }

    gameIxCount++;
    gameIxIndex = i;
  }

  if (mOff !== messageBytes.length) {
    throw new Error("trailing bytes detected after instructions");
  }
  if (gameIxCount !== 1 || !gameIxKind) {
    throw new Error("transaction must contain exactly one allowed cat_mouse instruction");
  }
  if (rentTransferCount > 0) {
    if (gameIxKind !== "sponsored_create") {
      throw new Error("rent sponsorship transfer is ONLY allowed alongside free create_match");
    }
    if (rentTransferIndex > gameIxIndex) {
      throw new Error("rent sponsorship transfer must execute before create_match");
    }
  }

  // Co-sign messageBytes with coordinator fee_payer private key
  const privateKey = await importEd25519PrivateKey(feePayer.secretSeed);
  const sig0Buf = await crypto.subtle.sign("Ed25519", privateKey, toArrayBufferView(messageBytes));
  const sig0 = new Uint8Array(sig0Buf);
  if (sig0.length !== 64) {
    throw new Error("Ed25519 sign produced unexpected length");
  }

  const out = new Uint8Array(txBytes);
  out.set(sig0, sig0Offset);
  return {
    signedTxBase64: bytesToBase64(out),
    kind: gameIxKind,
    actorPubkey: encodeBase58(accountKeys[1]),
    sponsoredLamports: rentTransferLamports,
  };
}

export async function validateAndCoSignBatchTx(
  txBase64: string,
  feePayer: ParsedFeePayer,
  expectedProgramIdBase58: string,
): Promise<string> {
  const res = await validateAndCoSignTx(txBase64, feePayer, expectedProgramIdBase58);
  return res.signedTxBase64;
}
