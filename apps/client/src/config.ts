/**
 * S31 — where the game server is. Build-time configuration (Vite env), never hardcoded:
 *
 *   VITE_SERVER_URL  the server's WebSocket URL, e.g. wss://fortune-district-server.fly.dev
 *
 * Development (`vite`, `vite build --mode development`): defaults to ws://localhost:2567. A production build
 * (`vite build`) REQUIRES it and it must be wss:// — vite.config.ts runs this same check and fails the build, so a
 * production bundle can never point at localhost or speak unencrypted ws://.
 */

export const DEV_SERVER_URL = 'ws://localhost:2567';

export interface ServerUrlEnv {
  readonly PROD?: boolean | undefined;
  readonly VITE_SERVER_URL?: string | undefined;
}

/** `devDefault`: the URL to use when none is set outside production (the app passes DEV_SERVER_URL in development). */
export function resolveServerUrl(env: ServerUrlEnv, devDefault: string): string {
  const raw = env.VITE_SERVER_URL?.trim() ?? '';
  if (raw === '') {
    if (env.PROD) throw new Error('VITE_SERVER_URL is required for a production build (e.g. wss://your-server.fly.dev).');
    return devDefault;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`VITE_SERVER_URL is not a URL: "${raw}".`);
  }
  if (url.protocol !== 'wss:' && url.protocol !== 'ws:') throw new Error(`VITE_SERVER_URL must be a ws:// or wss:// URL (got "${raw}").`);
  if (env.PROD && url.protocol !== 'wss:') throw new Error(`VITE_SERVER_URL must use wss:// in a production build (got "${raw}").`);
  if (url.search || url.hash) throw new Error(`VITE_SERVER_URL must not carry a query or fragment (got "${raw}").`);
  return raw.replace(/\/+$/, '');
}

/**
 * The URL this build talks to. `import.meta.env.DEV` is replaced by a constant at build time, so a production bundle
 * does not even contain the localhost default. (`import.meta.env` is absent under node:test, where nothing connects.)
 */
export const SERVER_URL: string = import.meta.env
  ? resolveServerUrl({ PROD: import.meta.env.PROD, VITE_SERVER_URL: import.meta.env.VITE_SERVER_URL }, import.meta.env.DEV ? 'ws://localhost:2567' : '')
  : DEV_SERVER_URL;
