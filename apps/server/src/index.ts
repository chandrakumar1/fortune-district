/**
 * Minimal bootstrap (Stage C-1): one HTTP server, the WebSocket transport, and
 * the `match` room type. No auth, no monitor, no persistence, no deployment
 * concerns. Port from PORT (default 2567).
 */

import { createServer } from 'node:http';

import { Server } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';

import { MatchRoom } from './match-room.ts';

export function createMatchServer(): Server {
  const httpServer = createServer();
  const server = new Server({ transport: new WebSocketTransport({ server: httpServer }) });
  server.define('match', MatchRoom);
  return server;
}

const port = Number(process.env['PORT'] ?? 2567);
const server = createMatchServer();
await server.listen(port);
console.log(`fortune-district server listening on :${port} (room type "match")`);
