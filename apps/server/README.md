# apps/server — Colyseus authoritative server

**Phase 3 — shipped.** One Colyseus room per match; the engine is the only thing that changes `GameState`. Contract: [docs/SERVER_PROTOCOL.md](../../docs/SERVER_PROTOCOL.md). Decisions: [ADR-0005](../../docs/adr/0005-server-transport-and-sessions.md), [ADR-0004](../../docs/adr/0004-time-outside-engine.md), [ARCHITECTURE.md §5](../../docs/ARCHITECTURE.md).

## Layout

| File | Responsibility |
|---|---|
| `src/engine.ts` | the only import of `@fortune-district/engine` |
| `src/match-session.ts` | transport-agnostic host: authoritative `GameState` (changed only via `applyCommand`), lobby/ready/creator, presence, deadlines, timers, `NO_BID`, command log, per-seat envelopes |
| `src/session.ts` | seats `p1…p4`, rejoin tokens (random, digest-only storage, constant-time compare), production seed |
| `src/messages.ts` | wire types and structural validation (no rules) |
| `src/envelope.ts` | `{ playerView, presence, deadline }` per recipient via `projectForPlayer` |
| `src/replay.ts` | `{ matchId, seed, players, commands }` record and engine-only replay |
| `src/clock.ts` | `Clock` interface, `RealClock`, `FakeClock` — the only wall-clock code |
| `src/match-room.ts` | Colyseus `Room` adapter: join/rejoin, per-client delivery, name sanitisation, rate limit, private/no-autoDispose once playing, finish grace |
| `src/server.ts` / `src/index.ts` | side-effect-free server factory / production entry point |

## Run

```sh
npm start -w apps/server        # PORT (default 2567); logs the bound port
npm test  -w apps/server        # unit, adapter and real-transport integration tests (in-process, port 0)
npm run typecheck -w apps/server
```

## Hard rules

- `GameState` changes only as `applyCommand(state, cmd).state`; presence, deadlines, tokens and lobby state never enter it.
- Per-client `VIEW` envelopes; no `setState`, no Schema game state, no broadcast (D1).
- Server → engine only; never imports `simulator`, `hotseat` or the engine by path. No `Math.random`; wall-clock only in `clock.ts`; crypto only in `session.ts` (all enforced by `test/guards.test.ts`).
- `express` is present only because `@colyseus/ws-transport@0.18.2` imports it eagerly; no server code imports or configures it.
