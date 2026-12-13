# Cat and Mouse Foundation Plan

Date: April 21, 2026
Location: `/home/rastii/cat-mouse-game/cat_mouse`

## Why This Plan Fits You

After looking through this folder, the pattern is clear:

- most of your real experience is in Rust and Anchor-style stateful programs
- you already understand game-like ideas such as state, rules, transitions, and validation
- you do **not** yet have much visible experience in:
  - HTTP servers
  - browser clients
  - APIs
  - WebSockets
  - full-stack project structure

That means the smartest plan is **not** to jump into a complex modern stack all at once.

The best foundation for this project is:

- keep the actual game rules in pure Rust
- build a small Rust web server around that
- use a very simple browser frontend at first
- learn HTTP, JSON, APIs, and WebSockets in a real project instead of in isolation

This lets you learn the web stack while still leaning on the strongest skill you already have: modeling logic carefully.

## The Right Base Version of the Game

Do **not** start with traps, walls, hidden mechanics, reconnect systems, accounts, or persistence.

The base game should be:

- `5x5` grid
- `2` players only
- one `Cat`, one `Mouse`
- random spawn positions, never the same tile
- minimum spawn distance of `3` Manhattan distance
- both players choose their moves at the same time
- both moves are revealed and resolved together
- Mouse speed is always `1`
- Cat speed starts at `1`, then increases over time
- no traps in v1
- no walls in v1
- crossing/swapping tiles on the same step counts as a Cat catch
- if Cat catches Mouse, the round ends
- then roles swap
- the player who catches in fewer turns wins the match

This is the first version that is both fun and actually buildable.

## Final MVP Rules

### Match Structure

- A match has `2` rounds
- In round 1, players are assigned Cat and Mouse randomly
- In round 2, roles swap
- Round score = number of turns it took the Cat to catch the Mouse
- Lower total catch time wins
- If both players catch in the same number of turns, the match is a draw

### Turn Limit

To prevent endless rounds:

- each round has a max of `12` turns
- if the Cat does not catch the Mouse by turn `12`, the Mouse is considered to have escaped
- an escape counts as score `13` for the Cat for that round

This makes the game always finish.

### Movement Rules

- movement is only `up`, `down`, `left`, `right`, or `stay`
- no diagonal movement
- Mouse chooses exactly `1` step each turn
- Cat chooses up to its current speed each turn
- early game Cat speed is `1`
- after turn `2`, Cat speed becomes `2`
- after turn `4`, Cat speed becomes `3`
- Cat speed stays `3` for the rest of the round

### Simultaneous Resolution Rules

Each turn:

1. both players submit their move path secretly
2. server validates both paths
3. server resolves the movement step-by-step
4. if a catch happens during any step, the round ends immediately

Important resolution details:

- if Mouse has fewer steps than Cat, Mouse stays on its final tile while Cat continues remaining steps
- if both attempt to move into the same tile on the same step, Cat wins immediately
- if both attempt to swap positions (cross paths) on the same step, Cat intercepts and catches the Mouse immediately
- moves outside the board are invalid and must be rejected by the server

## Best Technical Stack For You

Use this stack:

- Backend: Rust
- Web framework: `axum`
- Async runtime: `tokio`
- Serialization: `serde`
- Real-time connection: WebSockets through `axum`
- Frontend: plain `HTML`, `CSS`, and `JavaScript`
- Static file serving: `tower-http`
- IDs/tokens: `uuid`
- Logging: `tracing` and `tracing-subscriber`
- Tests: Rust unit tests and integration tests

## Why This Stack Is Correct

### Rust backend

You already know Rust better than web frameworks in other languages.

So the backend should stay in Rust because that is where you will learn fastest:

- request handlers
- shared state
- validation
- JSON APIs
- WebSocket events
- concurrency basics

### Plain browser frontend first

Do **not** start with React, Next.js, state libraries, or a build-heavy frontend.

That would force you to learn:

- browser basics
- frontend framework concepts
- JavaScript tooling
- component architecture
- API integration

all at once.

That is too much.

For this project, plain browser code is better because it teaches the fundamentals directly:

- how the browser loads pages
- what HTTP does
- how `fetch()` works
- how JSON moves between client and server
- how WebSockets work
- how to render changing state in the DOM

Later you can always rebuild the frontend in React if you want.

## What You Actually Need To Learn

Learn these in this order.

### 1. HTTP fundamentals

You need to understand:

- request vs response
- URL paths
- methods: `GET`, `POST`
- JSON bodies
- status codes
- headers

You do **not** need deep networking theory first.

You just need enough to understand how browser and server talk.

### 2. API design

You need to learn:

- what route handles what job
- what data each route accepts
- what JSON each route returns
- how to validate bad input
- how to return useful errors

### 3. Server state

This is the most important backend concept for your game.

You need to model:

- matchmaking queue
- rooms
- players
- current round
- current turn
- submitted moves
- current board state

This is where your existing Rust experience helps the most.

### 4. WebSockets

You need WebSockets because your game is live and simultaneous.

Use HTTP for:

- loading the site
- creating rooms
- joining rooms
- getting the initial game state

Use WebSockets for:

- player joined
- player left
- move submitted
- turn resolved
- round ended
- match ended

### 5. Browser rendering

You only need simple browser skills at first:

- rendering the grid
- showing role and turn info
- showing path choices
- sending commands
- updating UI when server events arrive

## What You Should Not Learn Yet

Ignore these for version 1:

- databases
- user accounts
- JWT auth
- OAuth
- React
- Next.js
- GraphQL
- Redis
- Docker
- deployment pipelines
- Kubernetes
- microservices
- production scaling

None of these are the next bottleneck.

## Project Shape

Build the new project as a small workspace inside the `rust` folder.

Recommended structure:

```text
cat_mouse/
  Cargo.toml
  crates/
    game_core/
      src/
        lib.rs
        model.rs
        rules.rs
        resolve.rs
        tests.rs
    server/
      src/
        main.rs
        app_state.rs
        rooms.rs
        matchmaking.rs
        http.rs
        ws.rs
        dto.rs
  web/
    index.html
    styles.css
    app.js
```

## Why Split It This Way

### `game_core`

This crate should contain **all actual game rules** and **zero web concerns**.

It should know nothing about:

- HTTP
- sockets
- browsers
- JSON route handlers

It should only know:

- board size
- positions
- directions
- players
- rounds
- scoring
- move validation
- turn resolution
- catch logic

This is the most important design decision in the whole project.

If you do this right, the game becomes testable and portable.

### `server`

This crate should contain:

- routes
- room management
- WebSocket connections
- app state
- player tokens
- matchmaking
- JSON request/response types

It should call into `game_core` to update the game state.

### `web`

This should just be static files:

- one HTML page
- one CSS file
- one JavaScript file

Keep it small and dumb.

The frontend should mostly:

- display server state
- send user intents
- render updates

## Core Domain Model

Inside `game_core`, you should define types like these:

```rust
pub struct Position {
    pub row: u8,
    pub col: u8,
}

pub enum Role {
    Cat,
    Mouse,
}

pub enum Direction {
    Up,
    Down,
    Left,
    Right,
    Stay,
}

pub struct TurnPath {
    pub steps: Vec<Direction>,
}

pub struct PlayerRoundState {
    pub role: Role,
    pub position: Position,
}

pub struct RoundState {
    pub turn_number: u8,
    pub cat_speed: u8,
    pub cat: PlayerRoundState,
    pub mouse: PlayerRoundState,
    pub submitted_cat_path: Option<TurnPath>,
    pub submitted_mouse_path: Option<TurnPath>,
    pub status: RoundStatus,
}

pub struct MatchState {
    pub round_number: u8,
    pub round_one_score: Option<u8>,
    pub round_two_score: Option<u8>,
    pub status: MatchStatus,
}
```

You do not need these exact names, but this is the right level of thinking.

## Server Model

Inside the backend, model these:

```rust
pub struct AppState {
    pub waiting_player: Option<PlayerQueueEntry>,
    pub rooms: HashMap<String, Room>,
}

pub struct Room {
    pub room_code: String,
    pub players: [Option<PlayerSeat>; 2],
    pub status: RoomStatus,
    pub match_state: MatchState,
}

pub struct PlayerSeat {
    pub player_id: Uuid,
    pub display_name: String,
    pub player_token: Uuid,
}
```

Important note:

- in v1, keeping rooms in memory is correct
- if the server restarts, games are lost
- that is fine for this stage

## Authentication For a No-Login Game

Since there is no signup/login system, use simple player tokens.

Flow:

- when a player creates or joins a room, server generates a `player_token`
- server returns that token in JSON
- browser stores it in `localStorage`
- client includes it when opening the WebSocket or sending commands

This is enough for a prototype.

Do not overengineer auth yet.

## HTTP API Design

Use HTTP for room creation, joining, and bootstrap.

Recommended routes:

### `POST /api/rooms`

Creates a private room.

Request:

```json
{
  "display_name": "rusty"
}
```

Response:

```json
{
  "room_code": "A1B2C3",
  "player_token": "uuid",
  "seat": 1
}
```

### `POST /api/rooms/{code}/join`

Joins an existing private room.

Request:

```json
{
  "display_name": "other-player"
}
```

Response:

```json
{
  "room_code": "A1B2C3",
  "player_token": "uuid",
  "seat": 2
}
```

### `POST /api/matchmaking/join`

Places a player in the random queue or immediately matches them.

### `GET /api/rooms/{code}/state`

Returns current public room state for initial page load.

## WebSocket Design

Use a single WebSocket connection per player after they are in a room.

Example endpoint:

- `GET /ws?room_code=A1B2C3&player_token=...`

### Client-to-server messages

```json
{ "type": "lock_path", "steps": ["Up"] }
```

```json
{ "type": "lock_path", "steps": ["Left", "Up"] }
```

```json
{ "type": "leave_room" }
```

### Server-to-client messages

```json
{ "type": "room_joined", "room_code": "A1B2C3" }
```

```json
{ "type": "player_joined", "display_name": "rusty" }
```

```json
{
  "type": "round_started",
  "round_number": 1,
  "role": "Cat",
  "board": { "cat": [0, 0], "mouse": [4, 4] },
  "cat_speed": 1
}
```

```json
{
  "type": "turn_resolved",
  "turn_number": 3,
  "cat_path": ["Right", "Up"],
  "mouse_path": ["Left"],
  "cat_position": [1, 2],
  "mouse_position": [2, 1],
  "caught": false,
  "cat_speed": 2
}
```

```json
{
  "type": "round_ended",
  "winner_role": "Cat",
  "score": 6
}
```

```json
{
  "type": "match_ended",
  "round_scores": [6, 8],
  "winner_seat": 1
}
```

## Frontend UI Plan

Keep the UI deliberately simple.

### Screen 1: Home

- temporary nickname input
- `Find Random Game`
- `Create Private Room`
- `Join Room Code`

### Screen 2: Lobby

- room code
- connected players
- waiting status

### Screen 3: Game

- large visible `5x5` grid
- your role label
- turn number
- Cat speed label
- directional controls
- queued path preview
- `Lock In` button
- status line: `Waiting for other player`

### Screen 4: Round Summary

- who caught whom
- in how many turns
- roles switching

### Screen 5: Match Summary

- both round results
- winner
- play again option later

## Best Input Method For Version 1

Do **not** make players click board squares yet.

For version 1, use directional buttons:

- `Up`
- `Down`
- `Left`
- `Right`
- `Stay`
- `Backspace step`
- `Lock In`

This is better because:

- it matches the movement rules exactly
- it is much easier to validate
- it is easy to show Cat speed as path length
- it avoids complicated pathfinding UI

## Concurrency Strategy

For your first server version, use something simple.

Use:

- `Arc<Mutex<AppState>>` or `Arc<RwLock<AppState>>`

This is fine because:

- there are only 2 players per room
- load is tiny
- simplicity matters more than scale

Important rule:

- never hold a lock across `.await`

Later, if needed, you can move to a more advanced per-room actor model.

## Testing Strategy

This project should be built test-first in the game engine.

### `game_core` tests

You should write unit tests for:

- valid spawn generation
- invalid path rejection
- movement staying inside bounds
- Cat speed increase on the correct turns
- same-tile collision
- same-step collision
- swap-position (crossing paths) catch rule
- round end scoring
- max-turn escape behavior
- role swap between rounds

### `server` tests

You should write integration tests for:

- create room
- join room
- reject full room
- reject invalid token
- reject invalid moves

### Manual browser test

Run the app in two tabs and verify:

- room create/join works
- both clients see the same board updates
- simultaneous resolution is consistent
- match result is identical on both clients

## The Build Order

This is the right order to build the project.

### Phase 1: Pure game engine

Build only `game_core`.

Done means:

- positions work
- rules work
- turn resolution works
- scoring works
- tests pass

No web yet.

### Phase 2: HTTP skeleton

Build the Axum server with:

- health route
- create room route
- join room route
- get state route

Done means:

- you can create and join rooms using JSON

### Phase 3: Static frontend

Add:

- `index.html`
- `styles.css`
- `app.js`

Done means:

- browser can load page from your Rust server
- create room and join room buttons work via `fetch()`

### Phase 4: WebSocket gameplay

Add:

- websocket connect
- room broadcast updates
- lock move messages
- turn resolution

Done means:

- two browser tabs can play a full round

### Phase 5: Match flow

Add:

- second round with role swap
- score comparison
- match winner

Done means:

- full match works end-to-end

### Phase 6: Polish

Add later:

- better UI
- reconnects
- turn timers
- match history
- walls/traps

## The Most Important Engineering Rule

The server must be authoritative.

That means:

- client never decides if a move is valid
- client never decides if a catch happened
- client never decides score
- client never decides turn outcome

The browser only sends intent.
The server validates and decides truth.

This matters a lot in multiplayer games.

## Viable First Milestone

Your first real milestone should be:

> Two browser tabs can join the same room, submit movement, and complete one full Cat-vs-Mouse round with correct simultaneous resolution.

Do not aim bigger than that at first.

If you reach that cleanly, the rest of the game becomes much easier.

## Recommended Next Step

Project workspace location:

```text
/home/rastii/cat-mouse-game/cat_mouse
```

Keep `game_core` pure and tested as you wire live WebSocket turn submission and browser gameplay.
