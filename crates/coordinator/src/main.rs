pub mod cosigner;
pub mod protocol;
pub mod queue;
pub mod rooms;

use std::{
    collections::{HashMap, VecDeque},
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    extract::{
        ws::{Message, WebSocket},
        State, WebSocketUpgrade,
    },
    http::{HeaderValue, Method, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use cosigner::{validate_and_cosign_batch_tx, CAT_MOUSE_PROGRAM_ID_STR};
use protocol::{
    ClientWsMessage, CoSignRequest, CoSignResponse, ErrorResponse, HealthResponse, ServerWsEvent,
};
use queue::{MatchmakingQueue, QueueEntrant};
use rooms::{LockIntent, RevealIntent, RoomChannel};
use solana_keypair::Keypair;
use solana_pubkey::Pubkey;
use solana_signer::Signer;
use tokio::sync::{broadcast, mpsc, RwLock};
use tower_http::cors::{Any, CorsLayer};
use tracing::{info, warn};

const ROOM_IDLE_TTL: Duration = Duration::from_secs(30 * 60);
const COSIGN_RATE_WINDOW: Duration = Duration::from_secs(60);
const COSIGN_MAX_PER_WINDOW: usize = 120;

pub struct CoordinatorState {
    pub fee_payer: Keypair,
    pub program_id: Pubkey,
    pub inner: RwLock<CoordinatorMutable>,
}

#[derive(Default)]
pub struct CoordinatorMutable {
    pub queue: MatchmakingQueue,
    pub rooms: HashMap<String, RoomChannel>,
    pub cosign_timestamps: VecDeque<Instant>,
}

type SharedCoordinator = Arc<CoordinatorState>;

fn load_or_generate_fee_payer() -> (Keypair, bool) {
    if let Ok(secret_json) = std::env::var("COORDINATOR_KEYPAIR_JSON") {
        if let Ok(bytes) = serde_json::from_str::<Vec<u8>>(&secret_json) {
            if let Ok(kp) = Keypair::try_from(bytes.as_slice()) {
                return (kp, true);
            }
        }
        warn!("COORDINATOR_KEYPAIR_JSON was set but failed to parse as a 64-byte Solana keypair array");
    }
    if let Ok(path) = std::env::var("COORDINATOR_KEYPAIR_PATH") {
        if let Ok(contents) = std::fs::read_to_string(&path) {
            if let Ok(bytes) = serde_json::from_str::<Vec<u8>>(&contents) {
                if let Ok(kp) = Keypair::try_from(bytes.as_slice()) {
                    return (kp, true);
                }
            }
        }
        warn!("COORDINATOR_KEYPAIR_PATH={path} failed to load as a valid Solana keypair");
    }
    (Keypair::new(), false)
}

fn build_cors_layer() -> CorsLayer {
    if let Ok(raw) = std::env::var("ALLOWED_ORIGINS") {
        let origins: Vec<HeaderValue> = raw
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .filter_map(|s| s.parse::<HeaderValue>().ok())
            .collect();
        if !origins.is_empty() {
            return CorsLayer::new()
                .allow_origin(origins)
                .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
                .allow_headers(Any);
        }
    }
    CorsLayer::permissive()
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info".into()),
        )
        .init();

    let (fee_payer, from_config) = load_or_generate_fee_payer();
    let program_id: Pubkey = std::env::var("CAT_MOUSE_PROGRAM_ID")
        .unwrap_or_else(|_| CAT_MOUSE_PROGRAM_ID_STR.to_owned())
        .parse()
        .expect("valid CAT_MOUSE_PROGRAM_ID");

    if !from_config {
        warn!(
            "Using ephemeral UNFUNDED fee-payer {}! Set COORDINATOR_KEYPAIR_JSON or COORDINATOR_KEYPAIR_PATH for devnet/production co-signing.",
            fee_payer.pubkey()
        );
    }

    info!(
        "Cat & Mouse Coordinator ready | fee_payer={} | program_id={}",
        fee_payer.pubkey(),
        program_id
    );

    let state: SharedCoordinator = Arc::new(CoordinatorState {
        fee_payer,
        program_id,
        inner: RwLock::new(CoordinatorMutable::default()),
    });

    // Periodically reap idle rooms with zero subscribers to prevent unbounded memory growth.
    let reaper_state = Arc::clone(&state);
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(300));
        loop {
            interval.tick().await;
            let mut guard = reaper_state.inner.write().await;
            let before = guard.rooms.len();
            guard.rooms.retain(|_, room| {
                room.tx.receiver_count() > 0 || room.last_activity.elapsed() < ROOM_IDLE_TTL
            });
            let removed = before.saturating_sub(guard.rooms.len());
            if removed > 0 {
                info!("Reaped {removed} idle room(s); active rooms={}", guard.rooms.len());
            }
        }
    });

    let app = Router::new()
        .route("/health", get(health_handler))
        .route("/api/cosign", post(cosign_handler))
        .route("/ws", get(ws_upgrade_handler))
        .layer(build_cors_layer())
        .with_state(state);

    let host: IpAddr = std::env::var("HOST")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or_else(|| IpAddr::from([0, 0, 0, 0]));
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(8787);
    let addr = SocketAddr::from((host, port));
    info!("Listening on http://{addr}");

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("bind coordinator port");
    axum::serve(listener, app).await.expect("serve coordinator");
}

async fn health_handler(State(state): State<SharedCoordinator>) -> Json<HealthResponse> {
    Json(HealthResponse {
        ok: true,
        service: "cat-mouse-coordinator",
        fee_payer_pubkey: state.fee_payer.pubkey().to_string(),
        program_id: state.program_id.to_string(),
    })
}

async fn cosign_handler(
    State(state): State<SharedCoordinator>,
    Json(req): Json<CoSignRequest>,
) -> Result<Json<CoSignResponse>, (StatusCode, Json<ErrorResponse>)> {
    {
        let mut guard = state.inner.write().await;
        let now = Instant::now();
        while guard
            .cosign_timestamps
            .front()
            .is_some_and(|ts| now.duration_since(*ts) >= COSIGN_RATE_WINDOW)
        {
            guard.cosign_timestamps.pop_front();
        }
        if guard.cosign_timestamps.len() >= COSIGN_MAX_PER_WINDOW {
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                Json(ErrorResponse {
                    error: "coordinator co-sign rate limit exceeded; retry shortly or use direct wallet fallback".to_owned(),
                }),
            ));
        }
        guard.cosign_timestamps.push_back(now);
    }

    match validate_and_cosign_batch_tx(&req.tx_base64, &state.fee_payer, &state.program_id) {
        Ok(signed_tx_base64) => Ok(Json(CoSignResponse { signed_tx_base64 })),
        Err(error) => Err((StatusCode::BAD_REQUEST, Json(ErrorResponse { error }))),
    }
}

async fn ws_upgrade_handler(
    ws: WebSocketUpgrade,
    State(state): State<SharedCoordinator>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_ws_client(socket, state))
}

async fn handle_ws_client(mut socket: WebSocket, state: SharedCoordinator) {
    let (direct_tx, mut direct_rx) = mpsc::unbounded_channel::<ServerWsEvent>();
    let mut room_rx: Option<broadcast::Receiver<ServerWsEvent>> = None;
    let mut active_wallet: Option<String> = None;

    let _ = direct_tx.send(ServerWsEvent::Welcome {
        fee_payer_pubkey: state.fee_payer.pubkey().to_string(),
    });

    loop {
        tokio::select! {
            Some(ev) = direct_rx.recv() => {
                if send_ws_json(&mut socket, &ev).await.is_err() {
                    break;
                }
            }
            Ok(ev) = async {
                match &mut room_rx {
                    Some(rx) => rx.recv().await,
                    None => std::future::pending().await,
                }
            } => {
                if send_ws_json(&mut socket, &ev).await.is_err() {
                    break;
                }
            }
            incoming = socket.recv() => {
                let Some(Ok(msg)) = incoming else { break; };
                match msg {
                    Message::Text(text) => {
                        match serde_json::from_str::<ClientWsMessage>(&text) {
                            Ok(cmd) => {
                                handle_ws_command(
                                    cmd,
                                    &state,
                                    &direct_tx,
                                    &mut room_rx,
                                    &mut active_wallet,
                                ).await;
                            }
                            Err(err) => {
                                let _ = direct_tx.send(ServerWsEvent::Error {
                                    message: format!("invalid message payload: {err}"),
                                });
                            }
                        }
                    }
                    Message::Close(_) => break,
                    _ => {}
                }
            }
        }
    }

    if let Some(wallet) = active_wallet {
        let mut guard = state.inner.write().await;
        guard.queue.remove_wallet(&wallet);
    }
}

async fn handle_ws_command(
    cmd: ClientWsMessage,
    state: &SharedCoordinator,
    direct_tx: &mpsc::UnboundedSender<ServerWsEvent>,
    room_rx: &mut Option<broadcast::Receiver<ServerWsEvent>>,
    active_wallet: &mut Option<String>,
) {
    let mut guard = state.inner.write().await;

    match cmd {
        ClientWsMessage::JoinQueue {
            wallet,
            display_name,
            wager_lamports,
            ruleset,
        } => {
            *active_wallet = Some(wallet.clone());
            let entrant = QueueEntrant {
                wallet,
                display_name,
                wager_lamports,
                ruleset,
                sender: direct_tx.clone(),
            };
            if let Some((creator, opponent, room_id, suggested_match_id)) =
                guard.queue.enqueue_or_pair(entrant)
            {
                guard
                    .rooms
                    .entry(room_id.clone())
                    .or_insert_with(RoomChannel::new);
                let matched_ev = ServerWsEvent::QueueMatched {
                    room_id,
                    creator_wallet: creator.wallet,
                    opponent_wallet: opponent.wallet,
                    suggested_match_id,
                    wager_lamports,
                    ruleset,
                };
                let _ = creator.sender.send(matched_ev.clone());
                let _ = opponent.sender.send(matched_ev);
            }
        }
        ClientWsMessage::LeaveQueue { wallet } => {
            if active_wallet.as_deref() == Some(wallet.as_str()) {
                guard.queue.remove_wallet(&wallet);
            }
        }
        ClientWsMessage::SubscribeRoom { room_id, wallet } => {
            if let Some(w) = wallet {
                *active_wallet = Some(w);
            }
            let room = guard
                .rooms
                .entry(room_id.clone())
                .or_insert_with(RoomChannel::new);
            room.touch();
            let rx = room.tx.subscribe();
            let peer_count = room.tx.receiver_count();
            *room_rx = Some(rx);
            let _ = direct_tx.send(ServerWsEvent::RoomSubscribed {
                room_id,
                peer_count,
                match_pubkey: room.match_pubkey.clone(),
            });
        }
        ClientWsMessage::AnnounceMatchCreated {
            room_id,
            match_pubkey,
            creator,
        } => {
            let room = guard
                .rooms
                .entry(room_id.clone())
                .or_insert_with(RoomChannel::new);
            room.touch();
            room.match_pubkey = Some(match_pubkey.clone());
            let _ = room.tx.send(ServerWsEvent::MatchReadyToJoin {
                room_id,
                match_pubkey,
                creator,
            });
        }
        ClientWsMessage::SubmitLockIntent {
            room_id,
            round_number,
            turn_number,
            seat,
            session_signer,
            commitment_hex,
        } => {
            if seat > 1 {
                return;
            }
            let room = guard
                .rooms
                .entry(room_id.clone())
                .or_insert_with(RoomChannel::new);
            room.touch();
            let slots = room
                .locks
                .entry((round_number, turn_number))
                .or_insert_with(|| [None, None]);
            let already_same = slots[usize::from(seat)].as_ref().is_some_and(|prev| {
                prev.session_signer == session_signer && prev.commitment_hex == commitment_hex
            });
            if already_same {
                return;
            }
            slots[usize::from(seat)] = Some(LockIntent {
                session_signer,
                commitment_hex,
            });
            let _ = room.tx.send(ServerWsEvent::PeerLockedIntent {
                room_id: room_id.clone(),
                round_number,
                turn_number,
                seat,
            });

            if let [Some(s0), Some(s1)] = slots {
                let _ = room.tx.send(ServerWsEvent::BatchLockReady {
                    room_id,
                    round_number,
                    turn_number,
                    seat_zero_signer: s0.session_signer.clone(),
                    seat_one_signer: s1.session_signer.clone(),
                    commitment_zero_hex: s0.commitment_hex.clone(),
                    commitment_one_hex: s1.commitment_hex.clone(),
                });
            }
        }
        ClientWsMessage::RelayPartialBatchTx {
            room_id,
            phase,
            round_number,
            turn_number,
            partial_tx_base64,
        } => {
            if let Some(room) = guard.rooms.get_mut(&room_id) {
                room.touch();
                let _ = room.tx.send(ServerWsEvent::PartialBatchTxRelayed {
                    room_id,
                    phase,
                    round_number,
                    turn_number,
                    partial_tx_base64,
                });
            }
        }
        ClientWsMessage::SubmitRevealIntent {
            room_id,
            round_number,
            turn_number,
            seat,
            session_signer,
            plan,
            salt_hex,
        } => {
            if seat > 1 {
                return;
            }
            let room = guard
                .rooms
                .entry(room_id.clone())
                .or_insert_with(RoomChannel::new);
            room.touch();
            let both_locked = room
                .locks
                .get(&(round_number, turn_number))
                .map(|pair| pair[0].is_some() && pair[1].is_some())
                .unwrap_or(true);
            if !both_locked {
                warn!("reveal submitted before both locks in room {room_id}");
            }

            let slots = room
                .reveals
                .entry((round_number, turn_number))
                .or_insert_with(|| [None, None]);
            let already_same = slots[usize::from(seat)].as_ref().is_some_and(|prev| {
                prev.session_signer == session_signer && prev.salt_hex == salt_hex
            });
            if already_same {
                return;
            }
            slots[usize::from(seat)] = Some(RevealIntent {
                session_signer,
                plan,
                salt_hex,
            });
            let _ = room.tx.send(ServerWsEvent::PeerRevealedIntent {
                room_id: room_id.clone(),
                round_number,
                turn_number,
                seat,
            });

            if let [Some(r0), Some(r1)] = slots {
                let _ = room.tx.send(ServerWsEvent::BatchRevealReady {
                    room_id,
                    round_number,
                    turn_number,
                    seat_zero_signer: r0.session_signer.clone(),
                    seat_one_signer: r1.session_signer.clone(),
                    plan_zero: r0.plan.clone(),
                    salt_zero_hex: r0.salt_hex.clone(),
                    plan_one: r1.plan.clone(),
                    salt_one_hex: r1.salt_hex.clone(),
                });
            }
        }
        ClientWsMessage::NotifyTurnConfirmed {
            room_id,
            phase,
            tx_signature,
        } => {
            if let Some(room) = guard.rooms.get_mut(&room_id) {
                room.touch();
                let _ = room.tx.send(ServerWsEvent::TurnTxConfirmed {
                    room_id,
                    phase,
                    tx_signature,
                });
            }
        }
    }
}

async fn send_ws_json(socket: &mut WebSocket, ev: &ServerWsEvent) -> Result<(), axum::Error> {
    let payload = serde_json::to_string(ev).expect("serialize ServerWsEvent");
    socket.send(Message::Text(payload.into())).await
}
