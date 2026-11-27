/**
 * Barrel for the Phase 4 Slice 2 client presentation adapters. Pure functions
 * only — no React, Phaser, networking, timers or RNG.
 *
 * Stage 4: `netWorthParts.ts` is removed — v0.1's net-worth breakdown adapter
 * duplicated a formula the engine itself already exposes as a pure,
 * directly-callable query (`netWorthFor`/`NetWorthBreakdown`, re-exported
 * from `../engine.ts`), safely callable on the client's own unredacted
 * `board`/`ownership`/`pledged`/`developmentSpend`/`players` state with zero
 * fabrication needed (see `viewToState.ts`'s own header). Net-worth display
 * now calls that directly (`sessionDisplay.ts`) instead of through a second,
 * client-owned adapter.
 */
export * from './viewToState.ts';
export * from './eventsSince.ts';
export * from './sessionDisplay.ts';
