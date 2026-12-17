use cat_mouse_engine::{Ruleset, TurnPlan};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
pub struct HealthResponse {
    pub ok: bool,
    pub service: &'static str,
    pub fee_payer_pubkey: String,
    pub cosign_enabled: bool,
    pub program_id: String,
    pub online_count: usize,
    pub waiting_count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct LobbyResponse {
    pub ok: bool,
    pub online_count: usize,
    pub waiting: Vec<LobbyQueueItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LobbyQueueItem {
    pub entry_id: String,
    pub wallet_short: String,
    pub display_name: String,
    pub wager_lamports: u64,
    pub ruleset: Ruleset,
    pub waiting_since_ms: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CoSignRequest {
    /// Base64-encoded serialized legacy `solana_transaction::Transaction`
    /// already signed by `seat_zero_signer` and `seat_one_signer`.
    pub tx_base64: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CoSignResponse {
    pub signed_tx_base64: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ErrorResponse {
    pub error: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientWsMessage {
    Ping,
    GetLobby,
    JoinQueue {
        wallet: String,
        display_name: String,
        wager_lamports: u64,
        ruleset: Ruleset,
    },
    AcceptQueueEntry {
        entry_id: String,
        wallet: String,
        display_name: String,
    },
    LeaveQueue {
        wallet: String,
    },
    SubscribeRoom {
        room_id: String,
        wallet: Option<String>,
    },
    LeaveRoom {
        room_id: String,
    },
    AnnounceMatchCreated {
        room_id: String,
        match_pubkey: String,
        creator: String,
    },
    AbortMatchSetup {
        room_id: String,
        reason: String,
    },
    SubmitLockIntent {
        room_id: String,
        round_number: u8,
        turn_number: u8,
        seat: u8,
        session_signer: String,
        commitment_hex: String,
    },
    RelayPartialBatchTx {
        room_id: String,
        phase: String, // "lock" | "reveal"
        round_number: u8,
        turn_number: u8,
        partial_tx_base64: String,
    },
    ReportBatchFailure {
        room_id: String,
        phase: String,
        round_number: u8,
        turn_number: u8,
        error: String,
    },
    SubmitRevealIntent {
        room_id: String,
        round_number: u8,
        turn_number: u8,
        seat: u8,
        session_signer: String,
        plan: TurnPlan,
        salt_hex: String,
    },
    NotifyTurnConfirmed {
        room_id: String,
        phase: String,
        tx_signature: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerWsEvent {
    Welcome {
        fee_payer_pubkey: String,
        cosign_enabled: bool,
        online_count: usize,
        waiting: Vec<LobbyQueueItem>,
    },
    Pong,
    LobbySnapshot {
        online_count: usize,
        waiting: Vec<LobbyQueueItem>,
    },
    QueueWaiting {
        bucket_key: String,
        entry_id: String,
    },
    QueueMatched {
        room_id: String,
        creator_wallet: String,
        opponent_wallet: String,
        suggested_match_id: u64,
        wager_lamports: u64,
        ruleset: Ruleset,
    },
    RoomSubscribed {
        room_id: String,
        peer_count: usize,
        match_pubkey: Option<String>,
    },
    PeerPresence {
        room_id: String,
        peer_count: usize,
    },
    MatchReadyToJoin {
        room_id: String,
        match_pubkey: String,
        creator: String,
    },
    MatchSetupAborted {
        room_id: String,
        reason: String,
    },
    PeerLockedIntent {
        room_id: String,
        round_number: u8,
        turn_number: u8,
        seat: u8,
    },
    BatchLockReady {
        room_id: String,
        round_number: u8,
        turn_number: u8,
        seat_zero_signer: String,
        seat_one_signer: String,
        commitment_zero_hex: String,
        commitment_one_hex: String,
    },
    PartialBatchTxRelayed {
        room_id: String,
        phase: String,
        round_number: u8,
        turn_number: u8,
        partial_tx_base64: String,
    },
    BatchRetryNeeded {
        room_id: String,
        phase: String,
        round_number: u8,
        turn_number: u8,
        error: String,
    },
    PeerRevealedIntent {
        room_id: String,
        round_number: u8,
        turn_number: u8,
        seat: u8,
    },
    BatchRevealReady {
        room_id: String,
        round_number: u8,
        turn_number: u8,
        seat_zero_signer: String,
        seat_one_signer: String,
        plan_zero: TurnPlan,
        salt_zero_hex: String,
        plan_one: TurnPlan,
        salt_one_hex: String,
    },
    TurnTxConfirmed {
        room_id: String,
        phase: String,
        tx_signature: String,
    },
    Error {
        message: String,
    },
}
