/**
 * @fortune-district/protocol — the server ↔ client wire contract (decision R2).
 *
 * Skeleton only: the message types and structural parsers currently living in
 * apps/server/src/messages.ts move here in a later step, after which the server
 * re-exports from this package and the client imports it. The contract itself
 * is documented in docs/SERVER_PROTOCOL.md. Zero third-party dependencies; the
 * engine is used for type imports only.
 */

import type { PlayerId } from '@fortune-district/engine';

/** Bumped only when the wire contract in docs/SERVER_PROTOCOL.md changes incompatibly. */
export const PROTOCOL_VERSION = 1 as const;

/** Colyseus room type registered by the server (docs/SERVER_PROTOCOL.md §1). */
export const MATCH_ROOM_NAME = 'match' as const;

/** Session-scoped seat ids are engine PlayerIds (`p1`…`p4`). */
export type SeatId = PlayerId;
