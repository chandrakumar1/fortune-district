/**
 * @fortune-district/protocol — the server ↔ client wire contract (decision R2).
 *
 * Message types and structural parsers for the contract documented in
 * docs/SERVER_PROTOCOL.md (that document still describes the v0.1 wire
 * contract as of this writing — see the Stage 2 migration report for the
 * known, not-yet-updated gap). Both apps/server and apps/client import this
 * package through their own single import point (protocol.ts) instead of
 * defining or duplicating these shapes themselves. Zero third-party
 * dependencies; the engine is used for type imports only.
 *
 * **Migration note (Stage 2 — Protocol Contract Migration):** this package
 * now targets `@fortune-district/engine-v2` instead of
 * `@fortune-district/engine` (v0.1). This is an intentionally incompatible
 * wire-contract change (new command vocabulary, a differently-redacted
 * player view, a revised `RuleViolationCode` set) — see `PROTOCOL_VERSION`
 * below and `messages.ts`'s own header for the full accounting.
 */

import type { PlayerId } from '@fortune-district/engine-v2';

/** Bumped to 2 for the engine-v2 wire contract (Stage 2) — incompatible with v1: new command vocabulary, revised `ClientPlayerView`/`RuleViolationCode`, `NO_BID` retired in favor of `PASS_BID`. See docs/SERVER_PROTOCOL.md's own update, still pending as of this writing. */
export const PROTOCOL_VERSION = 2 as const;

/** Colyseus room type registered by the server (docs/SERVER_PROTOCOL.md §1). */
export const MATCH_ROOM_NAME = 'match' as const;

/** Session-scoped seat ids are engine PlayerIds (`p1`…`p4`). */
export type SeatId = PlayerId;

export * from './messages.ts';
