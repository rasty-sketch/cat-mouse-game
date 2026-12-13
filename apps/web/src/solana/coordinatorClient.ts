import type { Ruleset, TurnPlan } from "../engine/types";

const IS_LOCAL_HOST =
  typeof window !== "undefined" &&
  (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");

export const COORDINATOR_HTTP_URL: string | null =
  import.meta.env.VITE_COORDINATOR_HTTP_URL || (IS_LOCAL_HOST ? "http://127.0.0.1:8787" : null);
export const COORDINATOR_WS_URL: string | null =
  import.meta.env.VITE_COORDINATOR_WS_URL || (IS_LOCAL_HOST ? "ws://127.0.0.1:8787/ws" : null);

export type CoordinatorServerEvent =
  | { type: "welcome"; fee_payer_pubkey: string }
  | { type: "queue_waiting"; bucket_key: string }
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
      type: "match_ready_to_join";
      room_id: string;
      match_pubkey: string;
      creator: string;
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

export class CoordinatorSocketClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<(ev: CoordinatorServerEvent) => void>();
  private pendingQueue: string[] = [];
  private activeRoomSub: { room_id: string; wallet: string | null } | null = null;
  private reconnectTimer: number | null = null;
  private reconnectDelayMs = 1000;
  private shouldReconnect = false;
  public feePayerPubkey: string | null = null;
  public connected = false;

  public connect(): void {
    if (!COORDINATOR_WS_URL) {
      this.connected = false;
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
            this.feePayerPubkey = parsed.fee_payer_pubkey;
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
        this.scheduleReconnect();
      };

      ws.onerror = () => {
        this.connected = false;
      };
    } catch {
      this.connected = false;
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

  public isReady(): boolean {
    return Boolean(this.connected && this.ws?.readyState === WebSocket.OPEN && this.feePayerPubkey);
  }

  public onEvent(cb: (ev: CoordinatorServerEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  public send(payload: Record<string, unknown>, queueIfConnecting = true): boolean {
    if (payload.type === "subscribe_room" && typeof payload.room_id === "string") {
      this.activeRoomSub = {
        room_id: payload.room_id,
        wallet: typeof payload.wallet === "string" ? payload.wallet : null,
      };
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
