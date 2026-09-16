# ADR-0005: Server transport, sessions and reconnection (as shipped in Phase 3)

**Status:** Accepted (Phase 3 closure, 16 Sep 2026). Supersedes the "`@colyseus/schema` as transport encoding of `PlayerView`" sentence of ARCHITECTURE §5 and ROADMAP Phase 3.

## Context

Phase 3 built the authoritative Colyseus server (`apps/server`) on top of the frozen engine. Building it against the installed Colyseus 0.18 runtime surfaced facts that the Phase 0 boundary text did not anticipate: a room's Schema state is broadcast to every client (per-player redaction would need `StateView` filtering); `joinById` refuses locked rooms; `autoDispose` disposes a room the moment its last client leaves; Colyseus's native reconnection is bound to its own reconnection tokens and `allowReconnection`; and `@colyseus/ws-transport@0.18.2` imports `express` unconditionally even though `express` is declared an optional peer. The decisions below are what actually shipped, verified by fake-client adapter tests and by real `@colyseus/sdk` clients against an in-process server.

## Decisions

1. **D1 — per-client `VIEW` envelopes, no shared authoritative state.** The room never calls `setState` and holds no Schema. After every accepted command the host sends each connected seat its own `{ playerView, presence, deadline }` via `client.send`. `playerView` is the engine's `projectForPlayer(state, recipient)`; redaction therefore lives in the engine, not the transport. `@colyseus/schema` remains installed only as a required peer of `@colyseus/core`.
2. **`MatchSession` owns the authoritative `GameState`** and is transport-agnostic (no Colyseus import). `GameState` changes only as `state = applyCommand(state, command).state`. Lobby roster/ready/creator, presence, deadlines, timer epoch, `NO_BID` declarations, seat bindings, rejoin-token digests and the accepted command log live beside it, never inside it. The engine's `PlayerState.connected` is never written.
3. **Own rejoin tokens instead of native reconnection.** Each joining client receives, once, a 32-byte random token (`WELCOME`); the server keeps only a SHA-256 digest and verifies in constant time. Rejoin is `joinById(roomId, { rejoinToken })`. `allowReconnection` is not used; clients disable the SDK's automatic reconnection.
4. **Disconnect policy (closes Q-22).** A disconnected player's seat stays reserved until the match finishes; the match never pauses; timers run and expire under the normal rules; there is no inactivity-based disposal. Forced disconnects (rate limit) follow the same path.
5. **Lobby → playing:** `autoDispose = false` (so an empty running match survives) and `setPrivate(true)` (so `joinOrCreate`/`join` never route newcomers into a running match). The room is deliberately **not locked**, because locked rooms refuse `joinById`, which the token rejoin requires.
6. **Finish → disposal:** 60 seconds after `MATCH_ENDED` the room disconnects everyone and disposes. This grace is scheduled from the session-activity hook, so it fires even when nobody is connected.
7. **Replay only after finish.** `GET_REPLAY` returns `{ matchId, seed, players, commands }` — accepted engine commands only, including host `START_MATCH` / `TURN_TIMED_OUT` / `CLOSE_AUCTION` — and is refused during lobby/playing so the seed cannot be learned mid-match.
8. **Timers outside the engine (ADR-0004), inside the session.** An injectable `Clock` (`RealClock` in production, `FakeClock` in tests) drives 20 s decision and 10 s auction windows with a decision epoch that makes stale callbacks no-ops; the adapter wraps the clock to observe session activity. The room's own Colyseus `ClockTimer` is not used for game time.
9. **Input boundary limits at the adapter:** display names are trimmed, stripped of Unicode control characters, truncated to 24 UTF-16 code units and default to `"Player"`, before they can reach the session, `MatchConfig`, presence or the replay; Colyseus's `maxMessagesPerSecond` is set to 30 (offenders are closed and may rejoin by token). No custom rate limiter, no other name policy.
10. **Dependencies:** `@colyseus/core 0.18.14`, `@colyseus/ws-transport 0.18.2`, `@colyseus/schema 5.0.32`, dev `@colyseus/sdk 0.18.2`, and `express 5.2.1` — the last solely because ws-transport's build imports it at module load; the server never configures an Express app and no server source imports it (enforced by a guard test). The engine keeps zero dependencies; the server imports the engine only through `apps/server/src/engine.ts` and never imports the simulator or hot-seat.

## Consequences

- Phase 4 clients consume the contract in [SERVER_PROTOCOL.md](../SERVER_PROTOCOL.md): message-based envelopes, token rejoin, disabled auto-reconnect, replay after finish.
- Each accepted command fans out a full `PlayerView` per seat (the view carries the growing event log); an events-delta transport is a later optimisation, not a v1 requirement.
- An abandoned match consumes a room until it times out to completion; acceptable for v1 by decision, revisit only with data.
- When a future `@colyseus/ws-transport` release drops the eager `express` import, `express` can be removed and the guard test's dependency list reverted.
