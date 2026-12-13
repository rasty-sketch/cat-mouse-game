#!/usr/bin/env node
/**
 * Reproducible Live Solana Devnet End-to-End Integration Test Suite (`UC-01` .. `UC-08`)
 *
 * Tests the deployed `cat_mouse` program (`BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v`)
 * directly on Solana Devnet with real transactions, Metaplex Core outfit minting,
 * session-key batched commit-reveal gameplay, automatic SOL escrow settlement,
 * cancellation refund, and live deadline forfeit recovery.
 *
 * Run:
 *   pnpm run test:devnet
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const requireFromWeb = createRequire(new URL("../apps/web/package.json", import.meta.url));
const {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} = requireFromWeb("@solana/web3.js");

const RPC_URL = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey(
  process.env.CAT_MOUSE_PROGRAM_ID || "BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v",
);
const MPL_CORE_PROGRAM_ID = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");
const COMMITMENT_DOMAIN = Buffer.from("CAT_MOUSE_TURN_COMMIT_V1", "utf8");

const DIR = {
  Up: 0,
  Down: 1,
  Left: 2,
  Right: 3,
  UpLeft: 4,
  UpRight: 5,
  DownLeft: 6,
  DownRight: 7,
  Stay: 8,
};

function anchorDisc(ixName) {
  return crypto.createHash("sha256").update(`global:${ixName}`).digest().subarray(0, 8);
}

function deriveConfigPda() {
  return PublicKey.findProgramAddressSync([Buffer.from("config")], PROGRAM_ID)[0];
}

function deriveOutfitClaimPda(player) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("outfit_claim"), player.toBuffer()],
    PROGRAM_ID,
  )[0];
}

function deriveMatchPda(creator, matchId) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(matchId), 0);
  return PublicKey.findProgramAddressSync(
    [Buffer.from("match"), creator.toBuffer(), buf],
    PROGRAM_ID,
  )[0];
}

function deriveVaultPda(matchPda) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), matchPda.toBuffer()],
    PROGRAM_ID,
  )[0];
}

function encodeRulesetCustomClassic() {
  // Custom preset (2) with Classic rules on 7x7 board and fixed spawns (0,0) and (0,3)
  // so the Devnet E2E test completes a full 2-round match cleanly in deterministic turns!
  return Buffer.from([
    2, // preset: Custom
    7, // board_width
    7, // board_height
    12, // max_turns
    1, // crossing_is_catch: true
    0,
    0, // cat_spawn: (0, 0)
    0,
    3, // mouse_spawn: (0, 3)
    0, // mouse_diagonal_movement: false
    0, // mouse_stay_stamina: false
    0, // spin_interval_turns: 0
    0, // spin_before_final_turn: false
    3, // wall_ttl_turns
    3, // butter_ttl_turns
    4, // trap_ttl_turns
    2, // snipe_min_range
    4, // snipe_max_range
    2, // espresso_bonus_steps
  ]);
}

function encodeTurnPlan(steps) {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(steps.length, 0);
  return Buffer.concat([len, Buffer.from(steps), Buffer.from([0])]); // ability = None
}

function computeCommitment(matchPda, roundNumber, turnNumber, seat, steps, salt) {
  const h = crypto.createHash("sha256");
  h.update(COMMITMENT_DOMAIN);
  h.update(matchPda.toBuffer());
  h.update(Buffer.from([roundNumber, turnNumber, seat]));
  h.update(encodeTurnPlan(steps));
  h.update(salt);
  return h.digest();
}

function decodeConfig(data) {
  let o = 8;
  const admin = new PublicKey(data.subarray(o, o + 32));
  o += 32;
  const treasury = new PublicKey(data.subarray(o, o + 32));
  o += 32;
  const outfitCollection = new PublicKey(data.subarray(o, o + 32));
  o += 32;
  const feeBps = data.readUInt16LE(o);
  o += 2;
  const joinTimeoutSecs = data.readUInt32LE(o);
  o += 4;
  const turnTimeoutSecs = data.readUInt32LE(o);
  o += 4;
  const paused = data[o] !== 0;
  return { admin, treasury, outfitCollection, feeBps, joinTimeoutSecs, turnTimeoutSecs, paused };
}

function decodeMatchSummary(data) {
  let o = 8;
  const matchId = data.readBigUInt64LE(o);
  o += 8;
  const lifecycle = data[o++]; // 0=Waiting, 1=Active, 2=Settled, 3=Cancelled, 4=ClosedByTimeout
  const phase = data[o++]; // 0=AwaitingLocks, 1=AwaitingReveals
  const p0 = new PublicKey(data.subarray(o, o + 32));
  o += 32;
  const p1 = new PublicKey(data.subarray(o, o + 32));
  o += 32;
  o += 40 * 2; // session_keys: [SessionAuth; 2] (32 + 8 each)
  const equipped = [data[o++], data[o++]];
  const wagerLamports = data.readBigUInt64LE(o);
  o += 8;
  const feeBps = data.readUInt16LE(o);
  o += 2;
  const treasury = new PublicKey(data.subarray(o, o + 32));
  o += 32;
  const turnTimeoutSecs = data.readUInt32LE(o);
  o += 4;
  const joinDeadline = Number(data.readBigInt64LE(o));
  o += 8;
  const turnDeadline = Number(data.readBigInt64LE(o));
  o += 8;
  o += 64; // commits
  const hasCommitted = [data[o++] !== 0, data[o++] !== 0];
  // Skip Option<TurnPlan> x2
  for (let i = 0; i < 2; i++) {
    if (data[o++] !== 0) {
      const stepsLen = data.readUInt32LE(o);
      o += 4 + stepsLen;
      if (data[o++] !== 0) {
        const ab = data[o++];
        if (ab === 0 || ab === 1 || ab === 3 || ab === 4) o += 2;
        else if (ab === 2) o += 1;
      }
    }
  }
  o += 64; // revealed_salts
  o += 19; // Ruleset (19 bytes)
  const roundNumber = data[o++];
  const catScores = [data[o++], data[o++]];
  const turnNumber = data[o++];
  const catSpeed = data[o++];
  const catPos = [data[o++], data[o++]];
  const mousePos = [data[o++], data[o++]];
  o += 1 + 6; // mouse_bonus_moves + cat_abilities
  const bw = data[o++];
  const bh = data[o++];
  const cellsLen = data.readUInt32LE(o);
  o += 4;
  for (let i = 0; i < cellsLen; i++) {
    const tag = data[o++];
    if (tag !== 0) o += 1;
  }
  const rsTag = data[o++];
  if (rsTag === 1) o += 2;
  else if (rsTag === 2) o += 1;
  const outcomeTag = data[o++];
  const winningSeat = outcomeTag === 1 ? data[o++] : null;
  const settled = data[o++] !== 0;

  return {
    matchId,
    lifecycle,
    phase,
    players: [p0, p1],
    equipped,
    wagerLamports,
    feeBps,
    treasury,
    turnTimeoutSecs,
    joinDeadline,
    turnDeadline,
    hasCommitted,
    roundNumber,
    catScores,
    turnNumber,
    catSpeed,
    catPos,
    mousePos,
    outcomeTag,
    winningSeat,
    settled,
  };
}

function loadFunderWallet() {
  const walletPath =
    process.env.ANCHOR_WALLET || path.join(os.homedir(), ".config/solana/id.json");
  const raw = JSON.parse(fs.readFileSync(walletPath, "utf8"));
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

function buildCreateMatchIx({
  creator,
  matchId,
  wagerLamports,
  rulesetBuf,
  sessionKey,
  sessionExpiresAt,
  equippedOutfit,
  outfitAsset,
}) {
  const configPda = deriveConfigPda();
  const matchPda = deriveMatchPda(creator, matchId);
  const vaultPda = deriveVaultPda(matchPda);
  const head = Buffer.alloc(16);
  head.writeBigUInt64LE(BigInt(matchId), 0);
  head.writeBigUInt64LE(BigInt(wagerLamports), 8);
  const exp = Buffer.alloc(8);
  exp.writeBigInt64LE(BigInt(sessionExpiresAt), 0);
  const data = Buffer.concat([
    anchorDisc("create_match"),
    head,
    rulesetBuf,
    sessionKey.toBuffer(),
    exp,
    Buffer.from([equippedOutfit]),
  ]);

  return {
    matchPda,
    vaultPda,
    ix: new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: creator, isSigner: true, isWritable: true },
        { pubkey: configPda, isSigner: false, isWritable: false },
        { pubkey: matchPda, isSigner: false, isWritable: true },
        { pubkey: vaultPda, isSigner: false, isWritable: true },
        { pubkey: outfitAsset || PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    }),
  };
}

function buildJoinMatchIx({
  opponent,
  matchPda,
  sessionKey,
  sessionExpiresAt,
  equippedOutfit,
  outfitAsset,
}) {
  const configPda = deriveConfigPda();
  const vaultPda = deriveVaultPda(matchPda);
  const exp = Buffer.alloc(8);
  exp.writeBigInt64LE(BigInt(sessionExpiresAt), 0);
  const data = Buffer.concat([
    anchorDisc("join_match"),
    sessionKey.toBuffer(),
    exp,
    Buffer.from([equippedOutfit]),
  ]);

  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: opponent, isSigner: true, isWritable: true },
      { pubkey: configPda, isSigner: false, isWritable: false },
      { pubkey: matchPda, isSigner: false, isWritable: true },
      { pubkey: vaultPda, isSigner: false, isWritable: true },
      { pubkey: outfitAsset || PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

async function expectTxFail(fn, label) {
  try {
    await fn();
  } catch {
    return;
  }
  throw new Error(`Expected failure but succeeded: ${label}`);
}

const results = [];
async function runStep(name, fn) {
  const t0 = Date.now();
  const detail = await fn();
  const ms = Date.now() - t0;
  results.push({ name, ms, detail });
  console.log(`  \x1b[32m✓\x1b[0m ${name} \x1b[90m(${ms}ms)\x1b[0m`);
  if (detail) console.log(`    \x1b[36m${detail}\x1b[0m`);
}

async function main() {
  const connection = new Connection(RPC_URL, "confirmed");
  const funder = loadFunderWallet();
  const creator = Keypair.generate();
  const opponent = Keypair.generate();
  const sponsor = Keypair.generate();
  const sessionA = Keypair.generate();
  const sessionB = Keypair.generate();
  const outfitAsset = Keypair.generate();

  console.log("\n======================================================================");
  console.log("  CAT & MOUSE — LIVE SOLANA DEVNET E2E INTEGRATION TEST SUITE");
  console.log("======================================================================");
  console.log(`  Cluster:    ${RPC_URL}`);
  console.log(`  Program ID: ${PROGRAM_ID.toBase58()}`);
  console.log(`  Funder:     ${funder.publicKey.toBase58()}\n`);

  // Fund ephemeral test wallets cleanly from deployer wallet (and sweep back at the end!)
  await sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: funder.publicKey,
        toPubkey: creator.publicKey,
        lamports: Math.round(0.06 * LAMPORTS_PER_SOL),
      }),
      SystemProgram.transfer({
        fromPubkey: funder.publicKey,
        toPubkey: opponent.publicKey,
        lamports: Math.round(0.02 * LAMPORTS_PER_SOL),
      }),
      SystemProgram.transfer({
        fromPubkey: funder.publicKey,
        toPubkey: sponsor.publicKey,
        lamports: Math.round(0.01 * LAMPORTS_PER_SOL),
      }),
    ),
    [funder],
    { commitment: "confirmed" },
  );

  let cfg;
  const baseId = BigInt(Date.now());
  const nowSec = Math.floor(Date.now() / 1000);
  let timeoutMatchPda;
  let timeoutVaultPda;
  let timeoutDeadline = 0;

  try {
    // 1. UC-01: Verify live GlobalConfig + Metaplex Core collection on Devnet
    await runStep("UC-01  Verify live GlobalConfig PDA & Metaplex Core Collection on Devnet", async () => {
      const configPda = deriveConfigPda();
      const info = await connection.getAccountInfo(configPda);
      assert.ok(info, "GlobalConfig must exist on Devnet");
      cfg = decodeConfig(Buffer.from(info.data));
      assert.equal(cfg.paused, false);
      const colInfo = await connection.getAccountInfo(cfg.outfitCollection);
      assert.ok(colInfo, "Metaplex Core outfit_collection must exist");
      assert.equal(colInfo.owner.toBase58(), MPL_CORE_PROGRAM_ID.toBase58());
      return `config=${configPda.toBase58()} | collection=${cfg.outfitCollection.toBase58()} | fee=${cfg.feeBps}bps`;
    });

    // 2. Pre-open UC-08 timeout match early so its 60s turn clock ticks while UC-02..UC-07 run!
    await runStep("UC-08a Open active wagered match (0.001 SOL) & have Opponent lock while Creator stalls", async () => {
      const wager = 1_000_000n;
      const { ix: createIx, matchPda, vaultPda } = buildCreateMatchIx({
        creator: creator.publicKey,
        matchId: baseId + 80n,
        wagerLamports: wager,
        rulesetBuf: encodeRulesetCustomClassic(),
        sessionKey: PublicKey.default,
        sessionExpiresAt: 0,
        equippedOutfit: 0,
        outfitAsset: null,
      });
      const joinIx = buildJoinMatchIx({
        opponent: opponent.publicKey,
        matchPda,
        sessionKey: PublicKey.default,
        sessionExpiresAt: 0,
        equippedOutfit: 0,
        outfitAsset: null,
      });
      const oppCommit = computeCommitment(matchPda, 1, 1, 1, [DIR.Stay], Buffer.alloc(32, 7));
      const lockIx = new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: opponent.publicKey, isSigner: true, isWritable: false },
          { pubkey: matchPda, isSigner: false, isWritable: true },
        ],
        data: Buffer.concat([anchorDisc("lock_turn"), Buffer.from([1]), oppCommit]),
      });

      const sig = await sendAndConfirmTransaction(
        connection,
        new Transaction().add(createIx, joinIx, lockIx),
        [creator, opponent],
        { commitment: "confirmed" },
      );
      timeoutMatchPda = matchPda;
      timeoutVaultPda = vaultPda;
      const acc = await connection.getAccountInfo(matchPda);
      timeoutDeadline = decodeMatchSummary(Buffer.from(acc.data)).turnDeadline;

      // Also verify premature timeout claim BEFORE deadline is refused!
      const earlyClaimIx = new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: opponent.publicKey, isSigner: true, isWritable: false },
          { pubkey: matchPda, isSigner: false, isWritable: true },
          { pubkey: vaultPda, isSigner: false, isWritable: true },
          { pubkey: creator.publicKey, isSigner: false, isWritable: true },
          { pubkey: opponent.publicKey, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: anchorDisc("claim_timeout"),
      });
      await expectTxFail(
        () => sendAndConfirmTransaction(connection, new Transaction().add(earlyClaimIx), [opponent]),
        "early claim_timeout before deadline",
      );

      return `match=${matchPda.toBase58()} | tx=${sig}`;
    });

    // 3. UC-02: Mint real Metaplex Core starter outfit NFT (Chef Toque #1) & verify GitHub Pages metadata URI + reject duplicate
    await runStep("UC-02  Mint Metaplex Core Chef Toque NFT on Devnet & reject duplicate claim", async () => {
      const configPda = deriveConfigPda();
      const receiptPda = deriveOutfitClaimPda(creator.publicKey);
      const claimIx = new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: creator.publicKey, isSigner: true, isWritable: true },
          { pubkey: configPda, isSigner: false, isWritable: false },
          { pubkey: receiptPda, isSigner: false, isWritable: true },
          { pubkey: outfitAsset.publicKey, isSigner: true, isWritable: true },
          { pubkey: cfg.outfitCollection, isSigner: false, isWritable: true },
          { pubkey: MPL_CORE_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([anchorDisc("claim_starter_outfit"), Buffer.from([1])]),
      });

      const sig = await sendAndConfirmTransaction(
        connection,
        new Transaction().add(claimIx),
        [creator, outfitAsset],
        { commitment: "confirmed" },
      );

      const assetInfo = await connection.getAccountInfo(outfitAsset.publicKey);
      assert.ok(assetInfo, "mpl-core asset created");
      assert.equal(assetInfo.owner.toBase58(), MPL_CORE_PROGRAM_ID.toBase58());
      const assetText = Buffer.from(assetInfo.data).toString("utf8");
      assert.ok(
        assetText.includes("https://rasty-sketch.github.io/cat-mouse-game/metadata/chef-toque.json"),
        "asset URI must point to live GitHub Pages metadata",
      );

      // Duplicate claim by same wallet MUST fail
      const secondAsset = Keypair.generate();
      const dupIx = new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: creator.publicKey, isSigner: true, isWritable: true },
          { pubkey: configPda, isSigner: false, isWritable: false },
          { pubkey: receiptPda, isSigner: false, isWritable: true },
          { pubkey: secondAsset.publicKey, isSigner: true, isWritable: true },
          { pubkey: cfg.outfitCollection, isSigner: false, isWritable: true },
          { pubkey: MPL_CORE_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([anchorDisc("claim_starter_outfit"), Buffer.from([2])]),
      });
      await expectTxFail(
        () => sendAndConfirmTransaction(connection, new Transaction().add(dupIx), [creator, secondAsset]),
        "duplicate starter outfit claim",
      );

      return `asset=${outfitAsset.publicKey.toBase58()} | tx=${sig}`;
    });

    // 4. UC-03 & UC-04: Open wagered match (0.002 SOL) equipping minted NFT + Session Keys + refuse style spoofing & low wager
    let mainMatchPda;
    let mainVaultPda;
    await runStep("UC-03/04 Create & join 0.002 SOL match with mpl-core NFT + Session Keys (+ refusal checks)", async () => {
      // Refusal 1: Non-zero wager below 1,000,000 lamports rejected
      const { ix: lowWagerIx } = buildCreateMatchIx({
        creator: creator.publicKey,
        matchId: baseId + 1n,
        wagerLamports: 500_000n,
        rulesetBuf: encodeRulesetCustomClassic(),
        sessionKey: sessionA.publicKey,
        sessionExpiresAt: nowSec + 3600,
        equippedOutfit: 0,
        outfitAsset: null,
      });
      await expectTxFail(
        () => sendAndConfirmTransaction(connection, new Transaction().add(lowWagerIx), [creator]),
        "wager below minimum",
      );

      // Refusal 2: Style spoofing (claiming style #2 with Chef Toque #1 asset) rejected
      const { ix: spoofIx } = buildCreateMatchIx({
        creator: creator.publicKey,
        matchId: baseId + 2n,
        wagerLamports: 0n,
        rulesetBuf: encodeRulesetCustomClassic(),
        sessionKey: sessionA.publicKey,
        sessionExpiresAt: nowSec + 3600,
        equippedOutfit: 2,
        outfitAsset: outfitAsset.publicKey,
      });
      await expectTxFail(
        () => sendAndConfirmTransaction(connection, new Transaction().add(spoofIx), [creator]),
        "outfit style spoofing",
      );

      const wager = 2_000_000n;
      const created = buildCreateMatchIx({
        creator: creator.publicKey,
        matchId: baseId + 10n,
        wagerLamports: wager,
        rulesetBuf: encodeRulesetCustomClassic(),
        sessionKey: sessionA.publicKey,
        sessionExpiresAt: nowSec + 3600,
        equippedOutfit: 1,
        outfitAsset: outfitAsset.publicKey,
      });
      mainMatchPda = created.matchPda;
      mainVaultPda = created.vaultPda;

      const sigCreate = await sendAndConfirmTransaction(
        connection,
        new Transaction().add(created.ix),
        [creator],
        { commitment: "confirmed" },
      );
      assert.equal(await connection.getBalance(mainVaultPda), 2_000_000);

      const joinIx = buildJoinMatchIx({
        opponent: opponent.publicKey,
        matchPda: mainMatchPda,
        sessionKey: sessionB.publicKey,
        sessionExpiresAt: nowSec + 3600,
        equippedOutfit: 0,
        outfitAsset: null,
      });
      const sigJoin = await sendAndConfirmTransaction(
        connection,
        new Transaction().add(joinIx),
        [opponent],
        { commitment: "confirmed" },
      );
      assert.equal(await connection.getBalance(mainVaultPda), 4_000_000);
      return `match=${mainMatchPda.toBase58()} | create=${sigCreate.slice(0, 14)}.. | join=${sigJoin.slice(0, 14)}..`;
    });

    // 5. UC-05 & UC-06: Play full 2-round match via session-key batch_lock_turns + batch_reveal_turns + automatic 0.004 SOL payout!
    await runStep("UC-05/06 Complete 2-round match via Session-Key batching & verify auto 0.004 SOL payout", async () => {
      const creatorBalBeforeSettle = await connection.getBalance(creator.publicKey);
      let finalRevealSig = "";

      const playBatchedTurn = async (round, turn, p0Steps, p1Steps, saltByte) => {
        const s0 = Buffer.alloc(32, saltByte);
        const s1 = Buffer.alloc(32, saltByte + 1);
        const c0 = computeCommitment(mainMatchPda, round, turn, 0, p0Steps, s0);
        const c1 = computeCommitment(mainMatchPda, round, turn, 1, p1Steps, s1);

        const batchLockIx = new TransactionInstruction({
          programId: PROGRAM_ID,
          keys: [
            { pubkey: sponsor.publicKey, isSigner: true, isWritable: true },
            { pubkey: sessionA.publicKey, isSigner: true, isWritable: false },
            { pubkey: sessionB.publicKey, isSigner: true, isWritable: false },
            { pubkey: mainMatchPda, isSigner: false, isWritable: true },
          ],
          data: Buffer.concat([anchorDisc("batch_lock_turns"), c0, c1]),
        });
        await sendAndConfirmTransaction(
          connection,
          new Transaction().add(batchLockIx),
          [sponsor, sessionA, sessionB],
          { commitment: "confirmed" },
        );

        // On Turn 1 of Round 1, prove tampered salt is rejected before revealing validly
        if (round === 1 && turn === 1) {
          const badSaltIx = new TransactionInstruction({
            programId: PROGRAM_ID,
            keys: [
              { pubkey: sponsor.publicKey, isSigner: true, isWritable: true },
              { pubkey: sessionA.publicKey, isSigner: true, isWritable: false },
              { pubkey: sessionB.publicKey, isSigner: true, isWritable: false },
              { pubkey: mainMatchPda, isSigner: false, isWritable: true },
              { pubkey: mainVaultPda, isSigner: false, isWritable: true },
              { pubkey: creator.publicKey, isSigner: false, isWritable: true },
              { pubkey: opponent.publicKey, isSigner: false, isWritable: true },
              { pubkey: cfg.treasury, isSigner: false, isWritable: true },
              { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
            ],
            data: Buffer.concat([
              anchorDisc("batch_reveal_turns"),
              encodeTurnPlan(p0Steps),
              Buffer.alloc(32, 255),
              encodeTurnPlan(p1Steps),
              s1,
            ]),
          });
          await expectTxFail(
            () =>
              sendAndConfirmTransaction(
                connection,
                new Transaction().add(badSaltIx),
                [sponsor, sessionA, sessionB],
              ),
            "tampered reveal salt",
          );
        }

        const batchRevealIx = new TransactionInstruction({
          programId: PROGRAM_ID,
          keys: [
            { pubkey: sponsor.publicKey, isSigner: true, isWritable: true },
            { pubkey: sessionA.publicKey, isSigner: true, isWritable: false },
            { pubkey: sessionB.publicKey, isSigner: true, isWritable: false },
            { pubkey: mainMatchPda, isSigner: false, isWritable: true },
            { pubkey: mainVaultPda, isSigner: false, isWritable: true },
            { pubkey: creator.publicKey, isSigner: false, isWritable: true },
            { pubkey: opponent.publicKey, isSigner: false, isWritable: true },
            { pubkey: cfg.treasury, isSigner: false, isWritable: true },
            { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
          ],
          data: Buffer.concat([
            anchorDisc("batch_reveal_turns"),
            encodeTurnPlan(p0Steps),
            s0,
            encodeTurnPlan(p1Steps),
            s1,
          ]),
        });
        finalRevealSig = await sendAndConfirmTransaction(
          connection,
          new Transaction().add(batchRevealIx),
          [sponsor, sessionA, sessionB],
          { commitment: "confirmed" },
        );
      };

      // Round 1: Seat 0 (Cat at 0,0) catches Seat 1 (Mouse at 0,3) on Turn 2 via crossing!
      // T1: Cat Right->(0,1), Mouse Left->(0,2)
      await playBatchedTurn(1, 1, [DIR.Right], [DIR.Left], 11);
      // T2: Cat Right->(0,2), Mouse Left->(0,1) => CrossedPaths catch on Turn 2! Roles swap into Round 2!
      await playBatchedTurn(1, 2, [DIR.Right], [DIR.Left], 21);

      const midAcc = await connection.getAccountInfo(mainMatchPda);
      const mid = decodeMatchSummary(Buffer.from(midAcc.data));
      assert.equal(mid.roundNumber, 2, "must swap roles into Round 2");
      assert.equal(mid.catScores[0], 2, "Seat 0 caught in 2 turns");

      // Round 2: Seat 1 (Cat at 0,0) catches Seat 0 (Mouse at 0,3) on Turn 3 (slower than 2 -> Seat 0 wins!)
      // T1: Seat 1 Right->(0,1), Seat 0 Stay (0,3)
      await playBatchedTurn(2, 1, [DIR.Stay], [DIR.Right], 31);
      // T2: Seat 1 Right->(0,2), Seat 0 Stay (0,3)
      await playBatchedTurn(2, 2, [DIR.Stay], [DIR.Right], 41);
      // T3: Seat 1 Right->(0,3), Seat 0 Stay (0,3) => DirectCollision catch on Turn 3 -> Seat 0 wins (2 < 3)!
      await playBatchedTurn(2, 3, [DIR.Stay], [DIR.Right], 51);

      const endAcc = await connection.getAccountInfo(mainMatchPda);
      const end = decodeMatchSummary(Buffer.from(endAcc.data));
      assert.equal(end.lifecycle, 2, "MatchLifecycle::Settled");
      assert.equal(end.settled, true);
      assert.deepEqual(end.catScores, [2, 3]);
      assert.equal(end.outcomeTag, 1);
      assert.equal(end.winningSeat, 0);
      assert.equal(await connection.getBalance(mainVaultPda), 0, "vault drained");

      const creatorBalAfter = await connection.getBalance(creator.publicKey);
      assert.equal(
        creatorBalAfter - creatorBalBeforeSettle,
        4_000_000,
        "Creator received exact 0.004 SOL pot automatically with zero main-wallet popups",
      );
      return `scores=[2,3] | winner=Seat0 (+0.004 SOL) | settleTx=${finalRevealSig}`;
    });

    // 6. UC-07: Cancel unmatched wagered challenge & verify 100% refund
    await runStep("UC-07  Cancel unmatched 0.001 SOL challenge & verify 100% stake refund", async () => {
      const created = buildCreateMatchIx({
        creator: creator.publicKey,
        matchId: baseId + 70n,
        wagerLamports: 1_000_000n,
        rulesetBuf: encodeRulesetCustomClassic(),
        sessionKey: PublicKey.default,
        sessionExpiresAt: 0,
        equippedOutfit: 0,
        outfitAsset: null,
      });
      await sendAndConfirmTransaction(connection, new Transaction().add(created.ix), [creator], {
        commitment: "confirmed",
      });
      assert.equal(await connection.getBalance(created.vaultPda), 1_000_000);

      const balBeforeCancel = await connection.getBalance(creator.publicKey);
      const cancelIx = new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: creator.publicKey, isSigner: true, isWritable: true },
          { pubkey: created.matchPda, isSigner: false, isWritable: true },
          { pubkey: created.vaultPda, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: anchorDisc("cancel_match"),
      });
      const sig = await sendAndConfirmTransaction(
        connection,
        new Transaction().add(cancelIx),
        [sponsor, creator],
        { commitment: "confirmed" },
      );
      assert.equal(await connection.getBalance(created.vaultPda), 0);
      assert.equal(await connection.getBalance(creator.publicKey) - balBeforeCancel, 1_000_000);
      return `refunded=+0.001 SOL | cancelTx=${sig}`;
    });

    // 7. UC-08b: Wait for remaining seconds on UC-08a turn_deadline & claim real Devnet forfeit payout!
    await runStep("UC-08b Claim live timeout forfeit on Devnet past turn_deadline (+0.002 SOL pot)", async () => {
      // Wait until Devnet blockTime > timeoutDeadline
      while (true) {
        const slot = await connection.getSlot("confirmed");
        const blockTime = await connection.getBlockTime(slot);
        const nowChain = blockTime ?? Math.floor(Date.now() / 1000);
        const remaining = timeoutDeadline - nowChain + 2;
        if (remaining <= 0) break;
        await new Promise((r) => setTimeout(r, Math.min(remaining * 1000, 5000)));
      }

      const oppBefore = await connection.getBalance(opponent.publicKey);
      const claimIx = new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: opponent.publicKey, isSigner: true, isWritable: false },
          { pubkey: timeoutMatchPda, isSigner: false, isWritable: true },
          { pubkey: timeoutVaultPda, isSigner: false, isWritable: true },
          { pubkey: creator.publicKey, isSigner: false, isWritable: true },
          { pubkey: opponent.publicKey, isSigner: false, isWritable: true },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: anchorDisc("claim_timeout"),
      });
      const sig = await sendAndConfirmTransaction(
        connection,
        new Transaction().add(claimIx),
        [sponsor, opponent],
        { commitment: "confirmed" },
      );

      assert.equal(await connection.getBalance(timeoutVaultPda), 0);
      assert.equal(
        await connection.getBalance(opponent.publicKey) - oppBefore,
        2_000_000,
        "Opponent receives full 0.002 SOL forfeit pot with zero fee",
      );
      return `forfeitWinner=Opponent (+0.002 SOL) | claimTx=${sig}`;
    });

    console.log("\n======================================================================");
    console.log(`  ALL ${results.length}/${results.length} LIVE SOLANA DEVNET TESTS PASSED!`);
    console.log("======================================================================\n");
  } finally {
    // Reclaim unused lamports from ephemeral wallets back to funder
    for (const kp of [creator, opponent, sponsor]) {
      try {
        const bal = await connection.getBalance(kp.publicKey);
        if (bal > 10_000) {
          await sendAndConfirmTransaction(
            connection,
            new Transaction().add(
              SystemProgram.transfer({
                fromPubkey: kp.publicKey,
                toPubkey: funder.publicKey,
                lamports: bal - 5_000,
              }),
            ),
            [kp],
            { commitment: "confirmed" },
          );
        }
      } catch {
        // Best-effort cleanup
      }
    }
  }
}

main().catch((err) => {
  console.error("\nDEVNET E2E TEST FAILED:", err);
  process.exit(1);
});
