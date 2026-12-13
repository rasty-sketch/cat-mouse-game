#!/usr/bin/env node
/**
 * Admin CLI for Cat & Mouse GlobalConfig (`UC-01`) on Solana Devnet / Localnet.
 *
 * Usage (via pnpm from repo root):
 *   pnpm run config:status:devnet
 *   pnpm run config:init:devnet -- --fee-bps 0 --join-timeout 300 --turn-timeout 60
 *   pnpm --filter web exec node ../../scripts/manage-config.mjs update --url devnet --paused false
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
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

const PROGRAM_ID = new PublicKey(
  process.env.CAT_MOUSE_PROGRAM_ID || "BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v",
);
const MPL_CORE_PROGRAM_ID = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");

function anchorDiscriminator(ixName) {
  return crypto.createHash("sha256").update(`global:${ixName}`).digest().subarray(0, 8);
}

function encodeBorshString(str) {
  const bytes = Buffer.from(str, "utf8");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(bytes.length, 0);
  return Buffer.concat([len, bytes]);
}

function parseArgs(argv) {
  const cmd = argv[2] || "status";
  const opts = {};
  for (let i = 3; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        opts[key] = "true";
      } else {
        opts[key] = next;
        i++;
      }
    }
  }
  return { cmd, opts };
}

function resolveRpcUrl(urlArg) {
  if (!urlArg || urlArg === "devnet") return "https://api.devnet.solana.com";
  if (urlArg === "localnet" || urlArg === "localhost") return "http://127.0.0.1:8899";
  if (urlArg === "mainnet-beta") return "https://api.mainnet-beta.solana.com";
  return urlArg;
}

function loadWallet(walletArg) {
  const walletPath =
    walletArg || process.env.ANCHOR_WALLET || path.join(os.homedir(), ".config/solana/id.json");
  const resolved = walletPath.startsWith("~")
    ? path.join(os.homedir(), walletPath.slice(1))
    : walletPath;
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
  return { keypair: Keypair.fromSecretKey(Uint8Array.from(raw)), path: resolved };
}

function decodeConfig(data) {
  let offset = 8; // discriminator
  const admin = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const treasury = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const outfitCollection = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const feeBps = data.readUInt16LE(offset);
  offset += 2;
  const defaultJoinTimeoutSecs = data.readUInt32LE(offset);
  offset += 4;
  const defaultTurnTimeoutSecs = data.readUInt32LE(offset);
  offset += 4;
  const paused = data[offset] !== 0;
  offset += 1;
  const bump = data[offset];
  return {
    admin,
    treasury,
    outfitCollection,
    feeBps,
    defaultJoinTimeoutSecs,
    defaultTurnTimeoutSecs,
    paused,
    bump,
  };
}

async function main() {
  const { cmd, opts } = parseArgs(process.argv);
  const rpcUrl = resolveRpcUrl(opts.url || process.env.SOLANA_RPC_URL || "devnet");
  const connection = new Connection(rpcUrl, "confirmed");
  const [configPda] = PublicKey.findProgramAddressSync([Buffer.from("config")], PROGRAM_ID);

  console.log(`Cluster RPC: ${rpcUrl}`);
  console.log(`Program ID:  ${PROGRAM_ID.toBase58()}`);
  console.log(`Config PDA:  ${configPda.toBase58()}`);

  const progAcc = await connection.getAccountInfo(PROGRAM_ID);
  if (!progAcc || !progAcc.executable) {
    console.error("\nProgram is NOT deployed on this cluster yet.");
    console.error("Deploy first with:\n  anchor deploy --provider.cluster devnet");
    process.exit(1);
  }

  if (cmd === "status") {
    const cfgAcc = await connection.getAccountInfo(configPda);
    if (!cfgAcc) {
      console.log("\nGlobalConfig: NOT INITIALIZED");
      console.log("Run: pnpm run config:init:devnet");
      return;
    }
    const cfg = decodeConfig(Buffer.from(cfgAcc.data));
    const treasuryLamports = await connection.getBalance(cfg.treasury);
    console.log("\nGlobalConfig (Live):");
    console.log(`  admin:              ${cfg.admin.toBase58()}`);
    console.log(`  treasury:           ${cfg.treasury.toBase58()} (${(treasuryLamports / LAMPORTS_PER_SOL).toFixed(6)} SOL)`);
    console.log(`  outfit_collection:  ${cfg.outfitCollection.toBase58()}`);
    console.log(`  fee_bps:            ${cfg.feeBps} (${(cfg.feeBps / 100).toFixed(2)}%)`);
    console.log(`  join_timeout_secs:  ${cfg.defaultJoinTimeoutSecs}s`);
    console.log(`  turn_timeout_secs:  ${cfg.defaultTurnTimeoutSecs}s`);
    console.log(`  paused:             ${cfg.paused}`);
    if (treasuryLamports < 900_000) {
      console.warn("  WARNING: treasury has < 0.0009 SOL; pre-fund it before enabling non-zero fee_bps!");
    }
    return;
  }

  const { keypair: admin, path: walletPath } = loadWallet(opts.wallet);
  console.log(`Admin wallet: ${admin.publicKey.toBase58()} (${walletPath})`);

  if (cmd === "init") {
    const existing = await connection.getAccountInfo(configPda);
    if (existing) {
      console.error("GlobalConfig is already initialized on this cluster. Use `update` instead.");
      process.exit(1);
    }

    const treasury = opts.treasury ? new PublicKey(opts.treasury) : admin.publicKey;
    const feeBps = Number(opts["fee-bps"] ?? 0);
    const joinTimeout = Number(opts["join-timeout"] ?? 300);
    const turnTimeout = Number(opts["turn-timeout"] ?? 60);
    const collectionName = opts["collection-name"] || "Cat & Mouse Tabletop Outfits";
    const collectionUri =
      opts["collection-uri"] || "https://cat-mouse-game.vercel.app/metadata/collection.json";

    const collectionKp = Keypair.generate();
    const disc = anchorDiscriminator("initialize_config");
    const fixedBuf = Buffer.alloc(2 + 4 + 4);
    fixedBuf.writeUInt16LE(feeBps, 0);
    fixedBuf.writeUInt32LE(joinTimeout, 2);
    fixedBuf.writeUInt32LE(turnTimeout, 6);

    const data = Buffer.concat([
      disc,
      fixedBuf,
      encodeBorshString(collectionName),
      encodeBorshString(collectionUri),
    ]);

    const ix = new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: admin.publicKey, isSigner: true, isWritable: true },
        { pubkey: treasury, isSigner: false, isWritable: false },
        { pubkey: configPda, isSigner: false, isWritable: true },
        { pubkey: collectionKp.publicKey, isSigner: true, isWritable: true },
        { pubkey: MPL_CORE_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data,
    });

    const tx = new Transaction().add(ix);
    const sig = await sendAndConfirmTransaction(connection, tx, [admin, collectionKp], {
      commitment: "confirmed",
    });
    console.log(`\nInitialized GlobalConfig + Metaplex Core Collection!`);
    console.log(`  Tx signature:       ${sig}`);
    console.log(`  Outfit Collection:  ${collectionKp.publicKey.toBase58()}`);
    console.log(`  Treasury:           ${treasury.toBase58()}`);
    return;
  }

  if (cmd === "update") {
    const cfgAcc = await connection.getAccountInfo(configPda);
    if (!cfgAcc) {
      console.error("GlobalConfig is not initialized yet. Run `init` first.");
      process.exit(1);
    }
    const cur = decodeConfig(Buffer.from(cfgAcc.data));
    const treasury = opts.treasury ? new PublicKey(opts.treasury) : cur.treasury;
    const feeBps = opts["fee-bps"] !== undefined ? Number(opts["fee-bps"]) : cur.feeBps;
    const joinTimeout =
      opts["join-timeout"] !== undefined
        ? Number(opts["join-timeout"])
        : cur.defaultJoinTimeoutSecs;
    const turnTimeout =
      opts["turn-timeout"] !== undefined
        ? Number(opts["turn-timeout"])
        : cur.defaultTurnTimeoutSecs;
    const paused = opts.paused !== undefined ? opts.paused === "true" : cur.paused;

    const disc = anchorDiscriminator("update_config");
    const tail = Buffer.alloc(2 + 4 + 4 + 1);
    tail.writeUInt16LE(feeBps, 0);
    tail.writeUInt32LE(joinTimeout, 2);
    tail.writeUInt32LE(turnTimeout, 6);
    tail[10] = paused ? 1 : 0;

    const data = Buffer.concat([disc, treasury.toBuffer(), tail]);
    const ix = new TransactionInstruction({
      programId: PROGRAM_ID,
      keys: [
        { pubkey: admin.publicKey, isSigner: true, isWritable: false },
        { pubkey: configPda, isSigner: false, isWritable: true },
      ],
      data,
    });

    const sig = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [admin], {
      commitment: "confirmed",
    });
    console.log(`\nUpdated GlobalConfig! Tx: ${sig}`);
    return;
  }

  console.error(`Unknown command "${cmd}". Use: status | init | update`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
