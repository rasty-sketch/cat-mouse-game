import { DurableObject } from "cloudflare:workers";
import {
  DEFAULT_SOLANA_RPC_URL,
  MIN_FEE_PAYER_BALANCE_LAMPORTS,
  fetchSolanaBalanceLamports,
  parseFeePayerKeypairJson,
} from "./cosigner";

interface Ruleset {
  preset: string;
  board_width: number;
  board_height: number;
  max_turns: number;
  crossing_is_catch: boolean;
  cat_spawn: { row: number; col: number };
  mouse_spawn: { row: number; col: number };
  mouse_diagonal_movement: boolean;
  mouse_stay_stamina: boolean;
  spin_interval_turns: number;
  spin_before_final_turn: boolean;
  wall_ttl_turns: number;
  butter_ttl_turns: number;
  trap_ttl_turns: number;
  snipe_min_range: number;
  snipe_max_range: number;
  espresso_bonus_steps: number;
}

interface LockIntent {
  session_signer: string;
  commitment_hex: string;
}

interface RevealIntent {
  session_signer: string;
  plan: unknown;
  salt_hex: string;
}

interface RoomState {
  match_pubkey: string | null;
  creator_wallet: string | null;
  opponent_wallet: string | null;
  locks: Record<string, [LockIntent | null, LockIntent | null]>;
  reveals: Record<string, [RevealIntent | null, RevealIntent | null]>;
  latest_partial_tx: Record<string, string>;
  latest_turn: [number, number] | null;
}

interface WsAttachment {
  connId: string;
  wallet: string | null;
  roomId: string | null;
}

type QueueRow = {
  conn_id: string;
  entry_id: string;
  wallet: string;
  display_name: string;
  wager_lamports: string;
  ruleset_json: string;
  bucket_key: string;
  waiting_since_ms: number;
};

export interface LobbyQueueItem {
  entry_id: string;
  wallet_short: string;
  display_name: string;
  wager_lamports: number;
  ruleset: Ruleset;
  waiting_since_ms: number;
}

const ROOM_IDLE_TTL_MS = 30 * 60 * 1000;

function shortWallet(wallet: string): string {
  if (wallet.length <= 10) return wallet;
  return `${wallet.slice(0, 4)}..${wallet.slice(-4)}`;
}

function presetPascal(preset: string): string {
  if (preset === "classic") return "Classic";
  if (preset === "kitchen_chaos") return "KitchenChaos";
  return "Custom";
}

function computeBucketKey(ruleset: Ruleset, wagerLamports: number): string {
  return [
    presetPascal(ruleset.preset),
    `${ruleset.board_width}x${ruleset.board_height}`,
    `t${ruleset.max_turns}`,
    `cross${ruleset.crossing_is_catch ? 1 : 0}`,
    `diag${ruleset.mouse_diagonal_movement ? 1 : 0}`,
    `stam${ruleset.mouse_stay_stamina ? 1 : 0}`,
    `spin${ruleset.spin_interval_turns}`,
    `${ruleset.spin_before_final_turn ? 1 : 0}`,
    `ttl${ruleset.wall_ttl_turns}-${ruleset.butter_ttl_turns}-${ruleset.trap_ttl_turns}`,
    `snipe${ruleset.snipe_min_range}-${ruleset.snipe_max_range}`,
    `esp${ruleset.espresso_bonus_steps}`,
    `lamports=${wagerLamports}`,
  ].join(":");
}

function emptyRoomState(): RoomState {
  return {
    match_pubkey: null,
    creator_wallet: null,
    opponent_wallet: null,
    locks: {},
    reveals: {},
    latest_partial_tx: {},
    latest_turn: null,
  };
}

function turnKey(round: number, turn: number): string {
  return `${round}:${turn}`;
}

function partialKey(phase: string, round: number, turn: number): string {
  return `${phase}:${round}:${turn}`;
}

function randomHex(byteLen: number): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Stateful SQLite Durable Object handling live WebSockets (Hibernation API),
 * global matchmaking queue & live lobby, and room turn-batching relay.
 */
export class CoordinatorHub extends DurableObject<Env> {
  private matchSeedCounter = 0;
  private cachedBalance: { lamports: number | null; fetchedAt: number } | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'),
    );
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS queue_entries (
          conn_id TEXT PRIMARY KEY,
          entry_id TEXT UNIQUE NOT NULL,
          wallet TEXT NOT NULL,
          display_name TEXT NOT NULL,
          wager_lamports TEXT NOT NULL,
          ruleset_json TEXT NOT NULL,
          bucket_key TEXT NOT NULL,
          waiting_since_ms INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS rooms (
          room_id TEXT PRIMARY KEY,
          state_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cosign_usage (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          ip TEXT NOT NULL,
          actor TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_cosign_usage_created ON cosign_usage(created_at);
      `);
    });
  }

  private getAttachment(ws: WebSocket): WsAttachment {
    const att = ws.deserializeAttachment() as WsAttachment | null;
    if (att && typeof att.connId === "string") {
      return att;
    }
    const fresh: WsAttachment = { connId: crypto.randomUUID(), wallet: null, roomId: null };
    ws.serializeAttachment(fresh);
    return fresh;
  }

  private setAttachment(ws: WebSocket, att: WsAttachment): void {
    ws.serializeAttachment(att);
  }

  private sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Socket closed; will be cleaned up on close/error
    }
  }

  private getSockets(): WebSocket[] {
    return this.ctx.getWebSockets();
  }

  private findSocketByConnId(connId: string): WebSocket | null {
    for (const ws of this.getSockets()) {
      if (this.getAttachment(ws).connId === connId) {
        return ws;
      }
    }
    return null;
  }

  private getRoomSockets(roomId: string): WebSocket[] {
    const out: WebSocket[] = [];
    for (const ws of this.getSockets()) {
      if (this.getAttachment(ws).roomId === roomId) {
        out.push(ws);
      }
    }
    return out;
  }

  private broadcastToRoom(roomId: string, payload: Record<string, unknown>): void {
    const serialized = JSON.stringify(payload);
    for (const ws of this.getRoomSockets(roomId)) {
      try {
        ws.send(serialized);
      } catch {
        // Ignore dead socket
      }
    }
  }

  private pruneStaleQueueEntries(): void {
    const liveConnIds = new Set(this.getSockets().map((ws) => this.getAttachment(ws).connId));
    const rows = this.ctx.storage.sql
      .exec<{ conn_id: string }>("SELECT conn_id FROM queue_entries")
      .toArray();
    for (const row of rows) {
      if (!liveConnIds.has(row.conn_id)) {
        this.ctx.storage.sql.exec("DELETE FROM queue_entries WHERE conn_id = ?", row.conn_id);
      }
    }
  }

  private pruneOldRooms(): void {
    const cutoff = Date.now() - ROOM_IDLE_TTL_MS;
    const activeRooms = new Set(
      this.getSockets()
        .map((ws) => this.getAttachment(ws).roomId)
        .filter((r): r is string => Boolean(r)),
    );
    const staleRows = this.ctx.storage.sql
      .exec<{ room_id: string }>("SELECT room_id FROM rooms WHERE updated_at < ?", cutoff)
      .toArray();
    for (const row of staleRows) {
      if (!activeRooms.has(row.room_id)) {
        this.ctx.storage.sql.exec("DELETE FROM rooms WHERE room_id = ?", row.room_id);
      }
    }
  }

  private loadRoom(roomId: string): RoomState {
    const row = this.ctx.storage.sql
      .exec<{ state_json: string }>("SELECT state_json FROM rooms WHERE room_id = ?", roomId)
      .toArray()[0];
    if (!row) return emptyRoomState();
    try {
      return JSON.parse(row.state_json) as RoomState;
    } catch {
      return emptyRoomState();
    }
  }

  private saveRoom(roomId: string, state: RoomState): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO rooms (room_id, state_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(room_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
      roomId,
      JSON.stringify(state),
      Date.now(),
    );
  }

  private getLobbyState(): { online_count: number; waiting: LobbyQueueItem[] } {
    this.pruneStaleQueueEntries();
    const rows = this.ctx.storage.sql
      .exec<QueueRow>(
        "SELECT conn_id, entry_id, wallet, display_name, wager_lamports, ruleset_json, bucket_key, waiting_since_ms FROM queue_entries ORDER BY waiting_since_ms ASC",
      )
      .toArray();
    const waiting: LobbyQueueItem[] = rows.map((r) => ({
      entry_id: r.entry_id,
      wallet_short: shortWallet(r.wallet),
      display_name: r.display_name,
      wager_lamports: Number(r.wager_lamports),
      ruleset: JSON.parse(r.ruleset_json) as Ruleset,
      waiting_since_ms: r.waiting_since_ms,
    }));
    return {
      online_count: this.getSockets().length,
      waiting,
    };
  }

  private broadcastLobbySnapshot(): void {
    const snapshot = this.getLobbyState();
    const payload = JSON.stringify({
      type: "lobby_snapshot",
      online_count: snapshot.online_count,
      waiting: snapshot.waiting,
    });
    for (const ws of this.getSockets()) {
      try {
        ws.send(payload);
      } catch {
        // Ignore dead socket
      }
    }
  }

  private nextMatchIds(): { roomId: string; suggestedMatchId: number } {
    this.matchSeedCounter = (this.matchSeedCounter + 1) % 1000;
    const roomId = `Q-${randomHex(4).toUpperCase()}`;
    const suggestedMatchId = Date.now() * 1000 + this.matchSeedCounter;
    return { roomId, suggestedMatchId };
  }

  public async getStats(): Promise<{ online_count: number; waiting: LobbyQueueItem[] }> {
    return this.getLobbyState();
  }

  public async checkAndRecordCosignQuota(
    kind: "batch" | "sponsored_create" | "sponsored_gas",
    ip: string,
    actor: string,
  ): Promise<{ allowed: boolean; reason?: string }> {
    const now = Date.now();
    // Prune entries older than 24h
    this.ctx.storage.sql.exec("DELETE FROM cosign_usage WHERE created_at < ?", now - 86_400_000);

    if (kind === "sponsored_create") {
      const actorRecent = this.ctx.storage.sql
        .exec<{ cnt: number }>(
          "SELECT COUNT(*) as cnt FROM cosign_usage WHERE kind = 'sponsored_create' AND actor = ? AND created_at > ?",
          actor,
          now - 600_000,
        )
        .toArray()[0]?.cnt ?? 0;
      if (actorRecent >= 8) {
        return {
          allowed: false,
          reason: "Free sponsored match creation limit reached for this player (try again in a few minutes).",
        };
      }

      const ipHourly = this.ctx.storage.sql
        .exec<{ cnt: number }>(
          "SELECT COUNT(*) as cnt FROM cosign_usage WHERE kind = 'sponsored_create' AND ip = ? AND created_at > ?",
          ip,
          now - 3_600_000,
        )
        .toArray()[0]?.cnt ?? 0;
      if (ipHourly >= 25) {
        return {
          allowed: false,
          reason: "Hourly free sponsored match limit reached for your network.",
        };
      }

      const globalDaily = this.ctx.storage.sql
        .exec<{ cnt: number }>(
          "SELECT COUNT(*) as cnt FROM cosign_usage WHERE kind = 'sponsored_create' AND created_at > ?",
          now - 86_400_000,
        )
        .toArray()[0]?.cnt ?? 0;
      if (globalDaily >= 250) {
        return {
          allowed: false,
          reason: "Daily sponsored free-match pool cap reached; connect a Devnet wallet to create directly.",
        };
      }
    } else {
      const ipMin = this.ctx.storage.sql
        .exec<{ cnt: number }>(
          "SELECT COUNT(*) as cnt FROM cosign_usage WHERE kind != 'sponsored_create' AND ip = ? AND created_at > ?",
          ip,
          now - 60_000,
        )
        .toArray()[0]?.cnt ?? 0;
      if (ipMin >= 120) {
        return {
          allowed: false,
          reason: "Co-sign rate limit exceeded; please slow down briefly.",
        };
      }
    }

    this.ctx.storage.sql.exec(
      "INSERT INTO cosign_usage (kind, ip, actor, created_at) VALUES (?, ?, ?, ?)",
      kind,
      ip,
      actor,
      now,
    );
    return { allowed: true };
  }

  private async isFeePayerFunded(pubkeyBase58: string): Promise<boolean> {
    const now = Date.now();
    if (this.cachedBalance && now - this.cachedBalance.fetchedAt < 30_000) {
      return this.cachedBalance.lamports === null
        ? true
        : this.cachedBalance.lamports >= MIN_FEE_PAYER_BALANCE_LAMPORTS;
    }
    const rpc = this.env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL;
    const lamports = await fetchSolanaBalanceLamports(rpc, pubkeyBase58);
    this.cachedBalance = { lamports, fetchedAt: now };
    return lamports === null ? true : lamports >= MIN_FEE_PAYER_BALANCE_LAMPORTS;
  }

  public async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    const connId = crypto.randomUUID();
    this.setAttachment(server, { connId, wallet: null, roomId: null });

    const feePayer = parseFeePayerKeypairJson(this.env.COORDINATOR_KEYPAIR_JSON);
    const cosignEnabled = feePayer ? await this.isFeePayerFunded(feePayer.publicKeyBase58) : false;
    const lobby = this.getLobbyState();

    this.sendJson(server, {
      type: "welcome",
      fee_payer_pubkey: feePayer?.publicKeyBase58 ?? "",
      cosign_enabled: cosignEnabled,
      online_count: lobby.online_count,
      waiting: lobby.waiting,
    });

    this.broadcastLobbySnapshot();
    this.pruneOldRooms();

    return new Response(null, { status: 101, webSocket: client });
  }

  public async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let cmd: Record<string, unknown>;
    try {
      cmd = JSON.parse(message) as Record<string, unknown>;
    } catch {
      this.sendJson(ws, { type: "error", message: "invalid JSON payload" });
      return;
    }

    const type = cmd.type;
    if (typeof type !== "string") {
      this.sendJson(ws, { type: "error", message: "missing message type" });
      return;
    }

    const att = this.getAttachment(ws);

    switch (type) {
      case "ping": {
        this.sendJson(ws, { type: "pong" });
        return;
      }

      case "get_lobby": {
        const lobby = this.getLobbyState();
        this.sendJson(ws, {
          type: "lobby_snapshot",
          online_count: lobby.online_count,
          waiting: lobby.waiting,
        });
        return;
      }

      case "join_queue": {
        const wallet = String(cmd.wallet || "").trim();
        const displayName = String(cmd.display_name || shortWallet(wallet)).slice(0, 24);
        const wagerLamports = Math.max(0, Math.floor(Number(cmd.wager_lamports || 0)));
        const ruleset = cmd.ruleset as Ruleset | undefined;
        if (!wallet || !ruleset || typeof ruleset.board_width !== "number") {
          this.sendJson(ws, { type: "error", message: "invalid join_queue payload" });
          return;
        }

        att.wallet = wallet;
        this.setAttachment(ws, att);
        this.pruneStaleQueueEntries();

        // Remove any prior queue slot owned by this connection or wallet so no duplicate buckets exist
        this.ctx.storage.sql.exec(
          "DELETE FROM queue_entries WHERE conn_id = ? OR wallet = ?",
          att.connId,
          wallet,
        );

        const bucket = computeBucketKey(ruleset, wagerLamports);
        const candidate = this.ctx.storage.sql
          .exec<QueueRow>(
            "SELECT conn_id, entry_id, wallet, display_name, wager_lamports, ruleset_json, bucket_key, waiting_since_ms FROM queue_entries WHERE bucket_key = ? AND wallet != ? ORDER BY waiting_since_ms ASC LIMIT 1",
            bucket,
            wallet,
          )
          .toArray()[0];

        if (candidate) {
          const creatorWs = this.findSocketByConnId(candidate.conn_id);
          this.ctx.storage.sql.exec(
            "DELETE FROM queue_entries WHERE conn_id = ?",
            candidate.conn_id,
          );
          if (creatorWs) {
            const { roomId, suggestedMatchId } = this.nextMatchIds();
            const room = emptyRoomState();
            room.creator_wallet = candidate.wallet;
            room.opponent_wallet = wallet;
            this.saveRoom(roomId, room);

            const matchedEv = {
              type: "queue_matched",
              room_id: roomId,
              creator_wallet: candidate.wallet,
              opponent_wallet: wallet,
              suggested_match_id: suggestedMatchId,
              wager_lamports: wagerLamports,
              ruleset,
            };
            this.sendJson(creatorWs, matchedEv);
            this.sendJson(ws, matchedEv);
            this.broadcastLobbySnapshot();
            return;
          }
        }

        const entryId = randomHex(5);
        this.ctx.storage.sql.exec(
          `INSERT INTO queue_entries
           (conn_id, entry_id, wallet, display_name, wager_lamports, ruleset_json, bucket_key, waiting_since_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          att.connId,
          entryId,
          wallet,
          displayName,
          String(wagerLamports),
          JSON.stringify(ruleset),
          bucket,
          Date.now(),
        );
        this.sendJson(ws, {
          type: "queue_waiting",
          bucket_key: bucket,
          entry_id: entryId,
        });
        this.broadcastLobbySnapshot();
        return;
      }

      case "accept_queue_entry": {
        const entryId = String(cmd.entry_id || "").trim();
        const wallet = String(cmd.wallet || "").trim();
        if (!entryId || !wallet) {
          this.sendJson(ws, { type: "error", message: "invalid accept_queue_entry payload" });
          return;
        }
        att.wallet = wallet;
        this.setAttachment(ws, att);
        this.pruneStaleQueueEntries();

        const target = this.ctx.storage.sql
          .exec<QueueRow>(
            "SELECT conn_id, entry_id, wallet, display_name, wager_lamports, ruleset_json, bucket_key, waiting_since_ms FROM queue_entries WHERE entry_id = ?",
            entryId,
          )
          .toArray()[0];

        if (!target) {
          this.sendJson(ws, {
            type: "error",
            message: "That lobby challenge was already matched or cancelled.",
          });
          this.broadcastLobbySnapshot();
          return;
        }
        if (target.wallet === wallet) {
          this.sendJson(ws, {
            type: "error",
            message: "You cannot match against your own wallet.",
          });
          return;
        }

        const creatorWs = this.findSocketByConnId(target.conn_id);
        this.ctx.storage.sql.exec(
          "DELETE FROM queue_entries WHERE conn_id = ? OR conn_id = ? OR wallet = ?",
          target.conn_id,
          att.connId,
          wallet,
        );

        if (!creatorWs) {
          this.sendJson(ws, {
            type: "error",
            message: "Waiting player disconnected just now — pick another or queue up!",
          });
          this.broadcastLobbySnapshot();
          return;
        }

        const ruleset = JSON.parse(target.ruleset_json) as Ruleset;
        const wagerLamports = Number(target.wager_lamports);
        const { roomId, suggestedMatchId } = this.nextMatchIds();
        const room = emptyRoomState();
        room.creator_wallet = target.wallet;
        room.opponent_wallet = wallet;
        this.saveRoom(roomId, room);

        const matchedEv = {
          type: "queue_matched",
          room_id: roomId,
          creator_wallet: target.wallet,
          opponent_wallet: wallet,
          suggested_match_id: suggestedMatchId,
          wager_lamports: wagerLamports,
          ruleset,
        };
        this.sendJson(creatorWs, matchedEv);
        this.sendJson(ws, matchedEv);
        this.broadcastLobbySnapshot();
        return;
      }

      case "leave_queue": {
        const wallet = String(cmd.wallet || "").trim();
        this.ctx.storage.sql.exec("DELETE FROM queue_entries WHERE conn_id = ?", att.connId);
        if (wallet && att.wallet === wallet) {
          this.ctx.storage.sql.exec("DELETE FROM queue_entries WHERE wallet = ?", wallet);
        }
        this.broadcastLobbySnapshot();
        return;
      }

      case "subscribe_room": {
        const roomId = String(cmd.room_id || "").trim();
        if (!roomId) return;
        const prevRoom = att.roomId;
        if (typeof cmd.wallet === "string" && cmd.wallet.trim()) {
          att.wallet = cmd.wallet.trim();
        }
        att.roomId = roomId;
        this.setAttachment(ws, att);

        if (prevRoom && prevRoom !== roomId) {
          this.broadcastToRoom(prevRoom, {
            type: "peer_presence",
            room_id: prevRoom,
            peer_count: this.getRoomSockets(prevRoom).length,
          });
        }

        const room = this.loadRoom(roomId);
        this.saveRoom(roomId, room);
        const peerCount = this.getRoomSockets(roomId).length;

        this.sendJson(ws, {
          type: "room_subscribed",
          room_id: roomId,
          peer_count: peerCount,
          match_pubkey: room.match_pubkey,
        });
        this.broadcastToRoom(roomId, {
          type: "peer_presence",
          room_id: roomId,
          peer_count: peerCount,
        });

        // Replay pending active-turn batch artifacts so reconnects resume immediately!
        if (room.latest_turn) {
          const [rn, tn] = room.latest_turn;
          const tk = turnKey(rn, tn);
          const locks = room.locks[tk];
          if (locks && locks[0] && locks[1]) {
            this.sendJson(ws, {
              type: "batch_lock_ready",
              room_id: roomId,
              round_number: rn,
              turn_number: tn,
              seat_zero_signer: locks[0].session_signer,
              seat_one_signer: locks[1].session_signer,
              commitment_zero_hex: locks[0].commitment_hex,
              commitment_one_hex: locks[1].commitment_hex,
            });
          }
          const lockPartial = room.latest_partial_tx[partialKey("lock", rn, tn)];
          if (lockPartial) {
            this.sendJson(ws, {
              type: "partial_batch_tx_relayed",
              room_id: roomId,
              phase: "lock",
              round_number: rn,
              turn_number: tn,
              partial_tx_base64: lockPartial,
            });
          }
          const reveals = room.reveals[tk];
          if (reveals && reveals[0] && reveals[1]) {
            this.sendJson(ws, {
              type: "batch_reveal_ready",
              room_id: roomId,
              round_number: rn,
              turn_number: tn,
              seat_zero_signer: reveals[0].session_signer,
              seat_one_signer: reveals[1].session_signer,
              plan_zero: reveals[0].plan,
              salt_zero_hex: reveals[0].salt_hex,
              plan_one: reveals[1].plan,
              salt_one_hex: reveals[1].salt_hex,
            });
          }
          const revealPartial = room.latest_partial_tx[partialKey("reveal", rn, tn)];
          if (revealPartial) {
            this.sendJson(ws, {
              type: "partial_batch_tx_relayed",
              room_id: roomId,
              phase: "reveal",
              round_number: rn,
              turn_number: tn,
              partial_tx_base64: revealPartial,
            });
          }
        }
        return;
      }

      case "leave_room": {
        const roomId = String(cmd.room_id || "").trim();
        if (att.roomId && (!roomId || att.roomId === roomId)) {
          const leftRoom = att.roomId;
          att.roomId = null;
          this.setAttachment(ws, att);
          this.broadcastToRoom(leftRoom, {
            type: "peer_presence",
            room_id: leftRoom,
            peer_count: this.getRoomSockets(leftRoom).length,
          });
        }
        return;
      }

      case "announce_match_created": {
        const roomId = String(cmd.room_id || "").trim();
        const matchPubkey = String(cmd.match_pubkey || "").trim();
        const creator = String(cmd.creator || "").trim();
        if (!roomId || !matchPubkey || !creator) return;
        const room = this.loadRoom(roomId);
        room.match_pubkey = matchPubkey;
        room.creator_wallet = creator;
        this.saveRoom(roomId, room);
        this.broadcastToRoom(roomId, {
          type: "match_ready_to_join",
          room_id: roomId,
          match_pubkey: matchPubkey,
          creator,
        });
        return;
      }

      case "abort_match_setup": {
        const roomId = String(cmd.room_id || "").trim();
        const reason = String(cmd.reason || "Matched player cancelled match creation.");
        if (!roomId) return;
        this.broadcastToRoom(roomId, {
          type: "match_setup_aborted",
          room_id: roomId,
          reason,
        });
        return;
      }

      case "submit_lock_intent": {
        const roomId = String(cmd.room_id || "").trim();
        const roundNumber = Number(cmd.round_number);
        const turnNumber = Number(cmd.turn_number);
        const seat = Number(cmd.seat);
        const sessionSigner = String(cmd.session_signer || "").trim();
        const commitmentHex = String(cmd.commitment_hex || "").trim();
        if (!roomId || (seat !== 0 && seat !== 1) || !sessionSigner || !commitmentHex) return;

        const room = this.loadRoom(roomId);
        room.latest_turn = [roundNumber, turnNumber];
        const tk = turnKey(roundNumber, turnNumber);
        const slots = room.locks[tk] ?? [null, null];
        slots[seat] = { session_signer: sessionSigner, commitment_hex: commitmentHex };
        room.locks[tk] = slots;
        this.saveRoom(roomId, room);

        this.broadcastToRoom(roomId, {
          type: "peer_locked_intent",
          room_id: roomId,
          round_number: roundNumber,
          turn_number: turnNumber,
          seat,
        });

        if (slots[0] && slots[1]) {
          this.broadcastToRoom(roomId, {
            type: "batch_lock_ready",
            room_id: roomId,
            round_number: roundNumber,
            turn_number: turnNumber,
            seat_zero_signer: slots[0].session_signer,
            seat_one_signer: slots[1].session_signer,
            commitment_zero_hex: slots[0].commitment_hex,
            commitment_one_hex: slots[1].commitment_hex,
          });
        }
        return;
      }

      case "relay_partial_batch_tx": {
        const roomId = String(cmd.room_id || "").trim();
        const phase = String(cmd.phase || "").trim();
        const roundNumber = Number(cmd.round_number);
        const turnNumber = Number(cmd.turn_number);
        const partialTxBase64 = String(cmd.partial_tx_base64 || "").trim();
        if (!roomId || (phase !== "lock" && phase !== "reveal") || !partialTxBase64) return;

        const room = this.loadRoom(roomId);
        room.latest_partial_tx[partialKey(phase, roundNumber, turnNumber)] = partialTxBase64;
        this.saveRoom(roomId, room);

        this.broadcastToRoom(roomId, {
          type: "partial_batch_tx_relayed",
          room_id: roomId,
          phase,
          round_number: roundNumber,
          turn_number: turnNumber,
          partial_tx_base64: partialTxBase64,
        });
        return;
      }

      case "report_batch_failure": {
        const roomId = String(cmd.room_id || "").trim();
        const phase = String(cmd.phase || "").trim();
        const roundNumber = Number(cmd.round_number);
        const turnNumber = Number(cmd.turn_number);
        const error = String(cmd.error || "Batch submission failed");
        if (!roomId || (phase !== "lock" && phase !== "reveal")) return;

        const room = this.loadRoom(roomId);
        delete room.latest_partial_tx[partialKey(phase, roundNumber, turnNumber)];
        this.saveRoom(roomId, room);

        this.broadcastToRoom(roomId, {
          type: "batch_retry_needed",
          room_id: roomId,
          phase,
          round_number: roundNumber,
          turn_number: turnNumber,
          error,
        });
        return;
      }

      case "submit_reveal_intent": {
        const roomId = String(cmd.room_id || "").trim();
        const roundNumber = Number(cmd.round_number);
        const turnNumber = Number(cmd.turn_number);
        const seat = Number(cmd.seat);
        const sessionSigner = String(cmd.session_signer || "").trim();
        const saltHex = String(cmd.salt_hex || "").trim();
        const plan = cmd.plan;
        if (!roomId || (seat !== 0 && seat !== 1) || !sessionSigner || !saltHex || !plan) return;

        const room = this.loadRoom(roomId);
        room.latest_turn = [roundNumber, turnNumber];
        const tk = turnKey(roundNumber, turnNumber);
        const slots = room.reveals[tk] ?? [null, null];
        slots[seat] = { session_signer: sessionSigner, plan, salt_hex: saltHex };
        room.reveals[tk] = slots;
        this.saveRoom(roomId, room);

        this.broadcastToRoom(roomId, {
          type: "peer_revealed_intent",
          room_id: roomId,
          round_number: roundNumber,
          turn_number: turnNumber,
          seat,
        });

        if (slots[0] && slots[1]) {
          this.broadcastToRoom(roomId, {
            type: "batch_reveal_ready",
            room_id: roomId,
            round_number: roundNumber,
            turn_number: turnNumber,
            seat_zero_signer: slots[0].session_signer,
            seat_one_signer: slots[1].session_signer,
            plan_zero: slots[0].plan,
            salt_zero_hex: slots[0].salt_hex,
            plan_one: slots[1].plan,
            salt_one_hex: slots[1].salt_hex,
          });
        }
        return;
      }

      case "notify_turn_confirmed": {
        const roomId = String(cmd.room_id || "").trim();
        const phase = String(cmd.phase || "").trim();
        const txSignature = String(cmd.tx_signature || "").trim();
        if (!roomId || !phase || !txSignature) return;

        const room = this.loadRoom(roomId);
        if (room.latest_turn) {
          const [rn, tn] = room.latest_turn;
          delete room.latest_partial_tx[partialKey(phase, rn, tn)];
        }
        this.saveRoom(roomId, room);

        this.broadcastToRoom(roomId, {
          type: "turn_tx_confirmed",
          room_id: roomId,
          phase,
          tx_signature: txSignature,
        });
        return;
      }

      default: {
        this.sendJson(ws, { type: "error", message: `unknown command type: ${type}` });
      }
    }
  }

  private handleDisconnect(ws: WebSocket): void {
    const att = this.getAttachment(ws);
    this.ctx.storage.sql.exec("DELETE FROM queue_entries WHERE conn_id = ?", att.connId);

    if (att.roomId) {
      const roomId = att.roomId;
      const remainingPeers = this.getRoomSockets(roomId).filter((s) => s !== ws).length;
      this.broadcastToRoom(roomId, {
        type: "peer_presence",
        room_id: roomId,
        peer_count: remainingPeers,
      });

      const room = this.loadRoom(roomId);
      if (!room.match_pubkey && att.wallet && room.creator_wallet === att.wallet) {
        this.broadcastToRoom(roomId, {
          type: "match_setup_aborted",
          room_id: roomId,
          reason: "Matched creator disconnected before opening the match.",
        });
      }
    }

    this.broadcastLobbySnapshot();
  }

  public async webSocketClose(ws: WebSocket): Promise<void> {
    this.handleDisconnect(ws);
  }

  public async webSocketError(ws: WebSocket): Promise<void> {
    this.handleDisconnect(ws);
  }
}
