/**
 * Server factory (Stage C-2): builds the Node HTTP server, the WebSocket
 * transport and registers the `match` room. Side-effect free — nothing
 * listens until the caller says so — so tests can boot a real server in
 * process on port 0 and production (`index.ts`) can listen on PORT.
 *
 * No Express app is configured: Colyseus mounts its matchmaking/health routes
 * on the plain Node http server. express is installed only because
 * @colyseus/ws-transport imports it eagerly (see guards.test.ts).
 */

import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Server } from '@colyseus/core';
import type { Room } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';

import { MatchRoom } from './match-room.ts';

export const MATCH_ROOM_NAME = 'match';

export interface MatchServerOptions {
  /** Room class registered as `match`; tests pass a subclass that injects a FakeClock. */
  readonly roomClass?: typeof MatchRoom;
  /** Colyseus installs SIGINT/SIGTERM handlers by default; tests turn this off. */
  readonly gracefullyShutdown?: boolean;
}

export function createMatchServer(options: MatchServerOptions = {}): Server {
  const httpServer = createHttpServer();
  const server = new Server({
    transport: new WebSocketTransport({ server: httpServer }),
    ...(options.gracefullyShutdown === false ? { gracefullyShutdown: false } : {}),
  });
  server.define(MATCH_ROOM_NAME, (options.roomClass ?? MatchRoom) as unknown as new () => Room);
  return server;
}

/** The port the transport's HTTP server is actually bound to (meaningful after `listen`), or null. */
export function boundPort(server: Server): number | null {
  const addr = server.transport.server?.address();
  return addr && typeof addr === 'object' ? (addr as AddressInfo).port : null;
}
