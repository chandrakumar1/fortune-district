import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

import { DEV_SERVER_URL, resolveServerUrl } from './src/config.ts';

// React plugin; the engine and protocol resolve through the npm workspace links (no aliases needed).
// S31: a production build must name its server — VITE_SERVER_URL, wss:// only (src/config.ts). Checked here so the
// build fails rather than shipping a bundle that points at localhost or speaks unencrypted ws://.
export default defineConfig(({ command, mode }) => {
  if (command === 'build') {
    const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...pickViteEnv(process.env) };
    resolveServerUrl({ PROD: mode === 'production', VITE_SERVER_URL: env['VITE_SERVER_URL'] }, DEV_SERVER_URL);
  }
  return { plugins: [react()] };
});

function pickViteEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[0].startsWith('VITE_') && typeof e[1] === 'string'));
}
