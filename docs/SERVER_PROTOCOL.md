# Server Protocol — `@fortune-district/server` (Phase 3, as shipped)

The contract between the authoritative Colyseus server (`apps/server`) and any client. Every statement here is taken from the code: `packages/protocol/src/messages.ts` (wire types and structural validation), `match-room.ts` (Colyseus adapter), `match-session.ts` (host), `session.ts` (seats and tokens), `envelope.ts`, `replay.ts`. Decisions are recorded in [ADR-0005](adr/0005-server-transport-and-sessions.md). Gameplay rules are unchanged from [GAME_DESIGN_v0.1.md](GAME_DESIGN_v0.1.md); the server never implements a rule itself.

---

## 1. Transport

- Colyseus `0.18` over WebSocket (`@colyseus/ws-transport`). Clients use `@colyseus/sdk` (or any core-compatible client). Matchmaking is Colyseus's own HTTP API (`POST /matchmake/<method>/match`); `GET /__healthcheck` returns `OK`.
- **Room type:** `match`. One room = one match, 2–4 players (`maxClients = 4`).
- **No shared room state.** The room never calls `setState`; there is no `@colyseus/schema` game state and nothing is broadcast. Every game message is sent to exactly one client (decision D1).
- Messages are Colyseus `room.send(type, payload)` / `room.onMessage(type, payload)` frames. The Colyseus **message type** is the protocol message type; the **payload** carries the fields (msgpack-encoded by Colyseus).
- Incoming frames larger than 4 KB (ws-transport default `maxPayload`) are rejected by the transport. A client sending more than **30 messages per second** is closed by the server (`maxMessagesPerSecond = 30`) and must rejoin with its token (§6).

## 2. Joining

| Client call | Options | Result |
|---|---|---|
| `joinOrCreate('match', { displayName })` | `displayName?: string` | Seats the player in an open **lobby** room (or creates one). Never lands in a running match (§4). |
| `joinById(roomId, { displayName })` | as above | Same, for a specific lobby room (invite by room id). |
| `joinById(roomId, { rejoinToken })` | `rejoinToken: string` | Rebinds a reserved seat during a running match (§6). |
| `create('match', { displayName })` | as above | S29 (Quick match): always a **new** lobby room, so the caller is its creator. |
| `joinById(roomId, { rematchTicket })` | `rematchTicket: string` | S30: takes a seat in a **rematch room** (§4a) with the single-use ticket from `REMATCH_READY`. |

Join refusals arrive as the join promise's rejection (`ServerError` with `code`):

| Code | Constant | Meaning |
|---|---|---|
| `5001` | `REJOIN_REFUSED` | token unknown, revoked, or its seat is still bound to a live connection |
| `5002` | `ROOM_FULL` | four seats taken |
| `5003` | `MATCH_STARTED` | the match has started; only a rejoin token can enter |
| `5004` | `REMATCH_TICKET` | S30: a rematch room seats only valid, unused rematch tickets |
| `526` | Colyseus `APPLICATION_ERROR` | any other `onJoin` failure |

S31 — refusals during matchmaking itself (the HTTP request, before any WebSocket) arrive as HTTP statuses on the join promise's rejection: **`403`** the request's Origin is not in the server's allowlist (`ALLOWED_ORIGINS`; in development any `localhost` origin, or none, is allowed); **`429`** this client address has created 30 rooms in the last 10 minutes (production only; server-made rematch rooms never count); **`413`** a request body over 8 KiB (**`411`** without a Content-Length). A WebSocket handshake from a disallowed origin is refused with `401`; a WebSocket frame over 4 KiB closes the connection. Health check: `GET /health` → `200 {"status":"ok","uptimeSeconds":n}` (Colyseus's own `GET /__healthcheck` → `200 OK` remains). Deployment: `docs/DEPLOY.md`.

**Display name sanitisation** (adapter boundary, before the name can reach the session, `MatchConfig`/`GameState`, presence or the replay): trim → remove Unicode control characters (U+0000–U+001F, U+007F–U+009F) → truncate to **24 UTF-16 code units** → trim again → `"Player"` if empty. No other policy (no profanity filter, normalisation or emoji rules).

**Seat ids** are session-scoped: `p1`…`p4`, the lowest free id at join time. In the lobby a leaving player frees the seat; the first joiner is the **creator** (reassigned to the earliest-seated player if the creator leaves the lobby).

## 3. Server → client messages

Every message payload is the full object including its `type`.

| Type | Recipient | Payload |
|---|---|---|
| `WELCOME` | the joining client only, **once**, before any other message | `{ type:'WELCOME', playerId, rejoinToken }` — the only message that ever carries the token. Not sent on rejoin. |
| `VIEW` | each connected seat, one message per seat, after every accepted command, lobby change, presence change and rejoin | `{ type:'VIEW', envelope }` (§5) |
| `REJECTED` | the sender only | `{ type:'REJECTED', commandType, code, message }` — `code` is an engine `RuleViolationCode` or one of `MALFORMED`, `NOT_SEATED`, `HOST_ONLY`, `WRONG_ROOM_PHASE`, `NOT_CREATOR`, `NOT_READY` |
| `REPLAY` | the requester only, **finished matches only** | `{ type:'REPLAY', record }` (§8) |
| `REMATCH_READY` | S30: each human who accepted the rematch, **once**, when it resolves | `{ type:'REMATCH_READY', roomId, ticket }` — sent by the room adapter (like `WELCOME`). Join `roomId` by id with `{ rematchTicket: ticket }` (§4a). |

## 4. Room lifecycle

`lobby → playing → finished → disposed`

- **lobby:** players join/leave freely; `READY {ready}` toggles readiness; `START` is accepted only from the creator when 2–4 players are seated and every seated player is ready. The engine's `START_MATCH` is the first command of the match (seats are shuffled by the engine's seeded RNG; the seed is chosen by the server — a caller-supplied `seed` in the creator's join options is honoured only outside production).
- **playing:** on the transition the room sets `autoDispose = false` and `private = true`. Private: `joinOrCreate`/`join` never route newcomers into a running match — they get a fresh lobby. **The room is not locked**, because Colyseus refuses `joinById` on locked rooms and the token rejoin (§6) depends on `joinById`. A fresh `joinById(roomId, { displayName })` after start is refused with `5003`.
- **finished:** after round 12 (`MATCH_ENDED`) every connected client receives a final `VIEW` with `presence.phase = 'finished'`; `GET_REPLAY` becomes available; **60 seconds** later the room disconnects all clients and disposes. This is the only disposal path during and after a match: with `autoDispose` off, a running match survives even if every player is disconnected, and there is no inactivity-based disposal. An abandoned match runs to completion on timeouts — including an obligation owed by an absent player, which lapses into debt when that player's window expires (§8). Before this was added, a match stalled forever (and its room never closed) whenever a disconnected player owed a payment.

## 4a. Rematch (S30)

A finished room never hosts a second match; a rematch is a **new room**, made by the server for the players who want it. (Reusing the room would need a second token-bearing message — tokens are revoked at `finished` and only `WELCOME` carries one — and clients would have to tell two matches apart on one connection; a new room gives every player the ordinary join, a fresh `WELCOME` and rejoin token, and its own replay.)

- **Asking (finished room).** `REMATCH {accept:true}` from a seated human — "Play again". The first one opens a **15-second window** (`REMATCH_WINDOW_MS`); `presence.rematch = { accepted, endsAt, serverNow, starting }` tells everyone who has said yes. `REMATCH {accept:false}` withdraws; leaving the room counts as not coming. The window **resolves early** as soon as every still-connected human has accepted, otherwise when it ends, with whoever accepted — nobody who clicked waits longer than the window. If nobody who asked is still there, it closes with nothing made.
- **Disposal.** While a window is open the finished room's 60 s grace (§4) is pushed back so it never closes mid-window, to at least the window's end + 15 s (`REMATCH_HANDOVER_MS`) for the move.
- **Making the room.** On resolve, `presence.rematch.starting = true`; the server creates a new `match` room (a private, server-made key in its creation options — a client cannot forge one; an unknown key makes an ordinary lobby), with one single-use ticket per accepted human, and sends each of them `REMATCH_READY`. The new room is private (never offered by `joinOrCreate`) and is not auto-disposed while it waits.
- **The rematch room.** A ticket seats only its own player, under the display name their seat had (server-held; the client's `displayName` is ignored), ready at once; any other join is refused with `5004`. The match **starts itself** when every expected human has arrived, or **10 seconds** (`REMATCH_JOIN_MS`) after the room was made with whoever did (an empty room closes). Seats carry over: the previous match's bots come back as bots under the same names, and every human who is not coming is replaced by a bot (named `Bot n`), up to the previous match's seat count — humans stay humans, bots stay bots. A new seed is drawn at start as for any match, so the engine's seat shuffle and the dice differ.

## 5. The envelope (`VIEW`)

```
envelope = { playerView, presence, deadline }
```
- `playerView` — `projectForClient(state, recipient)` (type `ClientPlayerView`): the engine's `projectForPlayer(state, recipient)` (`PlayerView`) with `state.config.seed` removed (see §9/§10). It never contains `rng` or `config.seed`. An auction phase carries the public `bids` map (every player's latest bid — S18b ascending auctions are open, so the current high bid and its holder are visible to all) plus `myBid` (the recipient's own entry or `null`); `BID_SUBMITTED` events carry their `amount`. S27b: the view also carries `state.cityPulse = { active, next }` (City Pulse — the active event and the telegraphed next one, each `{ round, boosted, suppressed }`) and the events `CITY_PULSE_TELEGRAPHED` / `CITY_PULSE_ACTIVATED`; nothing in it is secret (a future event is never in state before it is telegraphed), so it is passed through unredacted. `null` in the lobby. Each recipient gets its own projection; the authoritative `GameState` never leaves the server.
- `presence` — public, identical for everyone: `{ phase: 'lobby'|'playing'|'finished', creator: playerId|null, players: { [playerId]: { displayName, connected, ready, bot? } }, rematch? }` (`rematch`: S30, finished rooms only, once someone has asked — §4a). `bot: true` marks a seat the server plays (S9c) — always `connected: true` and `ready: true`; clients must label it and never present it as a human. Presence is server metadata and is **not** part of `GameState` (the engine's `PlayerState.connected` is never written).
- `deadline` — public: `{ kind: 'turn'|'auction', actor: playerId|null, endsAt, totalMs, serverNow } | null`. `endsAt`/`serverNow` are server clock milliseconds; compute remaining time as `endsAt − serverNow − (local elapsed since receipt)`. `actor` is the player the turn timer waits for; `null` during an auction, which belongs to every eligible bidder (its `totalMs` is 8 000 from opening, then 5 000 after each bid — §8). An absent payer's obligation window (§8) is sent as `kind: 'turn'` with that payer as `actor`; a connected payer's obligation has no deadline (`null`).

## 6. Disconnection and rejoin

- **Bot seats (S9c).** A bot seat has no client and no rejoin token, so it can never be joined, rejoined or taken over. A bot decides from exactly the projection a human client receives (§5: no `rng`, no `config.seed`), after a short delay on the server clock (about 1.5 s for a roll, less for other decisions; after its own move, a landing pause scaled by the tiles moved — §8, *Bot pacing*), and its command goes through the same validation as any client command; the normal timers (§8) stay armed as a safety net. Bot commands are ordinary engine commands in the replay (§9). S19: each bot proposes at most one trade per round (on its own action step), and a pending bot decision is never restarted by another player's off-turn trade command — only bots that newly owe an answer are scheduled. A disconnected human's seat is **not** taken over by a bot.
- Any disconnect (consented, dropped, or forced by the rate limit) during **playing** leaves the seat **reserved until the match finishes**; presence shows `connected: false`; **timers keep running** — the absent player's decisions expire under the normal rules (§8: the step's safe default, the auction clock's `CLOSE_AUCTION`, and — for an obligation they owe — `LAPSE_OBLIGATION`). The match never pauses.
- Rejoin: `joinById(roomId, { rejoinToken })` with the token from `WELCOME`. On success the client receives its current `VIEW` (own projection, presence, and the live `deadline` unchanged) and no new `WELCOME`. A token opens only its own seat, only while that seat has no live connection, and only until the match finishes (tokens are revoked at `finished`).
- **Disable the SDK's automatic reconnection** (`room.reconnection.enabled = false` right after joining). Colyseus's native reconnection is not used by this server; automatic attempts fail with `seat reservation expired` and are wasted.
- Tokens are 32 random bytes (base64url); the server stores only a SHA-256 digest and compares in constant time. Tokens are never logged and never appear in envelopes, rejections or replay records.

## 7. Client → server messages

| Type | Payload | Phase | Effect |
|---|---|---|---|
| `READY` | `{ ready: boolean }` | lobby | sets readiness; presence broadcast |
| `START` | `{ fillWithBots?: true }` | lobby | creator only; all seated ready; 2–4 players → `START_MATCH`. With `fillWithBots: true` (S9c), every remaining seat up to 4 is first filled with a server-played bot (so a lone ready creator can start); bots are added only at this moment, never in the lobby |
| `COMMAND` | `{ command }` | playing | the engine command below, stamped with the sender as `by` |
| `NO_BID` | — | playing (auction, eligible bidder) | session metadata only: lets the auction close early when every eligible bidder has bid or declined; never an engine command, never in the replay |
| `GET_REPLAY` | — | finished | `REPLAY` to the requester; refused with `WRONG_ROOM_PHASE` in lobby/playing |
| `REMATCH` | `{ accept: boolean }` | finished | S30: "Play again" (`true`) or withdraw it (`false`) — §4a; refused with `WRONG_ROOM_PHASE` before the match has finished |

`COMMAND.command` shapes (client-issuable; `by` is ignored if supplied — the server stamps the sender):

`{type:'ADVANCE'}` · `{type:'BUY_PROPERTY', tileIndex}` · `{type:'DECLINE_PROPERTY', tileIndex}` · `{type:'UPGRADE_PROPERTY', tileIndex}` · `{type:'USE_LEVERAGE_TOKEN', payload:{kind:'force_auction', tileIndex}|{kind:'credit_line'}}` · `{type:'REROLL_PULSE'}` · `{type:'END_TURN'}` · `{type:'SUBMIT_SEALED_BID', amount}`

`START_MATCH`, `LAPSE_OBLIGATION` and (S18b) `CLOSE_AUCTION` are host-only: a client sending them gets `REJECTED` with `HOST_ONLY`. (v0.1's `TURN_TIMED_OUT` does not exist in engine-v2; a client sending it gets `MALFORMED` like any unknown command.) Structurally invalid commands or unknown/numeric message types get `MALFORMED`. Legality is decided solely by the engine (`applyCommand`); a refused command changes nothing — not the state, the command log, the deadline, nor the timers — and only the sender is told.

Clients may compute what is currently legal from their own `playerView` with the engine's `legalCommands` (the projection is sufficient for a player's own commands); the server's verdict is final.

## 8. Timers

Server-owned values (engine-v2 has no time concept): **20 000 ms per decision** (each turn step — roll/move, buy-or-decline, actions — is a decision; the timer re-arms on each accepted command, and again when an auction returns to the opener — S19: except a trade command (propose / accept / cancel) by a player other than the active one, which never restarts the active player's clock, so repeated off-turn proposals cannot stall a turn) and, for an auction, a **resetting clock** (S18b ascending auctions, GAME_DESIGN_V0.2 §25.8): **8 000 ms from opening** (`DEFAULT_AUCTION_MS`), **reset to 5 000 ms by every accepted bid** (`AUCTION_BID_RESET_MS`). Expiry submits ordinary engine commands, so timeouts are part of the replay: a turn step gets its safe default under the locked Timeout Policy (`ADVANCE` for roll, `DECLINE_DISTRICT` for buy-or-decline, `END_TURN` for actions); an auction clock running out submits the host-only `CLOSE_AUCTION` — the high bidder (if any) wins at their bid, and no `PASS_BID` is invented for anyone. The engine never closes an auction itself: the server also submits `CLOSE_AUCTION` at once when nobody but the high bidder can still act (every other eligible player has passed). Bots owe an auction decision whenever they are still in and do not hold the high bid, so they re-bid as the price climbs.

**Obligations.** A payer resolving an obligation (the rescue sequence: liquidate, pledge, emergency credit) is **never timed out while connected** — they may take as long as they need, and the deadline is `null`. Only while the payer is **disconnected** does a 20 000 ms window run (it starts when the obligation opens with the payer absent, or when the payer disconnects mid-obligation, and is cancelled if they rejoin). On expiry the server submits the host-only `LAPSE_OBLIGATION`: the unpaid remainder becomes persistent debt (`DEBT_RECORDED`, `OBLIGATION_SETTLED`) and play continues at the payer's action step. It never liquidates, pledges, draws emergency credit, buys or trades — leaving a shortfall unpaid is not a rescue decision under the locked Timeout Policy.

**Bot pacing (S11) — a shared timing contract with the client.** After a bot's own move (`ADVANCE` producing `PLAYER_MOVED`), its post-landing decision — buy, decline, develop or end turn, or an obligation it owes in that same turn — does not fire until **`BOT_LANDING_BASE_MS` (670) + `BOT_LANDING_PER_TILE_MS` (150) × `PLAYER_MOVED.steps`** after the move was applied (`apps/server/src/match-session.ts`, `botLandingPauseMs`). If the bot's ordinary think time (`BOT_DELAY_MS`) is longer, that applies instead. The pause is measured on the server clock from the move, so a trade answer in between does not restart it. Pre-roll decisions, auction bids and trade answers are unchanged. The server never reads client state; this is pacing the server owns, sized to what a client shows for an opponent's move:

| Client constant | Value | Where |
|---|---|---|
| settle wobble (the dice-settle completion signal) | 260 ms | `DICE_SETTLE_WOBBLE_MS`, `apps/client/src/game/BoardScene.ts` |
| `DICE_SETTLE_HOLD_MS` | 250 ms (S16; was 400) | `apps/client/src/game/movementGate.ts` |
| anticipation squash before the walk | 220 ms (110 out + 110 back; S17b corrected — this table said 110) | `WALK_SQUASH_MS` × 2, `apps/client/src/game/BoardScene.ts` |
| `MOVE_STEP_MS` | 120 ms per tile | `apps/client/src/game/movementGate.ts` |

An opponent's move therefore takes about 730 + 120 × tiles ms on screen (`MIN_TUMBLE_MS`, 600 ms in `diceTumble.ts`, applies only to the player who pressed Roll). The pause is 670 + 150 × tiles, so it covers every roll (2–12): exactly equal at a roll of 2 (970 vs 970 ms, so no margin there for network latency), 30 ms longer per extra tile after that. (S16 shortened `DICE_SETTLE_HOLD_MS` by 150 ms and `BOT_LANDING_BASE_MS` by the same 150 ms; S17b found the squash had been counted as 110 ms instead of 220 ms and raised `BOT_LANDING_BASE_MS` from 550 to 670.) **Any change to these client timings must be matched here and in `BOT_LANDING_*`.**

## 9. Replay

`REPLAY.record = { matchId, seed, players, commands }` — the seed, the seated players (`{ id, displayName }`), and every **accepted** engine command in order, including host-generated ones. Nothing else: no presence, deadlines, tokens, `READY`/`START`/`NO_BID`. Replaying the record through the engine (`createInitialState` + `applyCommand`) reproduces the final state hash and event log; the simulator's `replay` command consumes the same shape. The record — and therefore the seed — is available only after the match has finished.

## 10. What never crosses the client boundary

Authoritative `GameState`; the RNG state; `config.seed` in any `playerView` (K-B2) — the seed is exposed only inside a post-finish `REPLAY.record`, never in a `VIEW`; rejoin tokens other than the recipient's own, once.
