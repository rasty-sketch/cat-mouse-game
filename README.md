# Cat & Mouse — Kitchen Tabletop Strategy on Solana

A simultaneous-move tactical tabletop game on Solana combining a **shared pure-Rust rules engine**, an **Anchor 1.1.2 on-chain program** (with popup-free **Session Keys**, **Metaplex Core** cosmetic outfits, provably fair **Kitchen Spin** power drops, and automatic SOL escrow settlement), a **non-custodial Axum Coordinator**, and a **2.5D Kitchen Tabletop Diorama** web app (`Vite 6` + `React 19` + `HiDPI 2D Canvas` + `GSAP` + `WASM`).

![Cat & Mouse Live Kitchen Tabletop UI](docs/screenshots/live-tabletop-ui.png)

## Live Deployment & Solana Devnet Program

| Resource | Address / Link |
| --- | --- |
| **Live Web App + Coordinator (Cloudflare Workers)** | https://cat-mouse-game.rasty-sketch.workers.dev/ |
| **Live Web App Mirror (GitHub Pages)** | https://rasty-sketch.github.io/cat-mouse-game/ |
| **Live Coordinator Health Endpoint** | https://cat-mouse-game.rasty-sketch.workers.dev/health |
| **Devnet Program ID (`cat_mouse`)** | [`BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v`](https://solscan.io/account/BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v?cluster=devnet) |
| **GlobalConfig PDA** | [`GfvnTkfHNcHQmgGuv2JcwM6RHheyp8iNjiL4YPFr7cpC`](https://solscan.io/account/GfvnTkfHNcHQmgGuv2JcwM6RHheyp8iNjiL4YPFr7cpC?cluster=devnet) |
| **Metaplex Core Outfit Collection** | [`4MjyyyT4Q738Tm6mcyqWC6SoxQMJbmKE9xrd8MkzHKYc`](https://solscan.io/account/4MjyyyT4Q738Tm6mcyqWC6SoxQMJbmKE9xrd8MkzHKYc?cluster=devnet) |
| **Live NFT Metadata Endpoint** | https://rasty-sketch.github.io/cat-mouse-game/metadata/chef-toque.json |
| **Initial Devnet Deploy Tx** | [`SVC6hCCg...MRAYWn`](https://solscan.io/tx/SVC6hCCg1agU9Qz3LGV5MhYHma3r3sU9xkahVQTLXif1uzWC3YDuYSYSqHAKih4ExLECPrrmv7TBpnDt5MRAYWn?cluster=devnet) |
| **Initialize Config + Collection Tx** | [`4fMbtWFj...BiFfJP`](https://solscan.io/tx/4fMbtWFjZyUAXSG7W9SVgvZcYcMUYcNioJvENtfrDr2ARX2uNuMWxDp471wiPUCrp9dh3riAjjg3zcABmkBiFfJP?cluster=devnet) |
| **Program Upgrade Tx (Live Metadata URIs)** | [`3MgSfxNa...F3Q97rY`](https://solscan.io/tx/3MgSfxNa8BaRYfNqfv7M7qC5kkiRKsgQ1taP1zrjAuXdadiop5xs66FNGKuBAyp1ScJJpg24uwhEiB5NtF3Q97rY?cluster=devnet) |

---

## Problem & Solution

Building a competitive, simultaneous-move strategy game fully on a public blockchain presents four core challenges:

1. **Public Mempool Front-Running:** If players submit plaintext moves directly, the second player can read the first player's move and counter it.
   - **Solution:** Every turn uses domain-separated **SHA-256 commit-reveal** (`lock` → `reveal`). Both players' hidden 32-byte salts are combined on-chain (`CAT_MOUSE_KITCHEN_SPIN_V1`) to derive provably fair, un-manipulable **Kitchen Spin** ability rolls with zero oracle dependency.
2. **Wallet Popup Fatigue:** Signing 24–48 wallet popups per match destroys game feel.
   - **Solution:** Players approve **one** main-wallet signature at match entry (`create_match` / `join_match`) that registers an ephemeral, match-scoped **Session Key** (`SessionAuth`). All subsequent `lock` and `reveal` turns sign silently in the browser—while fund transfers, cancellations, and timeouts remain strictly gated to main wallets.
3. **High Per-Turn Transaction Overhead & Coordinator Trust:** Submitting four separate transactions per turn slows down gameplay, while giving a server custody of keys breaks decentralization.
   - **Solution:** An optional, strictly **non-custodial Axum Coordinator** pairs players and co-signs shared `batch_lock_turns` / `batch_reveal_turns` transactions (verifying both players' Ed25519 signatures and enforcing compute-budget caps). If the coordinator goes offline, players retain permissionless direct fallback instructions (`lock_turn`, `reveal_turn`, `cancel_match`, `claim_timeout`).
4. **Pay-to-Win Cosmetics & Stalled Wagers:** Competitive games lose integrity if NFTs grant stats or if losing players can stall escrow forever.
   - **Solution:** Optional **Metaplex Core** starter outfits (`Chef Toque`, `Bandit Bandana`, `Cozy Nightcap`) are verified on-chain (ownership + collection + exact asset name) yet have **zero gameplay effect**. Wagers sit in a dedicated 0-byte SOL escrow `vault` PDA with snapshotted fee/timeout terms, automatic payout on final reveal, and permissionless `claim_timeout` recovery if an opponent stalls.

---

## System Architecture

### Component Overview

```mermaid
flowchart LR
    subgraph Clients["Player Browsers (React 19 + Canvas + GSAP)"]
        UI["2.5D Kitchen Tabletop UI"]
        WASM["cat_mouse_engine (WASM) — 0ms Validation & Bot"]
        SK["Ephemeral Match Session Key & Main Wallet"]
        UI --> WASM
        UI --> SK
    end

    subgraph Relay["Optional Non-Custodial Coordinator (Rust / Axum)"]
        WS["WebSocket Matchmaking & Turn Relay"]
        CS["Strict Fee-Payer Co-Signer (Ed25519 + CU Cap)"]
        WS --> CS
    end

    subgraph Solana["Solana Devnet"]
        PROG["cat_mouse Anchor Program (BA3S3e...Fvu9v)"]
        ENG["Shared cat_mouse_engine (Deterministic Pipeline)"]
        PDAS["PDAs: GlobalConfig, OutfitClaimReceipt, MatchAccount, Vault"]
        CORE["Metaplex Core (CoREENxT...NhX7d)"]
        SYS["Solana System Program"]

        PROG --- ENG
        PROG --> PDAS
        PROG -. "CPI: CreateCollectionV2 / CreateV2" .-> CORE
        PROG -. "CPI: Escrow Transfer & Payout" .-> SYS
    end

    UI <-- "Matchmaking & Signed Batch Txs" --> WS
    CS -- "Co-Signed batch_lock / batch_reveal" --> PROG
    SK -- "Direct Wallet: Entry, NFT Mint, Fallbacks, Timeout" --> PROG
```

### Match Lifecycle, Commit-Reveal & Recovery Sequence

```mermaid
sequenceDiagram
    autonumber
    actor P0 as Seat 0 (Creator)
    actor P1 as Seat 1 (Opponent)
    participant Coord as Non-Custodial Coordinator
    participant Prog as cat_mouse (Solana Devnet)
    participant Vault as Escrow Vault PDA

    Note over P0,Prog: Optional Cosmetic Setup (UC-02)
    P0->>Prog: claim_starter_outfit(style_id)
    Prog-->>P0: Mints Metaplex Core NFT via CPI + OutfitClaimReceipt PDA

    Note over P0,Vault: Match Entry & Term Snapshotting (UC-03, UC-04)
    P0->>Prog: create_match(wager, ruleset, session_key_0, outfit)
    Prog->>Vault: Transfer wager_lamports (Seat 0)
    P1->>Prog: join_match(session_key_1, outfit)
    Prog->>Vault: Transfer wager_lamports (Seat 1)
    Prog-->>P0: Lifecycle = Active, Round 1 spawned

    Note over P0,Prog: Simultaneous Turn Loop — Zero Wallet Popups (UC-05, UC-06)
    loop Every Turn (Rounds 1 & 2, Roles Swap Between Rounds)
        P0->>Coord: Turn commitment hash + Session Key 0 sig
        P1->>Coord: Turn commitment hash + Session Key 1 sig
        Coord->>Prog: batch_lock_turns(commit_0, commit_1)
        P0->>Coord: Plaintext TurnPlan + 32-byte salt_0 + Session Key 0 sig
        P1->>Coord: Plaintext TurnPlan + 32-byte salt_1 + Session Key 1 sig
        Coord->>Prog: batch_reveal_turns(plan_0, salt_0, plan_1, salt_1)
        Prog->>Prog: Verify SHA-256 commits, resolve engine & Kitchen Spin
        Prog-->>P0: Emit TurnResolvedEvent
    end

    Note over P0,Vault: Automatic Settlement on Final Reveal (UC-06)
    Prog->>Vault: Pay winner (pot - fee) & treasury fee (or 100% refund on Draw)
    Prog-->>P0: Lifecycle = Settled, Emit MatchSettledEvent

    Note over P0,Vault: Permissionless Direct Fallbacks (UC-07, UC-08)
    alt Opponent Never Joins
        P0->>Prog: cancel_match() or claim_timeout()
        Prog->>Vault: Refund 100% of Seat 0 wager
    else Coordinator Offline or Opponent Stalls Past turn_deadline
        P0->>Prog: lock_turn() / reveal_turn() directly, then claim_timeout()
        Prog->>Vault: Forfeit pot to active player (or 100% split refund on mutual stall)
    end
```

---

## Program Specification

The full formal specification covering all **49 requirements (`REQ-01`–`REQ-49`)** and **8 use cases (`UC-01`–`UC-08`)** is available in [capstone/cat-and-mouse-program-specification.pdf](capstone/cat-and-mouse-program-specification.pdf) and [capstone/LOI-ready.md](capstone/LOI-ready.md).

### Accounts & PDA Seeds

| Account | PDA Seeds | Owner | Purpose |
| --- | --- | --- | --- |
| **`GlobalConfig`** | `["config"]` | `cat_mouse` | Stores `admin`, `treasury`, `outfit_collection`, `fee_bps` (`0..=500`), `default_join_timeout_secs`, `default_turn_timeout_secs` (`15..=86400`), `paused`, and `bump`. Also acts as the PDA update authority for the official Metaplex Core collection. |
| **`OutfitClaimReceipt`** | `["outfit_claim", player_pubkey]` | `cat_mouse` | Enforces strictly one free starter cosmetic outfit NFT per wallet (`player`, `asset`, `style_id`, `claimed_at`, `bump`). |
| **`MatchAccount`** | `["match", creator_pubkey, match_id.to_le_bytes()]` | `cat_mouse` | Authoritative state for a 2-player match: `lifecycle`, `phase`, `players[2]`, `session_keys[2]`, `equipped_outfits[2]`, snapshotted financial/timeout terms (`wager_lamports`, `fee_bps_snapshot`, `treasury_snapshot`, `join_deadline`, `turn_deadline`), commit-reveal slots, snapshotted `Ruleset`, and embedded `EngineMatchState`. |
| **`vault`** | `["vault", match_account_pubkey]` | System Program | Dedicated 0-byte SOL escrow PDA holding player stakes completely separate from `MatchAccount` rent so lamport conservation is exact to the single lamport. |

### Instructions (`IX-01` – `IX-11`)

| ID | Instruction | Use Case | Required Signers | Summary |
| --- | --- | --- | --- | --- |
| `IX-01` | `initialize_config` | `UC-01` | `admin`, `outfit_collection` | Initializes `GlobalConfig` PDA (validates fee/timeout bounds) and creates the official Metaplex Core collection via CPI with `GlobalConfig` as update authority. |
| `IX-02` | `update_config` | `UC-01` | `admin` | Updates `treasury`, `fee_bps`, default timeouts, or `paused` flag for *future* matches only; active matches retain snapshotted terms. |
| `IX-03` | `claim_starter_outfit` | `UC-02` | `player`, `outfit_asset` | Mints one optional Metaplex Core cosmetic NFT (`1`: Chef Toque, `2`: Bandit Bandana, `3`: Cozy Nightcap) into the official collection via CPI and writes `OutfitClaimReceipt`. |
| `IX-04` | `create_match` | `UC-03` | `creator` | Snapshots config terms & validated `Ruleset`, verifies optional `mpl-core` outfit ownership + collection + exact name, registers `session_keys[0]`, and transfers `wager_lamports` (`0` or `>= 0.001 SOL`) into `vault`. |
| `IX-05` | `join_match` | `UC-04` | `opponent` | Rejects self-join or expired `join_deadline`; verifies optional outfit, registers `session_keys[1]`, transfers matching wager into `vault`, spawns Round 1, and transitions to `Active`. |
| `IX-06` | `lock_turn` | `UC-05` | Seat wallet or Session Key | Individual fallback: records a single seat's 32-byte SHA-256 commitment and advances phase to `AwaitingReveals` once both seats lock. |
| `IX-07` | `batch_lock_turns` | `UC-05` | `fee_payer`, both Seat signers | Coordinator-friendly single-tx lock for both seats simultaneously (`AwaitingLocks` → `AwaitingReveals`). |
| `IX-08` | `reveal_turn` | `UC-06` | Seat wallet or Session Key | Individual fallback: verifies `TurnPlan` + `salt` against stored commitment; when both reveals exist, runs `cat_mouse_engine`, emits `TurnResolvedEvent`, and auto-settles on final turn. |
| `IX-09` | `batch_reveal_turns` | `UC-06` | `fee_payer`, both Seat signers | Coordinator-friendly single-tx reveal for both seats, engine resolution, Kitchen Spin derivation, and automatic payout on final turn. |
| `IX-10` | `cancel_match` | `UC-07` | `creator` | Cancels a `WaitingForOpponent` match before anyone joins and refunds 100% of `wager_lamports` with zero fee. |
| `IX-11` | `claim_timeout` | `UC-08` | Either participant wallet | Past `join_deadline` (unmatched): refunds Creator 100%. Past `turn_deadline` (active): awards pot (0% fee) to the non-stalling player, or refunds both players 100% if both stalled equally. |

### Cryptographic Commitments & Provably Fair Entropy

Shared identically between `crates/engine` (on-chain SBF) and `crates/engine-wasm` (browser):

- **Turn Commitment:** `SHA-256("CAT_MOUSE_TURN_COMMIT_V1" || match_pubkey || [round, turn, seat] || borsh(TurnPlan) || salt_32)`
- **Kitchen Spin Roll:** `SHA-256("CAT_MOUSE_KITCHEN_SPIN_V1" || match_pubkey || [round, turn] || salt_zero || salt_one)[0]`
- **Round Spawn Seed:** `u64::from_le_bytes(SHA-256("CAT_MOUSE_SPAWN_SEED_V1" || match_pubkey || [round] || entropy)[0..8])`

### Security Invariants Enforced On-Chain

- **Snapshot Immutability:** `update_config` never mutates `fee_bps_snapshot`, `treasury_snapshot`, `turn_timeout_secs`, or `ruleset` of already-created matches.
- **Zero-Advantage Outfit Verification:** Equipping a non-default outfit (`style_id ∈ {1, 2, 3}`) verifies `BaseAssetV1` account owner (`CoREENxT...`), `asset.owner == player`, `UpdateAuthority::Collection(config.outfit_collection)`, and exact `asset.name` matching `style_id` (preventing style spoofing). Outfit IDs are never passed into `cat_mouse_engine`.
- **Single Terminal Settlement & Exact Lamport Conservation:** `match_account.settled` guards against double payout, and `vault` drains to `0` lamports on every terminal state (`Settled`, `Cancelled`, `ClosedByTimeout`).
- **Session-Key Least Privilege:** Session keys are bound to a single `MatchAccount` and expiry timestamp, and can *only* sign `lock`/`reveal` instructions—never wagers, cancellations, or outfit mints.

---

## Passing Test Suites & Verification

### 1. Live Solana Devnet E2E Integration Suite (`7/7 Passing`)

Runs live against the deployed Devnet program `BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v`—creating real accounts, minting a real Metaplex Core NFT with live GitHub Pages metadata, playing a full 2-round wagered match via Session Keys + batched commit-reveal, checking invalid-input refusals, cancelling an unmatched challenge, and claiming a live post-deadline timeout forfeit:

```bash
pnpm run test:devnet
```

![Live Solana Devnet E2E Tests Passing](docs/screenshots/devnet-tests-passing.png)

#### Verified On-Chain Devnet Transactions from Test Run

| Check | Coverage | Live Devnet Proof (Solscan) |
| --- | --- | --- |
| **`UC-01`** | Live `GlobalConfig` PDA & Metaplex Core Collection check | [`GfvnTkfH...Fr7cpC`](https://solscan.io/account/GfvnTkfHNcHQmgGuv2JcwM6RHheyp8iNjiL4YPFr7cpC?cluster=devnet) |
| **`UC-02`** | Mint live Metaplex Core *Chef Toque* NFT + reject duplicate claim | [`21UQ3sQH...V3Skb3`](https://solscan.io/tx/21UQ3sQHb9nyBbuAZgjn53od29po3vWgQXDwa4xtKKFTUEgBtDqbpLbjdK7oH8sp1yzppt5X62pBvhYNMCV3Skb3?cluster=devnet) |
| **`UC-03 / UC-04`** | Create & join `0.002 SOL` match with minted NFT + Session Keys + low-wager & style-spoof refusals | [`2LeRQCJi...yST8Rq6`](https://solscan.io/account/2LeRQCJiHW9VbhRWjomFjqCZT9n3FR1wc1d9uyST8Rq6?cluster=devnet) |
| **`UC-05 / UC-06`** | Full 2-round Session-Key batched match, tampered-salt refusal, & automatic `+0.004 SOL` payout | [`4SuKNmDg...ydjEJ7V`](https://solscan.io/tx/4SuKNmDgEjbDLe1ENy4uoMvHyFbPxCPpjkykws4bzPZCiPG17vXQeWR2eWe2QJrq7f9NzYoUY4TjkLQZHydjEJ7V?cluster=devnet) |
| **`UC-07`** | Cancel unmatched `0.001 SOL` challenge + 100% refund | [`5r7oaii5...X1nnd3`](https://solscan.io/tx/5r7oaii5Vj1qkjSgwtj3KinTCJ8er4apAyTKomVUJHKT6iBBzrx2yjNdqjEvLLrMBeRA38WUSUGW2VufjYX1nnd3?cluster=devnet) |
| **`UC-08`** | Early-timeout refusal + live post-`turn_deadline` forfeit claim (`+0.002 SOL` to Opponent) | [`2vkM5cHf...bHrZZgi`](https://solscan.io/tx/2vkM5cHfhy9ugLsvuMU6AUvi4og2HKKETHNdMcyWSagfinFWqk1XLF82jefaQAKzeEz79kXZhJ2AT8xYRbHrZZgi?cluster=devnet) |

### 2. Engine (`10/10`), Coordinator (`3/3`), & Anchor LiteSVM Suite (`9/9` covering `REQ-01`–`REQ-49`)

Covers all 49 formal specification requirements including config bounds, outfit spoofing refusals, session key expiry, fee rounding, draws, mutual-stall refunds, and stateful lamport-conservation fuzzing:

```bash
cargo test -p cat_mouse_engine
cargo test -p cat_mouse_coordinator
anchor build
cargo test -p cat_mouse --test litesvm_suite
```

![Engine, Coordinator & Anchor LiteSVM Tests Passing](docs/screenshots/litesvm-tests-passing.png)

---

## Kitchen Chaos Ruleset Highlights

- **Asymmetric Movement:** Mouse moves in **all 8 directions** (cardinal + diagonal) plus `Stay`; Cat moves in **4 cardinal directions** plus `Stay` with escalating speed (`1` → `2` → `3`).
- **Uncapped, Persistent Mouse Stamina Bank:** Every time the Mouse chooses `Stay` and survives, it banks **`+1` bonus step with no cap**. Saved steps persist across the round and spend only what is used above the `1` base step.
- **Periodic Random Cat "Kitchen Spin" Wheel:** Every **3 completed turns AND right before the final turn** (after Turns `3, 6, 9, 11` in a 12-turn round), Cat spins 1 random power derived on-chain from both players' revealed commit salts:
  1. **Cheese Crate** (`PlaceWall`) — Pre-move obstacle (`3` turns); bonks same-turn entry & shields against Rolling Pins.
  2. **Flying Blue Slipper** (`ShoeSnipe`) — Post-move ranged snipe (`2..=4` Manhattan distance) over obstacles.
  3. **Rolling Pin** (`RollingPin`) — Post-move cardinal lane bowl; smashes 1 crate or catches an unshielded Mouse.
  4. **Melted Butter Slick** (`ButterSlick`) — Pre-move floor puddle (`3` turns); sends Mouse sliding along its step vector (including diagonals).
  5. **Snap Mousetrap** (`PlaceTrap`) — Pre-move floor hazard (`4` turns); stepping or sliding onto it catches the Mouse.
  6. **Espresso Zoomies** (`EspressoDash`) — Instant `+2` bonus Cat movement steps for that turn.
- **Dynamic Boards:** Supports `5×5`, `6×6`, `7×7`, `8×8` (up to `9×9`) out of the box without contract upgrades.
- See [docs/modular-extension-guide.md](docs/modular-extension-guide.md) for adding new powers in 3 small steps.

---

## Monorepo Layout

```text
cat-mouse-game/
├── crates/
│   ├── engine/               # Pure modular Rust rules, dynamic NxM board, 6-power Kitchen Spin, AI bot
│   ├── engine-wasm/          # WebAssembly bindings for 0ms browser validation & Offline Practice Mode
│   └── coordinator/          # Non-custodial Axum WS matchmaking + fee-payer batch co-signer
├── programs/
│   └── cat_mouse/            # Anchor 1.1.2 on-chain program (IX-01..IX-11) + LiteSVM suite (REQ-01..REQ-49)
├── apps/
│   ├── web/                  # 2.5D Kitchen Tabletop Diorama (Vite 6 + React 19 + 2D Canvas + GSAP)
│   └── worker/               # Cloudflare Workers + SQLite Durable Objects Coordinator & Static Asset Host
├── scripts/
│   ├── devnet-e2e.mjs        # Live Solana Devnet E2E test suite (UC-01..UC-08)
│   └── manage-config.mjs     # Devnet GlobalConfig & Metaplex Core Collection admin CLI
├── capstone/
│   ├── LOI-ready.md
│   ├── LOI-turbin3.pdf
│   ├── cat-and-mouse-program-specification.pdf
│   └── cat-and-mouse-individual-reflection.pdf
└── docs/
    ├── screenshots/          # Live UI, Devnet E2E, and LiteSVM passing test screenshots
    ├── cat-mouse-foundation-plan.md
    ├── modular-extension-guide.md
    └── demo-day-script.md
```

---

## Quick Start (Local Development)

### 1. Run Local Unit & LiteSVM Tests
```bash
cargo test -p cat_mouse_engine
cargo test -p cat_mouse_coordinator
anchor build
cargo test -p cat_mouse --test litesvm_suite
```

### 2. Run Live Solana Devnet E2E Tests
Requires a funded Devnet keypair at `~/.config/solana/id.json` (`~0.1 SOL` needed for temporary rent/fees; stakes are refunded during the run):
```bash
pnpm install
pnpm run test:devnet
```

### 3. Build WASM & Launch the 2.5D Kitchen Tabletop UI
```bash
pnpm run build:wasm
pnpm dev:web
```
Open `http://127.0.0.1:5173` — **Kitchen Chaos Practice Mode** starts immediately with zero wallet setup required, or connect Phantom / Solflare on **Solana Devnet** to claim a Metaplex Core outfit and play on-chain matches.

### 4. Run Coordinator (Optional — Random Matchmaking & Co-Signed Batch Txs)
```bash
pnpm dev:coordinator
```

### 5. Deploy & Configure Your Own Instance on Devnet
1. **Build & Deploy Program** (set `CAT_MOUSE_METADATA_BASE_URL` if hosting metadata on a custom domain):
   ```bash
   solana config set --url devnet
   CAT_MOUSE_METADATA_BASE_URL="https://<your-host>/metadata" anchor build
   pnpm run deploy:devnet
   pnpm run config:init:devnet -- --collection-uri "https://<your-host>/metadata/collection.json"
   pnpm run config:status:devnet
   ```
2. **Deploy Coordinator** (Fly.io / Railway / Render via [crates/coordinator/Dockerfile](crates/coordinator/Dockerfile) & [crates/coordinator/fly.toml](crates/coordinator/fly.toml)):
   - Fund a dedicated devnet fee-payer keypair and set `COORDINATOR_KEYPAIR_JSON` and `ALLOWED_ORIGINS`.
3. **Frontend Deployment:**
   - GitHub Pages auto-deploys from `main` via [.github/workflows/deploy-pages.yml](.github/workflows/deploy-pages.yml). For custom hosting, configure `.env.example` vars (`VITE_SOLANA_RPC_URL`, `VITE_COORDINATOR_HTTP_URL`, `VITE_COORDINATOR_WS_URL`) and run `pnpm run build:web:full`.
