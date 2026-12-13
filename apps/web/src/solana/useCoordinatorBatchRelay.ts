import { useEffect, useRef } from "react";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import type { WalletContextState } from "@solana/wallet-adapter-react";
import { coordinatorSocket } from "./coordinatorClient";
import {
  buildBatchLockTurnsIx,
  buildBatchRevealTurnsIx,
  verifyRelayedBatchTxForSeatOne,
} from "./borshCodec";
import { useGameStore } from "../store/gameStore";
import { getOrCreateMatchSessionKey, hexToBytes, loadCommitSecret } from "./sessionVault";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Coordinates popup-free multi-party Session Key partial signing for `batch_lock_turns`
 * and `batch_reveal_turns` (`UC-05`, `UC-06`) across Seat 0, Seat 1, and Coordinator fee_payer,
 * plus live matchmaking room handoffs and on-chain account subscriptions.
 */
export function useCoordinatorBatchRelay(
  connection: Connection,
  wallet: WalletContextState,
): void {
  const onchainMatchPda = useGameStore((s) => s.onchainMatchPda);
  const onchainRoomId = useGameStore((s) => s.onchainRoomId);
  const inMatchmakingQueue = useGameStore((s) => s.inMatchmakingQueue);
  const syncOnChainMatchAccount = useGameStore((s) => s.syncOnChainMatchAccount);

  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const walletKeyStr = wallet.publicKey?.toBase58() ?? null;

  // Dedupe guard preventing double batch assembly / double submission per (room, phase, round, turn)
  const inflightBatchKeysRef = useRef<Set<string>>(new Set());

  // 1) Solana on-chain account change subscription (active whenever viewing/playing an on-chain match)
  useEffect(() => {
    if (!onchainMatchPda) return;
    let pk: PublicKey;
    try {
      pk = new PublicKey(onchainMatchPda);
    } catch {
      return;
    }

    const subId = connection.onAccountChange(
      pk,
      () => {
        void syncOnChainMatchAccount(connection, onchainMatchPda, walletRef.current.publicKey);
      },
      "confirmed",
    );

    return () => {
      void connection.removeAccountChangeListener(subId);
    };
  }, [connection, onchainMatchPda, syncOnChainMatchAccount, walletKeyStr]);

  // 2) Coordinator WebSocket relay (active for match rooms AND matchmaking queue before matchPda exists!)
  useEffect(() => {
    if (!onchainMatchPda && !onchainRoomId && !inMatchmakingQueue) return;
    coordinatorSocket.connect();

    const unsubWs = coordinatorSocket.onEvent((ev) => {
      void (async () => {
        const store = useGameStore.getState();
        const activeWallet = walletRef.current;
        const myPubkey = activeWallet.publicKey;

        try {
          // Handle late subscription after creator already announced the match PDA
          if (
            ev.type === "room_subscribed" &&
            ev.match_pubkey &&
            !store.onchainMatchPda &&
            myPubkey
          ) {
            await store.syncOnChainMatchAccount(connection, ev.match_pubkey, myPubkey);
            const updated = useGameStore.getState();
            if (
              updated.onchainDecoded?.lifecycle === "waiting_for_opponent" &&
              !updated.onchainDecoded.players[0].equals(myPubkey)
            ) {
              await store.joinOnChainChallenge(connection, activeWallet, ev.match_pubkey, ev.room_id);
            }
          }

          if (ev.type === "match_ready_to_join" && myPubkey) {
            if (ev.creator !== myPubkey.toBase58() && store.onchainMatchPda !== ev.match_pubkey) {
              await store.joinOnChainChallenge(connection, activeWallet, ev.match_pubkey, ev.room_id);
            }
          }

          if (ev.type === "peer_locked_intent") {
            if (ev.seat !== store.localSeat) {
              useGameStore.setState({ peerIntentStatus: "Opponent locked a hidden move!" });
            }
          }

          // Seat 0 builds unsigned batch_lock_turns tx, partial-signs with SessionKey0, relays to Seat 1
          if (
            ev.type === "batch_lock_ready" &&
            store.localSeat === 0 &&
            myPubkey &&
            store.onchainMatchPda &&
            coordinatorSocket.feePayerPubkey
          ) {
            const key = `s0:lock:${ev.room_id}:r${ev.round_number}:t${ev.turn_number}`;
            if (inflightBatchKeysRef.current.has(key)) return;
            inflightBatchKeysRef.current.add(key);

            try {
              const feePayer = new PublicKey(coordinatorSocket.feePayerPubkey);
              const matchPda = new PublicKey(store.onchainMatchPda);
              const sessionKp = await getOrCreateMatchSessionKey(
                myPubkey.toBase58(),
                matchPda.toBase58(),
              );
              const ix = await buildBatchLockTurnsIx({
                feePayer,
                seatZeroSigner: new PublicKey(ev.seat_zero_signer),
                seatOneSigner: new PublicKey(ev.seat_one_signer),
                matchPda,
                commitmentZero: hexToBytes(ev.commitment_zero_hex),
                commitmentOne: hexToBytes(ev.commitment_one_hex),
              });

              const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
              const tx = new Transaction({ feePayer, blockhash, lastValidBlockHeight }).add(ix);
              tx.partialSign(sessionKp);

              const raw = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
              coordinatorSocket.send({
                type: "relay_partial_batch_tx",
                room_id: ev.room_id,
                phase: "lock",
                round_number: ev.round_number,
                turn_number: ev.turn_number,
                partial_tx_base64: bytesToBase64(raw),
              });
            } catch (err) {
              inflightBatchKeysRef.current.delete(key);
              throw err;
            }
          }

          // Seat 1 verifies relayed batch tx integrity, adds SessionKey1 signature, asks Coordinator to co-sign & submits!
          if (
            ev.type === "partial_batch_tx_relayed" &&
            store.localSeat === 1 &&
            myPubkey &&
            store.onchainMatchPda
          ) {
            const key = `s1:${ev.phase}:${ev.room_id}:r${ev.round_number}:t${ev.turn_number}`;
            if (inflightBatchKeysRef.current.has(key)) return;
            inflightBatchKeysRef.current.add(key);

            try {
              const matchPda = new PublicKey(store.onchainMatchPda);
              const sessionKp = await getOrCreateMatchSessionKey(
                myPubkey.toBase58(),
                matchPda.toBase58(),
              );
              const saved = await loadCommitSecret(
                matchPda.toBase58(),
                ev.round_number,
                ev.turn_number,
                1,
              );
              if (!saved) {
                throw new Error(
                  "Local commit secret missing for this turn — use manual wallet fallback if needed.",
                );
              }

              const tx = Transaction.from(base64ToBytes(ev.partial_tx_base64));
              await verifyRelayedBatchTxForSeatOne({
                tx,
                phase: ev.phase,
                expectedMatchPda: matchPda,
                expectedSeatOneSigner: sessionKp.publicKey,
                expectedCommitmentOne: hexToBytes(saved.commitmentHex),
                expectedPlanOne: saved.plan,
                expectedSaltOne: hexToBytes(saved.saltHex),
              });

              tx.partialSign(sessionKp);

              const bothSignedB64 = bytesToBase64(
                tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
              );
              const fullSignedB64 = await coordinatorSocket.requestFeePayerCoSign(bothSignedB64);
              const sig = await connection.sendRawTransaction(base64ToBytes(fullSignedB64));
              await connection.confirmTransaction(sig, "confirmed");

              coordinatorSocket.send({
                type: "notify_turn_confirmed",
                room_id: ev.room_id,
                phase: ev.phase,
                tx_signature: sig,
              });
              await store.syncOnChainMatchAccount(
                connection,
                matchPda.toBase58(),
                myPubkey,
                ev.phase === "reveal" ? sig : undefined,
              );
            } catch (err) {
              inflightBatchKeysRef.current.delete(key);
              throw err;
            }
          }

          // Seat 0 builds batch_reveal_turns once both reveal intents arrive!
          if (
            ev.type === "batch_reveal_ready" &&
            store.localSeat === 0 &&
            myPubkey &&
            store.onchainMatchPda &&
            store.onchainDecoded &&
            coordinatorSocket.feePayerPubkey
          ) {
            const key = `s0:reveal:${ev.room_id}:r${ev.round_number}:t${ev.turn_number}`;
            if (inflightBatchKeysRef.current.has(key)) return;
            inflightBatchKeysRef.current.add(key);

            try {
              const feePayer = new PublicKey(coordinatorSocket.feePayerPubkey);
              const matchPda = new PublicKey(store.onchainMatchPda);
              const sessionKp = await getOrCreateMatchSessionKey(
                myPubkey.toBase58(),
                matchPda.toBase58(),
              );
              const ix = await buildBatchRevealTurnsIx({
                feePayer,
                seatZeroSigner: new PublicKey(ev.seat_zero_signer),
                seatOneSigner: new PublicKey(ev.seat_one_signer),
                matchPda,
                creatorWallet: store.onchainDecoded.players[0],
                opponentWallet: store.onchainDecoded.players[1],
                treasury: store.onchainDecoded.treasurySnapshot,
                planZero: ev.plan_zero,
                saltZero: hexToBytes(ev.salt_zero_hex),
                planOne: ev.plan_one,
                saltOne: hexToBytes(ev.salt_one_hex),
              });

              const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
              const tx = new Transaction({ feePayer, blockhash, lastValidBlockHeight }).add(ix);
              tx.partialSign(sessionKp);

              const raw = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
              coordinatorSocket.send({
                type: "relay_partial_batch_tx",
                room_id: ev.room_id,
                phase: "reveal",
                round_number: ev.round_number,
                turn_number: ev.turn_number,
                partial_tx_base64: bytesToBase64(raw),
              });
            } catch (err) {
              inflightBatchKeysRef.current.delete(key);
              throw err;
            }
          }

          if (ev.type === "turn_tx_confirmed" && store.onchainMatchPda) {
            useGameStore.setState({ peerIntentStatus: null, lastConfirmedTxSig: ev.tx_signature });
            await store.syncOnChainMatchAccount(
              connection,
              store.onchainMatchPda,
              myPubkey,
              ev.phase === "reveal" ? ev.tx_signature : undefined,
            );
          }

          if (ev.type === "error") {
            useGameStore.setState({
              chainStatusBanner: `Coordinator notice: ${ev.message}`,
            });
          }
        } catch (err) {
          useGameStore.setState({
            localLockSubmittedKey: null,
            chainStatusBanner: `Batch relay error: ${err instanceof Error ? err.message : String(err)} — you can use direct wallet fallback.`,
          });
        }
      })();
    });

    if (onchainRoomId) {
      coordinatorSocket.send({
        type: "subscribe_room",
        room_id: onchainRoomId,
        wallet: walletKeyStr,
      });
    }

    return () => {
      unsubWs();
    };
  }, [connection, inMatchmakingQueue, onchainMatchPda, onchainRoomId, walletKeyStr]);
}
