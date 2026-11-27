/**
 * Production entry point (Stage C-1/C-2): boot the match server and listen on
 * PORT (default 2567). All construction lives in server.ts so importing this
 * module is the only thing that starts listening.
 */

import { readServerConfig } from './config.ts';
import { boundPort, createMatchServer, MATCH_ROOM_NAME } from './server.ts';

// S31: PORT, NODE_ENV and ALLOWED_ORIGINS from the environment (config.ts); a production start without
// ALLOWED_ORIGINS fails here, before anything listens.
const config = readServerConfig();
const server = createMatchServer({ config });
await server.listen(config.port);
console.log(
  `fortune-district server listening on :${boundPort(server) ?? config.port} (room type "${MATCH_ROOM_NAME}", ${config.production ? `production, origins: ${config.allowedOrigins.join(', ')}` : 'development: localhost origins allowed'})`,
);
