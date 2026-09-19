/**
 * @fortune-district/protocol — the server ↔ client wire contract (decision R2).
 *
 * Message types and structural parsers for the contract documented in
 * docs/SERVER_PROTOCOL.md. Both apps/server and apps/client import this
 * package through their own single import point (protocol.ts) instead of
 * defining or duplicating these shapes themselves. Zero third-party
 * dependencies; the engine is used for type imports only.
 */

import type { PlayerId } from '@fortune-district/engine';

/** Bumped only when the wire contract in docs/SERVER_PROTOCOL.md changes incompatibly. */
export const PROTOCOL_VERSION = 1 as const;

/** Colyseus room type registered by the server (docs/SERVER_PROTOCOL.md §1). */
export const MATCH_ROOM_NAME = 'match' as const;

/** Session-scoped seat ids are engine PlayerIds (`p1`…`p4`). */
export type SeatId = PlayerId;

export * from './messages.ts';
