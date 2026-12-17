import type { Ruleset, TurnPlan } from "../engine/types";

const IS_BROWSER = typeof window !== "undefined";
const IS_LOCAL_HOST =
  IS_BROWSER &&
  (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
const IS_GITHUB_PAGES = IS_BROWSER && window.location.hostname.endsWith("github.io");

const EXPLICIT_HTTP = (import.meta.env.VITE_COORDINATOR_HTTP_URL || "").trim().replace(/\/+$/, "");
const EXPLICIT_WS = (import.meta.env.VITE_COORDINATOR_WS_URL || "").trim();

function resolveHttpUrl(): string | null {
  if (EXPLICIT_HTTP) return EXPLICIT_HTTP;
  if (IS_LOCAL_HOST) return "http://127.0.0.1:8787";
  if (IS_BROWSER && !IS_GITHUB_PAGES) return window.location.origin;
  return null;
}

function resolveWsUrl(): string | null {
  if (EXPLICIT_WS) return EXPLICIT_WS;
  if (EXPLICIT_HTTP) {
    const wsProto = EXPLICIT_HTTP.startsWith("https://") ? "wss://" : "ws://";
    const hostPart = EXPLICIT_HTTP.replace(/^https?:\/\//, "");
    return `${wsProto}${hostPart}/ws`;
  }
  if (IS_LOCAL_HOST) return "ws://127.0.0.1:8787/ws";
  if (IS_BROWSER && !IS_GITHUB_PAGES) {
    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${wsProto}//${window.location.host}/ws`;
  }
  return null;
}

export const COORDINATOR_HTTP_URL: string | null = resolveHttpUrl();
export const COORDINATOR_WS_URL: string | null = resolveWsUrl();

export interface LobbyQueueItem {
  entry_id: string;
  wallet_short: string;
  display_name: string;
  wager_lamports: number;
  ruleset: Ruleset;
  waiting_since_ms: number;
}

export type CoordinatorServerEvent =
  | {
      type: "welcome";
      fee_payer_pubkey: string;
      cosign_enabled?: boolean;
      online_count?: number;
      waiting?: LobbyQueueItem[];
    }
  | { type: "pong" }
  | {
      type: "lobby_snapshot";
      online_count: number;
      waiting: LobbyQueueItem[];
    }
  | { type: "queue_waiting"; bucket_key: string; entry_id?: string }
  | {
      type: "queue_matched";
      room_id: string;
      creator_wallet: string;
      opponent_wallet: string;
      suggested_match_id: number;
      wager_lamports: number;
      ruleset: Ruleset;
    }
  | {
      type: "room_subscribed";
      room_id: string;
      peer_count: number;
      match_pubkey: string | null;
    }
  | {
      type: "peer_presence";
      room_id: string;
      peer_count: number;
    }
  | {
      type: "match_ready_to_join";
      room_id: string;
      match_pubkey: string;
      creator: string;
    }
  | {
      type: "match_setup_aborted";
      room_id: string;
      reason: string;
    }
  | {
      type: "peer_locked_intent";
      room_id: string;
      round_number: number;
      turn_number: number;
      seat: number;
    }
  | {
      type: "batch_lock_ready";
      room_id: string;
      round_number: number;
      turn_number: number;
      seat_zero_signer: string;
      seat_one_signer: string;
      commitment_zero_hex: string;
      commitment_one_hex: string;
    }
  | {
      type: "partial_batch_tx_relayed";
      room_id: string;
      phase: "lock" | "reveal";
      round_number: number;
      turn_number: number;
      partial_tx_base64: string;
    }
  | {
      type: "batch_retry_needed";
      room_id: string;
      phase: "lock" | "reveal";
      round_number: number;
      turn_number: number;
      error: string;
    }
  | {
      type: "peer_revealed_intent";
      room_id: string;
      round_number: number;
      turn_number: number;
      seat: number;
    }
  | {
      type: "batch_reveal_ready";
      room_id: string;
      round_number: number;
      turn_number: number;
      seat_zero_signer: string;
      seat_one_signer: string;
      plan_zero: TurnPlan;
      salt_zero_hex: string;
      plan_one: TurnPlan;
      salt_one_hex: string;
    }
  | {
      type: "turn_tx_confirmed";
      room_id: string;
      phase: string;
      tx_signature: string;
    }
  | { type: "error"; message: string };

const HEARTBEAT_INTERVAL_MS = 25_000;

export class CoordinatorSocketClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<(ev: CoordinatorServerEvent) => void>();
  private statusListeners = new Set<(connected: boolean, cosignEnabled: boolean) => void>();
  private pendingQueue: string[] = [];
  private activeRoomSub: { room_id: string; wallet: string | null } | null = null;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private reconnectDelayMs = 1000;
  private shouldReconnect = false;
  public feePayerPubkey: string | null = null;
  public cosignEnabled = false;
  public connected = false;

  private emitStatus(): void {
    for (const cb of this.statusListeners) {
      cb(this.connected, this.cosignEnabled);
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send('{"type":"ping"}');
        } catch {
          // Will trigger onclose -> reconnect
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  public connect(): void {
    if (!COORDINATOR_WS_URL) {
      this.connected = false;
      this.emitStatus();
      return;
    }
    this.shouldReconnect = true;
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    try {
      const ws = new WebSocket(COORDINATOR_WS_URL);
      this.ws = ws;

      ws.onopen = () => {
        this.connected = true;
        this.reconnectDelayMs = 1000;
        this.startHeartbeat();
        this.emitStatus();
        if (this.activeRoomSub) {
          ws.send(
            JSON.stringify({
              type: "subscribe_room",
              room_id: this.activeRoomSub.room_id,
              wallet: this.activeRoomSub.wallet,
            }),
          );
        }
        while (this.pendingQueue.length > 0 && ws.readyState === WebSocket.OPEN) {
          const next = this.pendingQueue.shift();
          if (next) ws.send(next);
        }
      };

      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(String(msg.data)) as CoordinatorServerEvent;
          if (parsed.type === "welcome") {
            this.feePayerPubkey = parsed.fee_payer_pubkey || null;
            this.cosignEnabled =
              parsed.cosign_enabled !== undefined
                ? Boolean(parsed.cosign_enabled && parsed.fee_payer_pubkey)
                : Boolean(parsed.fee_payer_pubkey);
            this.emitStatus();
          }
          for (const cb of this.listeners) {
            cb(parsed);
          }
        } catch {
          // Ignore malformed message
        }
      };

      ws.onclose = () => {
        this.connected = false;
        this.ws = null;
        this.stopHeartbeat();
        this.emitStatus();
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        this.connected = false;
        this.emitStatus();
      };
    } catch {
      this.connected = false;
      this.emitStatus();
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (!this.shouldReconnect || this.reconnectTimer !== null) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(8000, this.reconnectDelayMs * 2);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldReconnect) {
        this.connect();
      }
    }, delay);
  }

  public isConnected(): boolean {
    return Boolean(this.connected && this.ws?.readyState === WebSocket.OPEN);
  }

  public isReady(): boolean {
    return Boolean(this.isConnected() && this.feePayerPubkey && this.cosignEnabled);
  }

  public onEvent(cb: (ev: CoordinatorServerEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  public onStatusChange(cb: (connected: boolean, cosignEnabled: boolean) => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  public leaveRoom(roomId?: string): void {
    const target = roomId || this.activeRoomSub?.room_id;
    this.activeRoomSub = null;
    if (target && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "leave_room", room_id: target }));
    }
  }

  public send(payload: Record<string, unknown>, queueIfConnecting = true): boolean {
    if (payload.type === "subscribe_room" && typeof payload.room_id === "string") {
      this.activeRoomSub = {
        room_id: payload.room_id,
        wallet: typeof payload.wallet === "string" ? payload.wallet : null,
      };
    } else if (payload.type === "leave_room") {
      this.activeRoomSub = null;
    }
    const serialized = JSON.stringify(payload);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(serialized);
      return true;
    }
    if (queueIfConnecting) {
      this.connect();
      if (this.pendingQueue.length < 24) {
        this.pendingQueue.push(serialized);
      }
    }
    return false;
  }

  public async waitUntilConnected(timeoutMs = 2000): Promise<boolean> {
    if (!COORDINATOR_WS_URL) return false;
    if (this.isConnected()) return true;
    this.connect();
    const start = Date.now();
    return new Promise((resolve) => {
      const check = () => {
        if (this.isConnected()) {
          resolve(true);
        } else if (Date.now() - start >= timeoutMs) {
          resolve(false);
        } else {
          window.setTimeout(check, 60);
        }
      };
      check();
    });
  }

  public async waitUntilReady(timeoutMs = 1500): Promise<boolean> {
    if (!COORDINATOR_WS_URL) return false;
    if (this.isReady()) return true;
    this.connect();
    const start = Date.now();
    return new Promise((resolve) => {
      const check = () => {
        if (this.isReady()) {
          resolve(true);
        } else if (Date.now() - start >= timeoutMs) {
          resolve(false);
        } else {
          window.setTimeout(check, 60);
        }
      };
      check();
    });
  }

  public async fetchLobbySnapshot(): Promise<{
    online_count: number;
    waiting: LobbyQueueItem[];
  } | null> {
    if (!COORDINATOR_HTTP_URL) return null;
    try {
      const resp = await fetch(`${COORDINATOR_HTTP_URL}/api/lobby`);
      if (!resp.ok) return null;
      const body = (await resp.json()) as {
        ok?: boolean;
        online_count?: number;
        waiting?: LobbyQueueItem[];
      };
      if (!body.ok) return null;
      return {
        online_count: body.online_count ?? 0,
        waiting: body.waiting ?? [],
      };
    } catch {
      return null;
    }
  }

  public async requestFeePayerCoSign(txBase64: string): Promise<string> {
    if (!COORDINATOR_HTTP_URL) {
      throw new Error("Coordinator server URL is not configured");
    }
    const resp = await fetch(`${COORDINATOR_HTTP_URL}/api/cosign`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tx_base64: txBase64 }),
    });
    const body = (await resp.json()) as { signed_tx_base64?: string; error?: string };
    if (!resp.ok || !body.signed_tx_base64) {
      throw new Error(body.error || "Coordinator co-sign failed");
    }
    return body.signed_tx_base64;
  }
}

export const coordinatorSocket = new CoordinatorSocketClient();
