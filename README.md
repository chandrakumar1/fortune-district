# Fortune District

An original, fast economic multiplayer board game: 2–4 players move around a 24-tile board, buy and develop districts, complete networks, trade, and manage debt and rescue mechanics under a deterministic, authoritative server. Fortune District deliberately does **not** follow a Monopoly / RichUp-style structure.

## Current status

The project has completed its major **engine-v2 migration**: the live multiplayer path (`packages/engine-v2` → `packages/protocol` → `apps/server` → `apps/client`) is the current, actively-developed implementation. The original v0.1 engine (`packages/engine`) is frozen and no longer the live path; it remains in the repository as a historical reference.

Fortune District is an actively playable multiplayer prototype, not a finished product. The project is now moving out of migration work and into gameplay validation: fixing known client issues, improving presentation, implementing the remaining locked-but-unbuilt mechanic (City Pulse), and running real human playtests.

## Game

Each turn, the active player rolls two dice and moves around the board. Landing on an unowned district offers a buy-or-decline choice; a decline (or an unaffordable buy) sends the district to a sealed-bid auction among all seated players. Landing on an owned district pays its owner rent, capped at a fraction of the payer's cash — any shortfall becomes a rescue sequence (liquidate development, pledge a district, or draw emergency credit) and, if still unresolved, persistent debt.

Owned districts can be developed (up to four levels) to increase their income, and owning every district in a network pays an immediate completion bonus plus an ongoing passive yield. Players can also propose bounded trades with each other — one district for another, or a district for a fixed cash amount (₡125 / ₡250 / ₡400) — which the recipient must explicitly accept; developed districts carry their development level across a trade.

The match runs under a fixed, deterministic turn/round structure enforced by the engine; the player with the highest net worth when the match ends wins.

## Core systems

Confirmed implemented in `packages/engine-v2` and wired live through the server/client:

- 2–4 player real-time multiplayer over Colyseus, with an authoritative, deterministic server
- 24-tile board, district purchase, decline, and sealed-bid auction flow
- District development (4 levels) and network-completion bonuses
- Passive network yield
- Payment-cap / rescue sequence (liquidate → pledge → emergency credit) and persistent debt
- Bounded player-to-player trading (district ↔ district, or district ↔ a fixed cash tier: ₡0 / ₡125 / ₡250 / ₡400), including developed, unpledged districts
- A deterministic headless simulator with bot strategies, used for replay and balance verification

**Not yet implemented** (tracked, not invented here):
- **City Pulse** — a planned, required mechanic that must be built before the first real human playtest. No implementation exists in `packages/engine-v2` yet.
- **Leverage** — deferred to v1.1. No implementation exists in `packages/engine-v2` yet.

## Architecture

```
packages/engine-v2   current deterministic rules engine — the live gameplay authority
packages/simulator   headless batch simulator and bots, built against engine-v2
packages/protocol    wire protocol (commands, views, redaction) shared by server and client
apps/server          Colyseus authoritative multiplayer server, built on engine-v2 + protocol
apps/client          React + Phaser multiplayer client, built on engine-v2 + protocol
packages/engine      the original v0.1 engine — frozen, retained for historical/reference use only
apps/hotseat         a local hot-seat harness built on the frozen v0.1 engine
```

`engine-v2` → `protocol` → `apps/server` → `apps/client` is the current live multiplayer path. Stack: TypeScript, React, Phaser, Colyseus, Node ≥ 24, npm workspaces.

## Development

```sh
npm install                              # install all workspace dependencies
npm run typecheck                        # typecheck every workspace
npm test                                 # run every workspace's test suite
```

Per-package syntax-check (no workspace-wide script covers this beyond the frozen v0.1 engine):

```sh
cd packages/engine-v2 && npm run syntax-check
cd packages/simulator && npm run syntax-check
cd packages/protocol  && npm run syntax-check
cd apps/server        && npm run syntax-check
```

Run the live stack locally (in development the client connects to `ws://localhost:2567` unless `VITE_SERVER_URL` says otherwise, and the server allows any `localhost` origin):

```sh
cd apps/server && npm start   # Colyseus server on PORT (default 2567)
cd apps/client && npm run dev # Vite dev server, http://localhost:5173
```

Deploying (client on Cloudflare Pages or Vercel, server on Fly.io or Railway): see [docs/DEPLOY.md](docs/DEPLOY.md).

As most recently verified: `engine-v2` 271/271, `simulator` 60/60, `server` 61/61, `client` 139/139 — 605 tests passing across the root workspace, typechecks clean, determinism verified, and the live path independently verified against a real running Colyseus server.

## Current priorities

1. Fix the right-side Roll Dice control's turn-flow synchronization (dice result, movement and animation can desynchronize).
2. Improve board/tile readability.
3. Restore original district naming in place of the current city/country/flag presentation.
4. Implement City Pulse before the first real human playtest.
5. Run actual multiplayer human playtesting.

## Documentation

| Document | Role |
|---|---|
| [docs/GAME_DESIGN_V0.2.md](docs/GAME_DESIGN_V0.2.md) | **Current authoritative design document** for the live `engine-v2` system — the v0.2 Core Rule Decisions (§25) govern the rules described above. |
| [docs/adr/](docs/adr/) | Architecture Decision Records — durable architectural choices (pure deterministic engine, command/event model, monorepo layout, server transport) that `engine-v2`/`apps/server`/`apps/client` also follow. |
| [docs/design/FORTUNE_DISTRICT_VISUAL_UX_SPEC_V1.md](docs/design/FORTUNE_DISTRICT_VISUAL_UX_SPEC_V1.md) | Visual/UX reference, relevant to the board-readability and district-naming priorities above. |
| [docs/GAME_DESIGN_v0.1.md](docs/GAME_DESIGN_v0.1.md), [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/RULES_ENGINE_SPEC.md](docs/RULES_ENGINE_SPEC.md), [docs/SIMULATOR_SPEC.md](docs/SIMULATOR_SPEC.md), [docs/ROADMAP.md](docs/ROADMAP.md), [docs/PAPER_PLAYTEST_KIT_v0.1.md](docs/PAPER_PLAYTEST_KIT_v0.1.md), [docs/BALANCE_BASELINE_2d6sum.md](docs/BALANCE_BASELINE_2d6sum.md) | Historical record of the original, frozen v0.1 engine (`packages/engine`) and its Phase 0–2 process. Not current for the live `engine-v2` system. |

`docs/SERVER_PROTOCOL.md` describes the server as it existed before the engine-v2 migration and has not been updated since; it is not an accurate description of the current server and is omitted above pending an update.
