# Cat & Mouse — Demo Day Presentation Script (~4 Minutes)

Target runtime: **3m 45s – 4m 15s** (strict hard limit: **5 minutes**).

## Pre-Flight Checklist (5 Minutes Before Your Slot)

Have your **slides**, **demo video**, **3 tabs**, and **terminal** ready so you can share immediately:

1. **Slides (Turbin3 strict 5-slide cut — use this tomorrow):** `capstone/Cat-and-Mouse-Demo-Day-5-Slides.pptx` (6-slide showcase version in `capstone/Cat-and-Mouse-Pitch-Deck.pptx`) — **Slide 4 has the 18.6s animated gameplay loop embedded right inside the wooden board frame**, so it auto-plays and loops in Presentation Mode (`F5`) with zero clicks or window switching!
2. **Standalone Backup MP4 (optional):** `docs/cat-mouse-gameplay-demo.mp4` (same 18.6s clip if you ever want full-screen playback outside slides).
3. **Tab 1 — Live Web App:** https://rasty-sketch.github.io/cat-mouse-game/ (already loaded on the live Kitchen Tabletop board)
4. **Tab 2 — GitHub Repo README:** https://github.com/rasty-sketch/cat-mouse-game (scrolled near the Architecture Diagram & Devnet Deployment table)
5. **Tab 3 — Solscan Devnet Program:** https://solscan.io/account/BA3S3ed2x2nDiq2XHYg3BPqnmF2oKL6imUHah8zFvu9v?cluster=devnet
6. **Terminal (or pre-recorded backup clip):** Ready in `/home/rastii/cat-mouse-game` with `pnpm run test:devnet` (takes ~70s live because `UC-08b` waits out the 60s on-chain timeout — kick it off early or show a recording to stay safely under 5 minutes).

---

## Timed Talk Track

### 0:00 – 0:45 | Hook & The Design Challenge *(Slides 1–2)*
- "Hi everyone — I built **Cat & Mouse**, a simultaneous-move 2.5D tabletop strategy game running natively on Solana Devnet."
- "Building a simultaneous hidden-move strategy game on a public chain comes down to three engineering problems:
  1. **No peeking:** Both players choose their turn at the same time — if Move 1 leaks before Move 2 commits, the mind-game breaks.
  2. **Fair randomness without bloat:** Rather than paying VRF oracle fees every few turns for power-ups, both players are already committing secret 32-byte salts every turn — hashing both salts on-chain gives provably fair power drops for free.
  3. **Trustless escrow & recovery:** Stakes need to settle automatically, resist stalling past deadlines, and never rely on a centralized server."
- "One SHA-256 commit-reveal loop in Cat & Mouse solves all three cleanly on-chain."

### 0:45 – 1:45 | Architecture & Live Gameplay *(Slides 3–4 + Play 18s MP4 Demo)*
- "Under the hood, the exact same pure-Rust `cat_mouse_engine` compiles to **WASM** for 0ms browser previews and practice mode, and into our **Anchor 1.1.2** program (`BA3S3ed2...vu9v`) on Solana Devnet — so client and contract can never drift."
- "We use match-scoped Session Keys and an optional, non-custodial Rust Axum relay that co-signs batched lock/reveal transactions — it never sees moves early, never holds keys or SOL, and if it goes offline players fall back directly to permissionless `lock_turn`, `reveal_turn`, `cancel_match`, and `claim_timeout` on L1."
- *(Play `docs/cat-mouse-gameplay-demo.mp4` — 18 seconds!)* "Here's how Kitchen Chaos actually plays out: Mouse moves 8-way and can `Stay` to bank uncapped stamina for huge dashes; Cat ramps speed 1→2→3 and spins 1 of 6 powers derived directly from both players' revealed commit salts — Cheese Crates, Flying Slippers, Rolling Pins, Melted Butter, Snap Traps, Espresso Zoom — then roles swap for Round 2, with optional zero-advantage Metaplex Core hats verified on-chain."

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
