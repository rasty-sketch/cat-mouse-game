import { useEffect, useRef } from "react";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import type { WalletContextState } from "@solana/wallet-adapter-react";
import { COORDINATOR_WS_URL, coordinatorSocket } from "./coordinatorClient";
import {
  buildBatchLockTurnsIx,
  buildBatchRevealTurnsIx,
  verifyRelayedBatchTxForSeatOne,
} from "./borshCodec";
import { useGameStore } from "../store/gameStore";
import { getOrCreateMatchSessionKey, hexToBytes, loadCommitSecret } from "./sessionVault";
import { resolveActiveMatchSigner } from "./guestWallet";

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
 * Coordinates:
 * 1. Persistent live connection to the Coordinator for real-time online count & open lobby queue
 * 2. Matchmaking room handoffs (auto-join + abort recovery + reconnect state replay)
 * 3. Popup-free multi-party Session Key partial signing for `batch_lock_turns` & `batch_reveal_turns`
 *    with automatic retry on transient blockhash/RPC hiccups
 * 4. Solana on-chain account subscriptions + lightweight polling safety net
 */
export function useCoordinatorBatchRelay(
  connection: Connection,
  wallet: WalletContextState,
): void {
  const sessionMode = useGameStore((s) => s.sessionMode);
  const onchainMatchPda = useGameStore((s) => s.onchainMatchPda);
  const onchainRoomId = useGameStore((s) => s.onchainRoomId);
  const onchainDecoded = useGameStore((s) => s.onchainDecoded);
  const usingGuestSigner = useGameStore((s) => s.usingGuestSigner);
  const syncOnChainMatchAccount = useGameStore((s) => s.syncOnChainMatchAccount);

  const walletRef = useRef(wallet);
  walletRef.current = wallet;
  const effectivePlayer = resolveActiveMatchSigner(wallet, onchainDecoded, usingGuestSigner);
  const walletKeyStr = effectivePlayer?.publicKey.toBase58() ?? wallet.publicKey?.toBase58() ?? null;

  // Dedupe guard preventing double batch assembly / submission per (seat, phase, room, round, turn)
  const inflightBatchKeysRef = useRef<Set<string>>(new Set());
  // Caps automatic retry attempts per (phase, room, round, turn) to prevent loops
  const retryCountRef = useRef<Map<string, number>>(new Map());
  // Prevents double auto-join attempts on the same match PDA
  const autoJoinedMatchRef = useRef<Set<string>>(new Set());

  // 1) Solana on-chain account change subscription + polling safety net while waiting on opponent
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
        const st = useGameStore.getState();
        const viewerPk =
          resolveActiveMatchSigner(walletRef.current, st.onchainDecoded, st.usingGuestSigner)
            ?.publicKey ?? walletRef.current.publicKey;
        void syncOnChainMatchAccount(connection, onchainMatchPda, viewerPk);
      },
      "confirmed",
    );

    return () => {
      void connection.removeAccountChangeListener(subId);
    };
  }, [connection, onchainMatchPda, syncOnChainMatchAccount, walletKeyStr]);

  // Lightweight 4s safety poll ONLY when an on-chain match is open/active in case Devnet WS silently drops
  useEffect(() => {
    if (sessionMode !== "onchain" || !onchainMatchPda) return;
    const isTerminal =
      onchainDecoded?.lifecycle === "settled" ||
      onchainDecoded?.lifecycle === "cancelled" ||
      onchainDecoded?.lifecycle === "closed_by_timeout";
    if (isTerminal) return;

    const timer = window.setInterval(() => {
      const st = useGameStore.getState();
      const viewerPk =
        resolveActiveMatchSigner(walletRef.current, st.onchainDecoded, st.usingGuestSigner)
          ?.publicKey ?? walletRef.current.publicKey;
      void syncOnChainMatchAccount(connection, onchainMatchPda, viewerPk);
    }, 4500);
    return () => window.clearInterval(timer);
  }, [connection, onchainDecoded?.lifecycle, onchainMatchPda, sessionMode, syncOnChainMatchAccount]);

  // 2) Always-on Coordinator WebSocket connection for live lobby, matchmaking & batch turn relay
  useEffect(() => {
    if (!COORDINATOR_WS_URL) return;
    coordinatorSocket.connect();

    const unsubStatus = coordinatorSocket.onStatusChange((connected, cosignEnabled) => {
      useGameStore.setState({
        coordinatorConnected: connected,
        coordinatorCosignEnabled: cosignEnabled,
      });
    });

    // Seed lobby immediately via HTTP while WS completes handshake
    void coordinatorSocket.fetchLobbySnapshot().then((snap) => {
      if (snap) {
        useGameStore.setState({
          onlineCount: snap.online_count,
          lobbyWaiting: snap.waiting,
        });
      }
    });

    const unsubWs = coordinatorSocket.onEvent((ev) => {
      void (async () => {
        const store = useGameStore.getState();
        const activeWallet = walletRef.current;
        const resolvedPlayer = resolveActiveMatchSigner(
          activeWallet,
          store.onchainDecoded,
          store.usingGuestSigner,
        );
        const myPubkey = resolvedPlayer?.publicKey ?? activeWallet.publicKey;
        const signerWallet = resolvedPlayer?.signer ?? activeWallet;

        try {
          if (ev.type === "welcome") {
            const initialCosign = Boolean(ev.cosign_enabled && ev.fee_payer_pubkey);
            useGameStore.setState({
              coordinatorConnected: true,
              coordinatorCosignEnabled: initialCosign,
              onlineCount: ev.online_count ?? store.onlineCount,
              lobbyWaiting: ev.waiting ?? store.lobbyWaiting,
            });
            // Client-side solvency check: verify fee-payer balance directly from the browser
            // so we display the live sponsored pool balance and fall back cleanly if dry.
            if (ev.fee_payer_pubkey) {
              void connection
                .getBalance(new PublicKey(ev.fee_payer_pubkey), "confirmed")
                .then((lamports) => {
                  const sol = lamports / 1e9;
                  const funded = lamports >= 50_000;
                  if (initialCosign && !funded) {
                    coordinatorSocket.cosignEnabled = false;
                  }
                  useGameStore.setState({
                    feePayerBalanceSol: sol,
                    coordinatorCosignEnabled: initialCosign && funded,
                  });
                })
                .catch(() => {});
            }
            return;
          }

          if (ev.type === "lobby_snapshot") {
            useGameStore.setState({
              onlineCount: ev.online_count,
              lobbyWaiting: ev.waiting,
            });
            return;
          }

          if (ev.type === "queue_waiting" && ev.entry_id) {
            useGameStore.setState({ queueEntryId: ev.entry_id });
            return;
          }

          if (ev.type === "peer_presence" && ev.room_id === store.onchainRoomId) {
            useGameStore.setState({ roomPeerCount: ev.peer_count });
            return;
          }

          if (ev.type === "match_setup_aborted" && ev.room_id === store.onchainRoomId) {
            // Never clobber an already-created or live on-chain match with a stale abort notice
            if (store.onchainMatchPda || store.onchainDecoded?.lifecycle === "active") {
              return;
            }
            useGameStore.setState({
              matchmakingPhase: "idle",
              matchedOpponentShort: null,
              chainStatusBanner: `${ev.reason} Open Match Setup to re-queue.`,
            });
            return;
          }

          // Handle late subscription after creator already announced the match PDA
          if (ev.type === "room_subscribed") {
            useGameStore.setState({ roomPeerCount: ev.peer_count });
            if (
              ev.match_pubkey &&
              !store.onchainMatchPda &&
              myPubkey &&
              !autoJoinedMatchRef.current.has(ev.match_pubkey)
            ) {
              // Claim dedupe slot SYNCHRONOUSLY before any await so match_ready_to_join cannot double-join!
              autoJoinedMatchRef.current.add(ev.match_pubkey);
              await store.syncOnChainMatchAccount(connection, ev.match_pubkey, myPubkey);
              const updated = useGameStore.getState();
              if (
                updated.onchainDecoded?.lifecycle === "waiting_for_opponent" &&
                !updated.onchainDecoded.players[0].equals(myPubkey)
              ) {
                useGameStore.setState({
                  matchmakingPhase: "matched_joining",
                  onchainMatchPda: ev.match_pubkey,
                  onchainRoomId: ev.room_id,
                });
                await store.joinOnChainChallenge(
                  connection,
                  signerWallet,
                  ev.match_pubkey,
                  ev.room_id,
                );
              }
            }
            return;
          }

          if (ev.type === "match_ready_to_join" && myPubkey) {
            if (
              ev.creator !== myPubkey.toBase58() &&
              store.onchainMatchPda !== ev.match_pubkey &&
              !autoJoinedMatchRef.current.has(ev.match_pubkey)
            ) {
              autoJoinedMatchRef.current.add(ev.match_pubkey);
              useGameStore.setState({
                matchmakingPhase: "matched_joining",
                sessionMode: "onchain",
                onchainMatchPda: ev.match_pubkey,
                onchainRoomId: ev.room_id,
              });
              await store.joinOnChainChallenge(
                connection,
                signerWallet,
                ev.match_pubkey,
                ev.room_id,
              );
            }
            return;
          }

          if (ev.type === "peer_locked_intent") {
            if (ev.seat !== store.localSeat && ev.room_id === store.onchainRoomId) {
              useGameStore.setState({ peerIntentStatus: "Opponent locked a hidden move!" });
            }
            return;
          }

          // Handle automatic batch retry when Seat 1 hit a transient RPC / blockhash error
          if (ev.type === "batch_retry_needed" && ev.room_id === store.onchainRoomId) {
            const s0Key = `s0:${ev.phase}:${ev.room_id}:r${ev.round_number}:t${ev.turn_number}`;
            const s1Key = `s1:${ev.phase}:${ev.room_id}:r${ev.round_number}:t${ev.turn_number}`;
            inflightBatchKeysRef.current.delete(s0Key);
            inflightBatchKeysRef.current.delete(s1Key);

            // If fee-payer is unfunded on Devnet, skip retry and expose direct wallet fallback immediately
            if (/Attempt to debit|insufficient lamports|no record of a prior credit/i.test(ev.error)) {
              coordinatorSocket.cosignEnabled = false;
              useGameStore.setState({
                coordinatorCosignEnabled: false,
                chainStatusBanner:
                  "Gasless relay fee-payer needs Devnet SOL — use the Lock/Reveal (Wallet) button to continue directly!",
              });
              return;
            }

            const retryKey = `${ev.phase}:${ev.room_id}:r${ev.round_number}:t${ev.turn_number}`;
            const attempts = retryCountRef.current.get(retryKey) ?? 0;

            if (store.localSeat === 0 && myPubkey && store.onchainMatchPda && attempts < 1) {
              retryCountRef.current.set(retryKey, attempts + 1);
              const saved = await loadCommitSecret(
                store.onchainMatchPda,
                ev.round_number,
                ev.turn_number,
                0,
              );
              if (saved) {
                const sessionKp = await getOrCreateMatchSessionKey(
                  myPubkey.toBase58(),
                  store.onchainMatchPda,
                );
                useGameStore.setState({
                  chainStatusBanner: `Retrying ${ev.phase} batch with fresh Solana blockhash...`,
                });
                if (ev.phase === "lock") {
                  coordinatorSocket.send({
                    type: "submit_lock_intent",
                    room_id: ev.room_id,
                    round_number: ev.round_number,
                    turn_number: ev.turn_number,
                    seat: 0,
                    session_signer: sessionKp.publicKey.toBase58(),
                    commitment_hex: saved.commitmentHex,
                  });
                } else {
                  coordinatorSocket.send({
                    type: "submit_reveal_intent",
                    room_id: ev.room_id,
                    round_number: ev.round_number,
                    turn_number: ev.turn_number,
                    seat: 0,
                    session_signer: sessionKp.publicKey.toBase58(),
                    plan: saved.plan,
                    salt_hex: saved.saltHex,
                  });
                }
                return;
              }
            }

            useGameStore.setState({
              chainStatusBanner: `Batch ${ev.phase} stalled (${ev.error}) — use direct wallet button to continue.`,
            });
            return;
          }

          // Seat 0 builds unsigned batch_lock_turns tx, partial-signs with SessionKey0, relays to Seat 1
          if (
            ev.type === "batch_lock_ready" &&
            store.localSeat === 0 &&
            myPubkey &&
            store.onchainMatchPda &&
            coordinatorSocket.feePayerPubkey &&
            coordinatorSocket.cosignEnabled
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

              const { blockhash, lastValidBlockHeight } =
                await connection.getLatestBlockhash("confirmed");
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
            return;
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
              const sig = await connection.sendRawTransaction(base64ToBytes(fullSignedB64), {
                preflightCommitment: "confirmed",
              });

              if (tx.recentBlockhash) {
                const blockHeight = await connection.getBlockHeight("confirmed");
                await connection.confirmTransaction(
                  {
                    signature: sig,
                    blockhash: tx.recentBlockhash,
                    lastValidBlockHeight: blockHeight + 150,
                  },
                  "confirmed",
                );
              } else {
                await connection.confirmTransaction(sig, "confirmed");
              }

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
              const errMsg = err instanceof Error ? err.message : String(err);
              coordinatorSocket.send({
                type: "report_batch_failure",
                room_id: ev.room_id,
                phase: ev.phase,
                round_number: ev.round_number,
                turn_number: ev.turn_number,
                error: errMsg,
              });
              throw err;
            }
            return;
          }

          // Seat 0 builds batch_reveal_turns once both reveal intents arrive!
          if (
            ev.type === "batch_reveal_ready" &&
            store.localSeat === 0 &&
            myPubkey &&
            store.onchainMatchPda &&
            store.onchainDecoded &&
            coordinatorSocket.feePayerPubkey &&
            coordinatorSocket.cosignEnabled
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

              const { blockhash, lastValidBlockHeight } =
                await connection.getLatestBlockhash("confirmed");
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
            return;
          }

          if (ev.type === "turn_tx_confirmed" && store.onchainMatchPda) {
            useGameStore.setState({ peerIntentStatus: null, lastConfirmedTxSig: ev.tx_signature });
            await store.syncOnChainMatchAccount(
              connection,
              store.onchainMatchPda,
              myPubkey,
              ev.phase === "reveal" ? ev.tx_signature : undefined,
            );
            return;
          }

          if (ev.type === "error") {
            useGameStore.setState({
              chainStatusBanner: `Coordinator notice: ${ev.message}`,
            });
          }
        } catch (err) {
          useGameStore.setState({
            chainStatusBanner: `Batch relay error: ${err instanceof Error ? err.message : String(err)} — use direct wallet button if needed.`,
          });
        }
      })();
    });

    return () => {
      unsubStatus();
      unsubWs();
    };
  }, [connection]);

  // 3) Subscribe to active room whenever roomId or wallet changes
  useEffect(() => {
    if (!onchainRoomId || !COORDINATOR_WS_URL) return;
    coordinatorSocket.send({
      type: "subscribe_room",
      room_id: onchainRoomId,
      wallet: walletKeyStr,
    });
  }, [onchainRoomId, walletKeyStr]);
}
