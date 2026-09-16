# Roadmap — Fortune District

Phases are sequential. Each phase ends with a stop-and-review; no phase begins automatically.

| Phase | Deliverable | Depends on | Status |
|---|---|---|---|
| **0** | Design docs, open-questions register, architecture + ADRs, workspace skeleton, engine type contracts and constants (no logic) | — | **Done** — this commit |
| **1** | Rules engine: `createInitialState`, `applyCommand`, `projectForPlayer`, `whoseDecision`, `legalCommands`, `computeNetWorth`, `hashState`; PRNG; acceptance tests from RULES_ENGINE_SPEC §7 | All **P1** items in OPEN_QUESTIONS resolved | **Done** — 66 acceptance tests; engine frozen (2d6-sum movement, rulings R1–R13, A1–A7) |
| **2** | Headless simulator: bots, batch runner, metrics, determinism self-check, replay | Phase 1; **P2** items resolved | **Done** — 14 tests; `run` / `replay` / `check-determinism` / `seats`; baseline in [BALANCE_BASELINE_2d6sum.md](BALANCE_BASELINE_2d6sum.md) (Q-16 still open) |
| **3** | Colyseus server: room per match, per-client `PlayerView` envelopes (message transport, not Schema — [ADR-0005](adr/0005-server-transport-and-sessions.md)), timers, token-based rejoin | Phase 1 (Phase 2 strongly recommended first for balance) | **Done** — `apps/server`; contract in [SERVER_PROTOCOL.md](SERVER_PROTOCOL.md); real-transport integration tests |
| **4** | React + Phaser client: lobby, board, HUD, timers, auction UI, City Pulse telegraph | Phase 3 | Not started — next |
| **5** | v1 hardening: balance passes from simulator data, playtest fixes, deploy | Phases 2–4 | Not started |

## Playtest instrument (not a roadmap phase)

`apps/hotseat` is a throwaway one-computer hot-seat prototype over the engine, built for human playtests of the frozen rules and styled per [design/FORTUNE_DISTRICT_VISUAL_UX_SPEC_V1.md](design/FORTUNE_DISTRICT_VISUAL_UX_SPEC_V1.md) (UI phases 0–4 done; phases 5–6, City Pulse/auction visuals and motion, deferred). It shares no code with the server or client and is not a product deliverable.

## Out of scope for v1 (do not build)

| Version | Feature | Architectural hook already reserved |
|---|---|---|
| v1.1 | Exchange window | new `phase` variant + commands/events (ARCHITECTURE §7) |
| v2 | Deal-making expansion | new commands/events; hidden offers via `projectForPlayer` |
| — | Anything on the v1 exclusions list (Q-18 — to be transcribed) | — |

## Phase 1 entry criteria

Phase 1 may start when every **P1** row in [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md) is closed and its resolution is written into [GAME_DESIGN_v0.1.md](GAME_DESIGN_v0.1.md). Until then, Phase 1 work would be guessing at rules, which the originality requirement (§10) specifically forbids.
