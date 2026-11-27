/**
 * Server factory (Stage C-2): builds the Node HTTP server, the WebSocket
 * transport and registers the `match` room. Side-effect free — nothing
 * listens until the caller says so — so tests can boot a real server in
 * process on port 0 and production (`index.ts`) can listen on PORT.
 *
 * No Express app is configured: Colyseus mounts its matchmaking/health routes
 * on the plain Node http server. express is installed only because
 * @colyseus/ws-transport imports it eagerly (see guards.test.ts).
 *
 * S31 — production readiness. Every request passes one gate before Colyseus sees it:
 *   - GET/HEAD /health → 200 `{"status":"ok",…}` (for a platform health check; Colyseus's own /__healthcheck stays);
 *   - matchmaking (/matchmake/…) from an origin not in the allowlist → 403; a body over MAX_HTTP_BODY_BYTES → 413,
 *     or 411 without a Content-Length;
 * the WebSocket upgrade checks the same allowlist (`verifyClient`) and caps frames at MAX_MESSAGE_BYTES; CORS
 * answers name only an allowed origin (never `*`); and the room's static onAuth repeats the origin check and caps
 * room creation per client address (match-room.ts). See config.ts and limits.ts.
 */

import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Server, matchMaker } from '@colyseus/core';
import type { Room } from '@colyseus/core';
import { WebSocketTransport } from '@colyseus/ws-transport';

import { RealClock } from './clock.ts';
import { isOriginAllowed, readServerConfig } from './config.ts';
import type { ServerConfig } from './config.ts';
import { MAX_HTTP_BODY_BYTES, MAX_MESSAGE_BYTES, RoomCreationLimiter } from './limits.ts';
import { MatchMetrics } from './metrics.ts';
import { secretMatches } from './session.ts';
import { MatchRoom, configureRooms } from './match-room.ts';

export const MATCH_ROOM_NAME = 'match';

export interface MatchServerOptions {
  /** Room class registered as `match`; tests pass a subclass that injects a FakeClock. */
  readonly roomClass?: typeof MatchRoom;
  /** Colyseus installs SIGINT/SIGTERM handlers by default; tests turn this off. */
  readonly gracefullyShutdown?: boolean;
  /** S31: deployment configuration (default: read from the environment — config.ts). */
  readonly config?: ServerConfig;
  /** S31: the per-address room-creation limiter (tests inject one with a fake clock). */
  readonly roomLimiter?: RoomCreationLimiter;
  /** S32: the playtest counters (default: a fresh in-memory set for this server). */
  readonly metrics?: MatchMetrics;
}

const clock = new RealClock();
const startedAt = clock.now();

function respond(res: ServerResponse, status: number, body: string, contentType = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

/** S31: true when the gate answered the request itself (Colyseus must not see it). */
export function gateRequest(req: IncomingMessage, res: ServerResponse, config: ServerConfig, metrics: MatchMetrics | null = null): boolean {
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/internal/metrics') {
    // S32: not public — only with `Authorization: Bearer <METRICS_TOKEN>`. Without a configured token, a wrong one, or
    // none, it answers exactly like an unknown path (404), so its existence is not advertised. GET only; no CORS.
    const auth = req.headers.authorization ?? '';
    const presented = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (req.method !== 'GET' || !config.metricsToken || !metrics || presented === '' || !secretMatches(presented, config.metricsToken)) {
      respond(res, 404, 'Not found.');
      return true;
    }
    respond(res, 200, JSON.stringify(metrics.snapshot(), null, 2), 'application/json');
    return true;
  }
  if (path === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
    const body = JSON.stringify({ status: 'ok', uptimeSeconds: Math.round((clock.now() - startedAt) / 1000) });
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  }
  if (path?.startsWith('/matchmake/')) {
    const origin = req.headers.origin;
    if (!isOriginAllowed(origin, config)) {
      respond(res, 403, 'Origin not allowed.');
      return true;
    }
    if (req.method === 'POST') {
      const length = req.headers['content-length'];
      if (length === undefined) {
        respond(res, 411, 'Content-Length required.');
        return true;
      }
      if (!/^\d+$/.test(length) || Number(length) > MAX_HTTP_BODY_BYTES) {
        respond(res, 413, 'Request too large.');
        return true;
      }
    }
  }
  return false;
}

export function createMatchServer(options: MatchServerOptions = {}): Server {
  const config = options.config ?? readServerConfig();
  const metrics = options.metrics ?? new MatchMetrics(clock);
  configureRooms({ config, limiter: options.roomLimiter ?? new RoomCreationLimiter(), metrics });

  const httpServer = createHttpServer();
  // The gate runs before every 'request' listener, whenever Colyseus attaches its own (at listen time).
  const emit = httpServer.emit.bind(httpServer) as (event: string, ...args: unknown[]) => boolean;
  httpServer.emit = ((event: string, ...args: unknown[]): boolean => {
    if (event === 'request' && gateRequest(args[0] as IncomingMessage, args[1] as ServerResponse, config, metrics)) return true;
    return emit(event, ...args);
  }) as typeof httpServer.emit;

  // CORS: name the caller's origin only when it is allowed — never the default `*`.
  const { 'Access-Control-Allow-Origin': _any, ...cors } = matchMaker.controller.DEFAULT_CORS_HEADERS;
  void _any;
  matchMaker.controller.DEFAULT_CORS_HEADERS = { ...cors, Vary: 'Origin' } as unknown as typeof matchMaker.controller.DEFAULT_CORS_HEADERS;
  matchMaker.controller.getCorsHeaders = (headers: Headers) => {
    const origin = headers.get('origin');
    return origin && isOriginAllowed(origin, config) ? { 'Access-Control-Allow-Origin': origin } : ({} as { 'Access-Control-Allow-Origin': string });
  };

  const server = new Server({
    transport: new WebSocketTransport({
      server: httpServer,
      maxPayload: MAX_MESSAGE_BYTES,
      verifyClient: (info: { origin: string }) => isOriginAllowed(info.origin, config),
    }),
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
