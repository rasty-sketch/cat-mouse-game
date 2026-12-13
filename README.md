# Cat & Mouse — Kitchen Tabletop Strategy on Solana

A modular, simultaneous-move tactical game built with a **shared pure-Rust game engine**, a **Solana Anchor 1.1.2 on-chain program** (with popup-free **Session Keys**, **Metaplex Core** cosmetic outfits, provably fair **Kitchen Spin** ability drops, and automatic escrow settlement), a **non-custodial Axum Coordinator**, and a **2.5D Kitchen Tabletop Diorama** frontend (`Vite 6` + `React 19` + `HiDPI 2D Canvas` + `GSAP` + `WASM`).

## Live Solana Devnet Deployment

| Resource | Devnet Address / Signature |
| --- | --- |
| **Live Web App (GitHub Pages)** | https://rasty-sketch.github.io/cat-mouse-game/ |
| **Program ID (`cat_mouse`)** | `BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v` |
| **GlobalConfig PDA** | `GfvnTkfHNcHQmgGuv2JcwM6RHheyp8iNjiL4YPFr7cpC` |
| **Metaplex Core Outfit Collection** | `4MjyyyT4Q738Tm6mcyqWC6SoxQMJbmKE9xrd8MkzHKYc` |
| **Deploy Tx** | `SVC6hCCg1agU9Qz3LGV5MhYHma3r3sU9xkahVQTLXif1uzWC3YDuYSYSqHAKih4ExLECPrrmv7TBpnDt5MRAYWn` |
| **Initialize Config Tx** | `4fMbtWFjZyUAXSG7W9SVgvZcYcMUYcNioJvENtfrDr2ARX2uNuMWxDp471wiPUCrp9dh3riAjjg3zcABmkBiFfJP` |

## Monorepo Architecture

```text
cat-mouse-game/
├── crates/
│   ├── engine/               # Pure modular Rust rules, dynamic NxM board, 6-power Kitchen Spin, AI bot
│   ├── engine-wasm/          # WebAssembly bindings for 0ms browser validation & Offline Practice Mode
│   └── coordinator/          # Non-custodial Axum WS matchmaking + fee-payer batch co-signer
├── programs/
│   └── cat_mouse/            # Anchor 1.1.2 on-chain program (UC-01..UC-08) + LiteSVM integration suite
├── apps/
│   └── web/                  # Style 1 — 2.5D Kitchen Tabletop Diorama (Vite + React 19 + 2D Canvas + GSAP)
├── capstone/
│   ├── LOI-ready.md          # Turbin3 Letter of Intent & Use Cases
│   └── LOI-turbin3.pdf       # 4-page formatted Capstone LOI PDF
└── docs/
    ├── cat-mouse-foundation-plan.md
    └── modular-extension-guide.md
```

## Quick Start

### 1. Run Engine, Coordinator & Full On-Chain LiteSVM Tests
```bash
cargo test -p cat_mouse_engine
cargo test -p cat_mouse_coordinator
anchor build
cargo test -p cat_mouse --test litesvm_suite
```

### 2. Build WASM & Launch the 2.5D Kitchen Tabletop UI
```bash
pnpm install
pnpm run build:wasm
pnpm dev:web
```
Open `http://127.0.0.1:5173` — **Kitchen Chaos Practice Mode** starts immediately with zero wallet setup required!

### 3. Run Coordinator (Optional — for Random Matchmaking & Co-Signed Batch Txs)
```bash
pnpm dev:coordinator
```

### 4. Ship to Solana Devnet & Production Hosting
1. **Deploy the Anchor program to Devnet** (override `CAT_MOUSE_METADATA_BASE_URL` if hosting on a custom domain):
   ```bash
   solana config set --url devnet
   solana airdrop 5 # ensure deployer wallet has enough devnet SOL
   CAT_MOUSE_METADATA_BASE_URL="https://your-app.vercel.app/metadata" anchor build
   pnpm run deploy:devnet
   pnpm run config:init:devnet -- --collection-uri "https://your-app.vercel.app/metadata/collection.json"
   pnpm run config:status:devnet
   ```
2. **Deploy the Coordinator** (Fly.io / Railway / Render using [crates/coordinator/Dockerfile](crates/coordinator/Dockerfile) & [crates/coordinator/fly.toml](crates/coordinator/fly.toml)):
   - Fund a dedicated devnet fee-payer keypair (`solana-keygen new -o coordinator.json && solana airdrop 2 $(solana-keygen pubkey coordinator.json) --url devnet`).
   - Set `COORDINATOR_KEYPAIR_JSON` and `ALLOWED_ORIGINS` secrets.
3. **Deploy the Web App** (Vercel / Cloudflare Pages):
   - Copy `.env.example` vars (`VITE_SOLANA_RPC_URL`, `VITE_COORDINATOR_HTTP_URL`, `VITE_COORDINATOR_WS_URL`).
   - Use `pnpm run build:web:full` (or commit generated `apps/web/src/wasm-pkg/` if your frontend builder doesn't install Rust/`wasm-pack`).

## Kitchen Chaos Ruleset Highlights
- **Asymmetric Movement:** Mouse moves in **all 8 directions** (cardinal + diagonal) plus `Stay`; Cat moves in **4 cardinal directions** plus `Stay` with escalating speed (`1` → `2` → `3`).
- **Uncapped, Persistent Mouse Stamina Bank:** Every time the Mouse chooses `Stay` and survives, it banks **`+1` bonus step with no cap**. Saved steps persist indefinitely across the round and only spend what is used above the `1` base step.
- **Periodic Random Cat "Kitchen Spin" Wheel:** Every **3 completed turns AND right before the final turn** (after Turns `3, 6, 9, 11` in a 12-turn round), Cat spins 1 random power (derived on-chain from both players' revealed commit salts):
  1. **Cheese Crate** (`PlaceWall`) — Pre-move obstacle (`3` turns); bonks same-turn entry & shields against Rolling Pins.
  2. **Flying Blue Slipper** (`ShoeSnipe`) — Post-move ranged snipe (`2..=4` Manhattan distance) over obstacles.
  3. **Rolling Pin** (`RollingPin`) — Post-move cardinal lane bowl; smashes 1 crate or catches an unshielded Mouse.
  4. **Melted Butter Slick** (`ButterSlick`) — Pre-move floor puddle (`3` turns); sends Mouse sliding along its step vector (including diagonals!).
  5. **Snap Mousetrap** (`PlaceTrap`) — Pre-move floor hazard (`4` turns); stepping or sliding onto it catches the Mouse.
  6. **Espresso Zoomies** (`EspressoDash`) — Instant `+2` bonus Cat movement steps for that turn.
- **Dynamic Boards:** Supports `5×5`, `6×6`, `7×7`, `8×8` (up to `9×9`) out of the box without contract upgrades.
- See [docs/modular-extension-guide.md](docs/modular-extension-guide.md) for adding new powers in 3 small steps.
