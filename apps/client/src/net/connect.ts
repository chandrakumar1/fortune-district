/**
 * Join/rejoin orchestration (Phase 4 Slice 3): the only two ways onto the
 * existing match room (docs/SERVER_PROTOCOL.md §2) — joinOrCreate for a
 * fresh seat, joinById with the stored rejoin token to rebind a reserved one
 * after a drop. `ClientSession.attach` disables the SDK's native
 * reconnection on whichever room it is given (ADR-0005 D3).
 */

import { MATCH_ROOM_NAME } from '../protocol.ts';
import type { ClientSession } from './session.ts';
import type { ClientLike, RoomLike } from './transport.ts';

export interface JoinOptions {
  readonly displayName?: string;
}

/** Fresh join: a new seat in an open lobby (or a new one), per docs/SERVER_PROTOCOL.md §2 joinOrCreate. */
export async function joinMatch(client: ClientLike, session: ClientSession, options: JoinOptions = {}): Promise<RoomLike> {
  const room = await client.joinOrCreate(MATCH_ROOM_NAME, options.displayName !== undefined ? { displayName: options.displayName } : {});
  session.attach(room);
  return room;
}

/**
 * Rebind a reserved seat using the session's stored rejoin token
 * (docs/SERVER_PROTOCOL.md §6). Returns null without contacting the server
 * if no token is stored — there is nothing to rejoin with. The existing
 * protocol only refuses a rejoin for a token that is unknown, revoked, or
 * already bound to a live connection (docs/SERVER_PROTOCOL.md §2
 * REJOIN_REFUSED), so on any failure the stored token is cleared — it is no
 * longer usable either way — and the error is rethrown for the caller.
 */
export async function rejoinMatch(client: ClientLike, session: ClientSession, roomId: string): Promise<RoomLike | null> {
  const token = session.rejoinToken;
  if (token === null) return null;
  try {
    const room = await client.joinById(roomId, { rejoinToken: token });
    session.attach(room);
    return room;
  } catch (err) {
    session.clearRejoinToken();
    throw err;
  }
}
