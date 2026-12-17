import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import {
  DEFAULT_CAT_MOUSE_PROGRAM_ID,
  decodeBase58,
  encodeBase58,
  parseFeePayerKeypairJson,
  validateAndCoSignBatchTx,
} from "../dist/cosigner.js";

const requireFromWeb = createRequire(new URL("../../web/package.json", import.meta.url));
const {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} = requireFromWeb("@solana/web3.js");

const PROGRAM_ID = new PublicKey(DEFAULT_CAT_MOUSE_PROGRAM_ID);
const RECENT_BLOCKHASH = Keypair.generate().publicKey.toBase58();

function anchorDisc(name) {
  return crypto.createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function makeBatchLockIx(feePayerPk, seat0Pk, seat1Pk, matchPda) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: feePayerPk, isSigner: true, isWritable: true },
      { pubkey: seat0Pk, isSigner: true, isWritable: false },
      { pubkey: seat1Pk, isSigner: true, isWritable: false },
      { pubkey: matchPda, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([anchorDisc("batch_lock_turns"), Buffer.alloc(64, 7)]),
  });
}

test("base58 encode/decode matches @solana/web3.js PublicKey exactly", () => {
  const samples = [
    SystemProgram.programId,
    ComputeBudgetProgram.programId,
    PROGRAM_ID,
    Keypair.generate().publicKey,
    Keypair.generate().publicKey,
  ];
  for (const pk of samples) {
    assert.deepEqual(decodeBase58(pk.toBase58()), new Uint8Array(pk.toBytes()));
    assert.equal(encodeBase58(new Uint8Array(pk.toBytes())), pk.toBase58());
  }
});

test("co-signs valid batch_lock_turns and produces valid Solana Transaction signature", async () => {
  const feePayerKp = Keypair.generate();
  const seat0 = Keypair.generate();
  const seat1 = Keypair.generate();
  const matchPda = Keypair.generate().publicKey;

  const parsedFeePayer = parseFeePayerKeypairJson(JSON.stringify(Array.from(feePayerKp.secretKey)));
  assert.ok(parsedFeePayer);
  assert.equal(parsedFeePayer.publicKeyBase58, feePayerKp.publicKey.toBase58());

  const tx = new Transaction({
    feePayer: feePayerKp.publicKey,
    recentBlockhash: RECENT_BLOCKHASH,
  })
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }))
    .add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }))
    .add(makeBatchLockIx(feePayerKp.publicKey, seat0.publicKey, seat1.publicKey, matchPda));

  tx.partialSign(seat0, seat1);
  const partialB64 = Buffer.from(
    tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
  ).toString("base64");

  const signedB64 = await validateAndCoSignBatchTx(
    partialB64,
    parsedFeePayer,
    DEFAULT_CAT_MOUSE_PROGRAM_ID,
  );
  const verifiedTx = Transaction.from(Buffer.from(signedB64, "base64"));
  assert.equal(verifiedTx.verifySignatures(true), true);
});

test("rejects missing seat signature, SOL drain, priority fee drain, and non-batch instructions", async () => {
  const feePayerKp = Keypair.generate();
  const seat0 = Keypair.generate();
  const seat1 = Keypair.generate();
  const matchPda = Keypair.generate().publicKey;
  const parsedFeePayer = parseFeePayerKeypairJson(JSON.stringify(Array.from(feePayerKp.secretKey)));

  // 1) Missing seat1 signature
  const missingSigTx = new Transaction({
    feePayer: feePayerKp.publicKey,
    recentBlockhash: RECENT_BLOCKHASH,
  }).add(makeBatchLockIx(feePayerKp.publicKey, seat0.publicKey, seat1.publicKey, matchPda));
  missingSigTx.partialSign(seat0);
  await assert.rejects(
    () =>
      validateAndCoSignBatchTx(
        Buffer.from(
          missingSigTx.serialize({ requireAllSignatures: false, verifySignatures: false }),
        ).toString("base64"),
        parsedFeePayer,
        DEFAULT_CAT_MOUSE_PROGRAM_ID,
      ),
    /signature/,
  );

  // 2) SystemProgram SOL transfer drain
  const drainTx = new Transaction({
    feePayer: feePayerKp.publicKey,
    recentBlockhash: RECENT_BLOCKHASH,
  })
    .add(makeBatchLockIx(feePayerKp.publicKey, seat0.publicKey, seat1.publicKey, matchPda))
    .add(
      SystemProgram.transfer({
        fromPubkey: feePayerKp.publicKey,
        toPubkey: seat0.publicKey,
        lamports: 1_000_000,
      }),
    );
  drainTx.partialSign(seat0, seat1);
  await assert.rejects(
    () =>
      validateAndCoSignBatchTx(
        Buffer.from(
          drainTx.serialize({ requireAllSignatures: false, verifySignatures: false }),
        ).toString("base64"),
        parsedFeePayer,
        DEFAULT_CAT_MOUSE_PROGRAM_ID,
      ),
    /disallowed program/,
  );

  // 3) Excessive priority fee
  const hugeFeeTx = new Transaction({
    feePayer: feePayerKp.publicKey,
    recentBlockhash: RECENT_BLOCKHASH,
  })
    .add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 500_000 }))
    .add(makeBatchLockIx(feePayerKp.publicKey, seat0.publicKey, seat1.publicKey, matchPda));
  hugeFeeTx.partialSign(seat0, seat1);
  await assert.rejects(
    () =>
      validateAndCoSignBatchTx(
        Buffer.from(
          hugeFeeTx.serialize({ requireAllSignatures: false, verifySignatures: false }),
        ).toString("base64"),
        parsedFeePayer,
        DEFAULT_CAT_MOUSE_PROGRAM_ID,
      ),
    /exceeds cap/,
  );

  // 4) Non-batch cat_mouse instruction (cancel_match)
  const badIxTx = new Transaction({
    feePayer: feePayerKp.publicKey,
    recentBlockhash: RECENT_BLOCKHASH,
  }).add(
    new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: feePayerKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: seat0.publicKey, isSigner: true, isWritable: false },
        { pubkey: seat1.publicKey, isSigner: true, isWritable: false },
        { pubkey: matchPda, isSigner: false, isWritable: true },
      ],
      data: anchorDisc("cancel_match"),
    }),
  );
  badIxTx.partialSign(seat0, seat1);
  await assert.rejects(
    () =>
      validateAndCoSignBatchTx(
        Buffer.from(
          badIxTx.serialize({ requireAllSignatures: false, verifySignatures: false }),
        ).toString("base64"),
        parsedFeePayer,
        DEFAULT_CAT_MOUSE_PROGRAM_ID,
      ),
    /only co-signs batch_lock_turns/,
  );
});
