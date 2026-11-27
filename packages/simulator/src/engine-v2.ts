/**
 * Single import point for the v0.2 engine (Phase C12).
 *
 * S9c: now imported by package name (ADR-0003: share by import, never by
 * copy) — the npm workspace link exists, and `apps/server` now imports this
 * package's v2 bots, so both must resolve ONE engine-v2 module instance.
 * (The v0.1 shim, engine.ts, is unchanged.)
 *
 * This is the ONLY file in the v0.2 simulator that names a path into
 * packages/engine-v2 — every other v0.2 simulator file imports the engine
 * through here, exactly mirroring how the v0.1 simulator only ever reaches
 * the rules engine through engine.ts.
 */
export * from '@fortune-district/engine-v2';
