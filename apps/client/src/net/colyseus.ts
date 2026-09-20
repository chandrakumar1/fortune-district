/**
 * The only file in apps/client that imports @colyseus/sdk directly (Phase 4
 * Slice 3, already-approved dependency). Binds the real SDK's Client to the
 * minimal ClientLike/RoomLike surface the session layer needs
 * (./transport.ts) — structural typing does the rest, checked by
 * `npm run typecheck`. Exercised by typecheck and the client build; unit
 * tests use a plain RoomLike/ClientLike double instead (no live server).
 */

import { Client } from '@colyseus/sdk';
import type { ClientLike } from './transport.ts';

export function createColyseusClient(endpoint: string): ClientLike {
  return new Client(endpoint);
}
