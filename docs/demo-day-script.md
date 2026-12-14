# Cat & Mouse — Demo Day Presentation Script (~4 Minutes)

Target runtime: **3m 45s – 4m 15s** (strict hard limit: **5 minutes**).

## Pre-Flight Checklist (5 Minutes Before Your Slot)

Have your **slides**, **demo video**, **3 tabs**, and **terminal** ready so you can share immediately:

1. **Slides (Turbin3 strict 5-slide cut):** `capstone/Cat-and-Mouse-Demo-Day-5-Slides.pptx` (Full 9-slide Superteam hackathon pitch deck is in `capstone/Cat-and-Mouse-Pitch-Deck.pptx`)
2. **Gameplay Demo Video (18.6s crisp MP4):** `docs/cat-mouse-gameplay-demo.mp4` — shows Flying Blue Slipper snipe, Mouse `+3` stamina bank, Kitchen Spin rolling `Espresso +2`, full Round 1 → Round 2 role swap (8-way Mouse movement), and the Metaplex Core Wardrobe in 18 seconds flat!
3. **Tab 1 — Live Web App:** https://rasty-sketch.github.io/cat-mouse-game/ (already loaded on the live Kitchen Tabletop board)
4. **Tab 2 — GitHub Repo README:** https://github.com/rasty-sketch/cat-mouse-game (scrolled near the Architecture Diagram & Devnet Deployment table)
5. **Tab 3 — Solscan Devnet Program:** https://solscan.io/account/BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v?cluster=devnet
6. **Terminal (or pre-recorded backup clip):** Ready in `/home/rastii/cat-mouse-game` with `pnpm run test:devnet` (takes ~70s live because `UC-08b` waits out the 60s on-chain timeout — kick it off early or show a recording to stay safely under 5 minutes).

---

## Timed Talk Track

### 0:00 – 0:45 | Hook, Problem & Solution *(Show Tab 1: Live Tabletop UI)*
- "Hi everyone — I built **Cat & Mouse**, a simultaneous-move tactical tabletop strategy game running on Solana Devnet."
- "Building a real-time simultaneous strategy game on a public blockchain runs into three big UX and security problems:
  1. **Front-running:** If moves are public, player 2 just counters player 1.
  2. **Wallet popup fatigue:** Nobody wants to approve 30 Phantom popups in a single match.
  3. **Custody & stalled wagers:** If a game server holds keys or a losing player walks away, players lose trust or funds."
- "Here's how Cat & Mouse solves all three while feeling like a native game:" *(play 1–2 animated turns on the live Kitchen Tabletop board)*
  - "Same pure-Rust rules engine compiled to **WASM** in the browser for 0ms move previews, and compiled into our **Anchor 1.1.2** program on Solana Devnet for authoritative resolution."

### 0:45 – 1:45 | Architecture & On-Chain Design *(Show Tab 2: README Diagrams & Spec)*
- "Under the hood, the Anchor program (`BA3S3ed2...vu9v`) manages four PDA types: `GlobalConfig`, `OutfitClaimReceipt`, `MatchAccount`, and a dedicated 0-byte SOL escrow `vault`."
- "**Zero wallet popups during play:** Players sign *once* at `create_match` or `join_match` to deposit their wager and register an ephemeral, match-scoped **Session Key**. That session key can *only* sign `lock` and `reveal` turns for this match — never move SOL."
- "**Fair simultaneous turns + zero-oracle randomness:** Every turn uses domain-separated SHA-256 commit-reveal (`batch_lock_turns` → `batch_reveal_turns`). Both players' hidden 32-byte salts combine on-chain to roll the Cat's **Kitchen Spin** power wheel — Cheese Crates, Butter Slicks, Mousetraps, Rolling Pins — with zero oracle dependency."
- "**Cosmetic-only Metaplex Core NFTs:** Players can claim one free starter outfit NFT via CPI into our official Metaplex Core collection. On-chain `create_match` / `join_match` verifies ownership, collection, and exact asset name — with zero gameplay advantage."
- "**Zero custody:** Our optional Rust Axum coordinator only pairs players and co-signs shared batch transactions. If it ever goes down, players can finish turns directly or call permissionless `cancel_match` / `claim_timeout`."

### 1:45 – 3:15 | Devnet Verification & Passing Tests Demo *(Show Terminal / Recording + Tab 3: Solscan)*
- "Let's look at the tests running live against Solana Devnet (`pnpm run test:devnet`):"
  - **UC-01:** Verifies live `GlobalConfig` PDA and Metaplex Core collection on Devnet.
  - **UC-02:** Mints a real **Metaplex Core Chef Toque NFT** on Devnet with live metadata served from GitHub Pages, and verifies a duplicate claim is rejected.
  - **UC-03 / UC-04:** Creates and joins a `0.002 SOL` wagered match equipping that NFT + registering Session Keys, while proving low wagers and outfit style spoofing are rejected on-chain.
  - **UC-05 / UC-06:** Plays a complete 2-round match via Session-Key `batch_lock_turns` and `batch_reveal_turns` (also rejecting a tampered salt), automatically paying out `+0.004 SOL` to the winner on the final reveal.
  - **UC-07 / UC-08:** Cancels an unmatched challenge for a 100% refund, rejects an early timeout attempt, and claims a real post-`turn_deadline` timeout forfeit on Devnet (`+0.002 SOL`).
- "Alongside those **7/7 live Devnet E2E tests**, we also have **10/10** Rust engine tests, **3/3** coordinator security tests, and **9/9** Anchor LiteSVM integration tests covering all 49 specification requirements — including lamport conservation fuzzing."
- *(Briefly flash Solscan Devnet program/settlement transaction tab to prove real on-chain execution.)*

### 3:15 – 3:50 | Wrap-Up & Takeaways
- "Everything is live and reproducible right now:
  - Live frontend on GitHub Pages with offline practice & Devnet wallet support,
  - Deployed Anchor program + Metaplex Core collection on Devnet,
  - Full specs, Mermaid architecture diagrams, and reproducible Devnet + LiteSVM test suites in the README."
- "Thanks everyone — happy to take any questions!"

---

## Quick Q&A Cheat Sheet
- **Why a 0-byte `vault` PDA instead of holding SOL on `MatchAccount`?** Keeping wager lamports separate from `MatchAccount` rent guarantees exact lamport conservation (`vault` drains to literally `0` on every terminal state) and avoids rent-exemption edge cases.
- **Can a session key steal my wallet's SOL?** No. `SessionAuth` is bound to one `MatchAccount` + expiry timestamp and is only checked in `lock_turn` / `reveal_turn` / batch equivalents. Payouts always route strictly to the snapshotted `match_account.players[0..2]` and `treasury_snapshot` addresses.
- **What if the coordinator goes offline mid-match?** Players have direct fallback instructions (`lock_turn`, `reveal_turn`) and permissionless `claim_timeout` once `turn_deadline` passes.
