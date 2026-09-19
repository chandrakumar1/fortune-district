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

Join refusals arrive as the join promise's rejection (`ServerError` with `code`):

| Code | Constant | Meaning |
|---|---|---|
| `5001` | `REJOIN_REFUSED` | token unknown, revoked, or its seat is still bound to a live connection |
| `5002` | `ROOM_FULL` | four seats taken |
| `5003` | `MATCH_STARTED` | the match has started; only a rejoin token can enter |
| `526` | Colyseus `APPLICATION_ERROR` | any other `onJoin` failure |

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

## 4. Room lifecycle

`lobby → playing → finished → disposed`

- **lobby:** players join/leave freely; `READY {ready}` toggles readiness; `START` is accepted only from the creator when 2–4 players are seated and every seated player is ready. The engine's `START_MATCH` is the first command of the match (seats are shuffled by the engine's seeded RNG; the seed is chosen by the server — a caller-supplied `seed` in the creator's join options is honoured only outside production).
- **playing:** on the transition the room sets `autoDispose = false` and `private = true`. Private: `joinOrCreate`/`join` never route newcomers into a running match — they get a fresh lobby. **The room is not locked**, because Colyseus refuses `joinById` on locked rooms and the token rejoin (§6) depends on `joinById`. A fresh `joinById(roomId, { displayName })` after start is refused with `5003`.
- **finished:** after round 12 (`MATCH_ENDED`) every connected client receives a final `VIEW` with `presence.phase = 'finished'`; `GET_REPLAY` becomes available; **60 seconds** later the room disconnects all clients and disposes. This is the only disposal path during and after a match: with `autoDispose` off, a running match survives even if every player is disconnected, and there is no inactivity-based disposal — an abandoned match runs to completion on timeouts.

## 5. The envelope (`VIEW`)

```
envelope = { playerView, presence, deadline }
```
- `playerView` — `projectForClient(state, recipient)` (type `ClientPlayerView`): the engine's `projectForPlayer(state, recipient)` (`PlayerView`) with `state.config.seed` removed (see §9/§10). It never contains `rng` or `config.seed`, and `auction.bids` is replaced by `auction.myBid` (the recipient's own bid or `null`). Other players' sealed bids are visible only after resolution, inside the public `AUCTION_RESOLVED.revealedBids` event. `null` in the lobby. Each recipient gets its own projection; the authoritative `GameState` never leaves the server.
- `presence` — public, identical for everyone: `{ phase: 'lobby'|'playing'|'finished', creator: playerId|null, players: { [playerId]: { displayName, connected, ready } } }`. Presence is server metadata and is **not** part of `GameState` (the engine's `PlayerState.connected` is never written).
- `deadline` — public: `{ kind: 'turn'|'auction', actor: playerId|null, endsAt, totalMs, serverNow } | null`. `endsAt`/`serverNow` are server clock milliseconds; compute remaining time as `endsAt − serverNow − (local elapsed since receipt)`. `actor` is the player the turn timer waits for; `null` during a sealed-auction window, which belongs to every eligible bidder.

## 6. Disconnection and rejoin

- Any disconnect (consented, dropped, or forced by the rate limit) during **playing** leaves the seat **reserved until the match finishes**; presence shows `connected: false`; **timers keep running** — the absent player's decisions expire under the normal rules (`TURN_TIMED_OUT`, no bid). The match never pauses.
- Rejoin: `joinById(roomId, { rejoinToken })` with the token from `WELCOME`. On success the client receives its current `VIEW` (own projection, presence, and the live `deadline` unchanged) and no new `WELCOME`. A token opens only its own seat, only while that seat has no live connection, and only until the match finishes (tokens are revoked at `finished`).
- **Disable the SDK's automatic reconnection** (`room.reconnection.enabled = false` right after joining). Colyseus's native reconnection is not used by this server; automatic attempts fail with `seat reservation expired` and are wasted.
- Tokens are 32 random bytes (base64url); the server stores only a SHA-256 digest and compares in constant time. Tokens are never logged and never appear in envelopes, rejections or replay records.

## 7. Client → server messages

| Type | Payload | Phase | Effect |
|---|---|---|---|
| `READY` | `{ ready: boolean }` | lobby | sets readiness; presence broadcast |
| `START` | — | lobby | creator only; all seated ready; 2–4 players → `START_MATCH` |
| `COMMAND` | `{ command }` | playing | the engine command below, stamped with the sender as `by` |
| `NO_BID` | — | playing (auction, eligible bidder) | session metadata only: lets the auction close early when every eligible bidder has bid or declined; never an engine command, never in the replay |
| `GET_REPLAY` | — | finished | `REPLAY` to the requester; refused with `WRONG_ROOM_PHASE` in lobby/playing |

`COMMAND.command` shapes (client-issuable; `by` is ignored if supplied — the server stamps the sender):

`{type:'ADVANCE'}` · `{type:'BUY_PROPERTY', tileIndex}` · `{type:'DECLINE_PROPERTY', tileIndex}` · `{type:'UPGRADE_PROPERTY', tileIndex}` · `{type:'USE_LEVERAGE_TOKEN', payload:{kind:'force_auction', tileIndex}|{kind:'credit_line'}}` · `{type:'REROLL_PULSE'}` · `{type:'END_TURN'}` · `{type:'SUBMIT_SEALED_BID', amount}`

`START_MATCH`, `TURN_TIMED_OUT`, `CLOSE_AUCTION` are host-only: a client sending them gets `REJECTED` with `HOST_ONLY`. Structurally invalid commands or unknown/numeric message types get `MALFORMED`. Legality is decided solely by the engine (`applyCommand`); a refused command changes nothing — not the state, the command log, the deadline, nor the timers — and only the sender is told.

Clients may compute what is currently legal from their own `playerView` with the engine's `legalCommands` (the projection is sufficient for a player's own commands); the server's verdict is final.

## 8. Timers

Official values from the engine constants: **20 000 ms per decision** (each turn step — roll/move, buy-or-decline, actions — is a decision; the timer re-arms on each accepted command, and again when an auction returns to the opener) and **10 000 ms per sealed-auction window** (one shared window per auction, armed when it opens; bids do not extend it). Expiry enters the engine as host commands (`TURN_TIMED_OUT` applies the step default; `CLOSE_AUCTION` treats absent bids as no bid), so timeouts are part of the replay. An auction also closes as soon as every eligible bidder has bid or sent `NO_BID`.

## 9. Replay

`REPLAY.record = { matchId, seed, players, commands }` — the seed, the seated players (`{ id, displayName }`), and every **accepted** engine command in order, including host-generated ones. Nothing else: no presence, deadlines, tokens, `READY`/`START`/`NO_BID`. Replaying the record through the engine (`createInitialState` + `applyCommand`) reproduces the final state hash and event log; the simulator's `replay` command consumes the same shape. The record — and therefore the seed — is available only after the match has finished.

## 10. What never crosses the client boundary

Authoritative `GameState`; the RNG state; `config.seed` in any `playerView` (K-B2) — the seed is exposed only inside a post-finish `REPLAY.record`, never in a `VIEW`; another player's sealed bid before resolution; rejoin tokens other than the recipient's own, once.
