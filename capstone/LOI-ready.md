**Name: Rasti Hwayyiz**

# Cat and Mouse
## Section 1 - Letter of Intent

**Category: Collectibles - cosmetic outfits**

### Overview

Cat and Mouse is a two-player strategy game on Solana with optional wagers and collectible outfits. Players secretly choose moves on a 5x5 board: the mouse tries to survive while the cat gains speed. Players swap roles after the first round, and the faster catcher wins. The program enforces the rules and pays out automatically when the match ends. I will build a browser prototype with friend invites and random matchmaking in two weeks, using Solana devnet, base-chain transactions, and test SOL.

### Value proposition and product-market fit

The game serves players seeking quick competition against friends or randomly matched opponents, with optional wagers under clear rules. Its value comes from enjoyable prediction gameplay, fair move selection, simple controls, and reliable payouts. Collectible outfits provide personalization without affecting ability. My goal is to introduce people to Solana through a game they enjoy. I will validate demand through completed matches, voluntary rematches, and returning players, starting with games without wagers.

### Target markets and users

- **Initial market:** Solana wallet users who already try browser games.
- **Next market:** Casual strategy-game players and Web3 newcomers joining independently or through friends.
- **Community market:** Solana collectible communities seeking a shared activity.

**Primary user:** Someone who enjoys short competitive games and wants to find an opponent quickly, play with friends, and try rematches.

**Secondary user:** A browser or mobile gamer unfamiliar with wallets. A clear rules demo and straightforward setup let them start through random matchmaking or a friend's invitation.

### Two-week scope

The prototype includes friend invitations, basic random matchmaking, two rounds capped at 12 turns each, fixed starts, equal test-SOL or zero wagers, and cancellation and timeout recovery. The app pairs queue entrants with the same wager terms; each player approves before depositing. Match-scoped session keys sign batched locks and reveals. A small outfit collection permits one optional starter claim per wallet; default appearances remain available. A no-wallet rules demo runs off-chain.

The prototype charges no platform fee. The long-term revenue model is a small fee on completed wagered matches, disclosed and fixed before entry. Draws, cancellations, and timeout closures have no platform fee. Private Ephemeral Rollups are a later development step. A marketplace, game token, and real-money launch are outside the capstone scope.

### Competitors

- **[Supersize](https://colosseum.com/companies/supersize):** On-chain multiplayer competition on Solana. Cat and Mouse focuses on a two-player prediction game with swapped roles.
- **[Duel Duck](https://duelduck.com/):** Social prediction pools with creator-confirmed results. Cat and Mouse determines outcomes from player moves under rules enforced by the program.

<!-- pagebreak -->

## Section 1 - Founder, actors, and use cases

### Founder-market fit

My Rust, Solana, and Anchor work includes vaults, escrow, staking, and account validation. I have started the Rust game engine and turn resolution. I will recruit the first testers through the cohort and Solana communities, then invite players outside crypto to test onboarding and replay value.

### Actors

- **Direct actors:** The creator and opponent enter through invitations or random matchmaking and approve with their wallets; session keys sign moves. A coordinator pairs queue entrants and submits shared transactions as fee payer.
- **Beneficiaries:** Spectators can view public results. Visitors can try the rules demo without a wallet.
- **Administrator:** A developer-controlled wallet publishes the game settings. Admin functions cannot select winners or remove player stakes; deployment upgrades remain controlled by the developer.
- **Stakeholders:** The operator, future fee recipient, and Solana wallet and infrastructure providers. Players fund wagers; the coordinator funds network fees separately.

### Main use cases

Wallets sign entry and recovery actions. Session keys sign gameplay actions, and the coordinator co-signs shared transactions as fee payer.

| ID and action | Actor and goal | What changes on-chain | Off-chain |
| --- | --- | --- | --- |
| **UC-01 Publish settings** | **Admin.** Establish clear game terms. | Records rules, outfit collection, wager currency, fees, and deadlines. Each match retains its entry terms. | Displays rules, network, and wager terms. |
| **UC-02 Claim an outfit** | **Player.** Own a cosmetic outfit. | Issues a starter outfit and records the wallet's claim. The outfit grants no competitive advantage. | Displays the outfit and lets its owner select it. |
| **UC-03 Create a match** | **Creator wallet.** Start an invited or randomly matched game. | Records the match, terms, and limited session-key authority; holds the creator's stake when wagering. | Creates the game key; opens a queue pairing or generates an invitation. |
| **UC-04 Join a match** | **Opponent wallet.** Accept an invitation or matched opponent. | Records the opponent and session-key authority, accepts the matching stake when wagering, and starts play. | Confirms the pairing and terms; displays board and roles. |
| **UC-05 Lock a move** | **Both players' session keys; coordinator.** Commit hidden choices. | One shared transaction records both commitments. Reveals open after both locks are confirmed. | Each browser saves its secret; the coordinator collects signatures and submits the batch. |

<!-- pagebreak -->

## Section 1 - Play, settlement, and validation

| ID and action | Actor and goal | What changes on-chain | Off-chain |
| --- | --- | --- | --- |
| **UC-06 Reveal a move** | **Both players' session keys; coordinator.** Advance play. | One shared transaction verifies both reveals and resolves the turn. The final turn settles once: the winner receives the pot less the agreed fee; a draw refunds both stakes without a platform fee. | Animates the confirmed result and displays the automatic payout. |
| **UC-07 Cancel a challenge** | **Creator wallet.** Recover an unmatched stake. | Before an opponent joins, closes the challenge and refunds the stake without a platform fee. | Closes the invitation and confirms the refund. |
| **UC-08 Close an expired match** | **Either participant's wallet.** End inactivity and recover funds. | Applies deadline rules, pays a forfeit or refunds stakes, and prevents another payout. No platform fee applies. | Explains the closure and shows the payout or refund. |

### Session keys and batching

Match entry authorizes an expiring session key for that match's lock and reveal actions. It cannot change the wager or spend other wallet funds. Players use game controls without repeated main-wallet approvals.

The coordinator collects both players' signatures for one shared lock transaction. Once both locks are confirmed, it submits both reveals in a second shared transaction. Solana verifies moves, executes the game, and distributes payouts. The final reveal includes settlement, so no separate payout approval is required. Individual wallet submissions and deadline closure remain available if batching stalls.

### Rules and recovery

The creator is cat in round one; roles swap in round two, using the same starting layout. The mouse moves one step. The cat moves one step on turns 1-2, two on turns 3-4, and three from turn 5. Staying is allowed. Meeting on a cell or crossing paths is a catch. Escape after turn 12 scores 13; the lower catch score wins, and equal scores draw.

An unmatched expired challenge refunds its creator. During play, if only one player completed the required step by the deadline, that player wins by forfeit. If neither completed it, both stakes are refunded. Deadlines are disclosed before entry, and the website cannot override outcomes.

### Validation

I will test both invitations and random matchmaking with 10 players, targeting at least 8 completed no-wager matches without verbal help and at least 5 voluntary rematches. I will measure matchmaking waits, wallet prompts, abandonment, and next-day returns.

The normal batched flow uses two gameplay transactions per turn across both players: at most 48 for the whole match, plus entry. The final reveal includes payout. Fallback submissions and retries can add transactions. I will measure transaction costs and responsiveness during playtests.

<!-- pagebreak -->

## Section 2 - Red-team log

| Earlier position | Critique | Decision and reason |
| --- | --- | --- |
| **RT-01:** Collectibles were undefined. | Ownership had no clear role in the game. | **Accepted.** Use a small optional outfit collection for personalization. Keep all abilities equal. |
| **RT-02:** Target anyone who enjoys competitive games. | The audience was too broad for initial recruitment. | **Accepted.** Start with Solana wallet users, then invited newcomers. Test their onboarding needs separately. |
| **RT-03:** No competitor comparison. | On-chain games and wagers already exist. | **Accepted.** Compare Supersize and Duel Duck. Differentiate through prediction gameplay, swapped roles, and program-enforced outcomes. |
| **RT-04:** No two-week boundary. | The feature set was too broad. | **Accepted.** Deliver one devnet game mode with friend invites, basic random matchmaking, test-SOL wagers, outfits, and fund recovery. Defer the marketplace. |
| **RT-05:** Moves described as secret. | Public transactions do not automatically hide choices. | **Accepted.** Require both commitments before revealing. Use random secrets and preserve them across ordinary page refreshes. |
| **RT-06:** Separate lock and reveal submissions. | Up to 48 gameplay transactions per player would create excessive friction. | **Accepted.** Use match-scoped session keys and batched locks and reveals. Keep 12 turns per round; target 48 gameplay transactions for the whole match. |
| **RT-07:** Manual settlement with incomplete recovery rules. | Extra approvals and stalled matches weaken the experience. | **Accepted.** Pay out once inside the final reveal. Include draw refunds, cancellation, deadlines, forfeits, and individual fallback submissions. |
| **RT-08:** A small fee without clear terms. | Players need to know costs and operator powers before entry. | **Accepted.** Charge zero platform fee in the prototype. Fix any future fee before entry. Prevent normal admin actions from choosing outcomes or removing stakes. |
| **RT-09:** Technical experience and an adoption mission. | These do not establish demand or distribution. | **Accepted.** Recruit and observe players. Judge the product by match completion, rematches, and return visits. |
| **RT-10:** Introduce private rollups immediately. | A new execution dependency expands the capstone scope. | **Rejected for the capstone.** Keep gameplay and payouts on Solana's base chain. Integrate Private Ephemeral Rollups in a later phase. |
