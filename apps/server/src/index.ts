/**
 * Production entry point (Stage C-1/C-2): boot the match server and listen on
 * PORT (default 2567). All construction lives in server.ts so importing this
 * module is the only thing that starts listening.
 */

import { boundPort, createMatchServer, MATCH_ROOM_NAME } from './server.ts';

const port = Number(process.env['PORT'] ?? 2567);
const server = createMatchServer();
await server.listen(port);
console.log(`fortune-district server listening on :${boundPort(server) ?? port} (room type "${MATCH_ROOM_NAME}")`);
