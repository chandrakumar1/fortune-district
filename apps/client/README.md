# apps/client — React + Phaser client

**Phase 4 — scaffolded (no gameplay yet).** Vite + React 19 + Phaser 4 (ADR-0003); consumes the server contract in [docs/SERVER_PROTOCOL.md](../../docs/SERVER_PROTOCOL.md) via `@fortune-district/protocol` (skeleton) and `@colyseus/sdk`.

Responsibilities (see [ARCHITECTURE.md §6](../../docs/ARCHITECTURE.md)):

- React: lobby, HUD, turn/auction timers, sealed-bid entry, City Pulse telegraph banner.
- Phaser: 24-tile hex-ring board render and animation, driven by the `GameEvent` stream.
- Imports `@fortune-district/engine` only through `src/engine.ts`, for display math and local pre-validation; the server's verdict is final.
- Never imports `apps/server` or `apps/hotseat` (ADR-0003 matrix).
- Presentation must respect the originality requirement ([GAME_DESIGN_v0.1.md §10](../../docs/GAME_DESIGN_v0.1.md)) and the visual spec ([docs/design](../../docs/design/FORTUNE_DISTRICT_VISUAL_UX_SPEC_V1.md)).

## Run (after the approved `npm install`)

```sh
npm run dev -w apps/client        # Vite dev server
npm run build -w apps/client
npm run typecheck -w apps/client
npm test -w apps/client           # node:test for pure .ts modules
```
