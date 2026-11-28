/**
 * S31 — deployment configuration, read once from the environment at start-up (never from a file in the repo).
 *
 *   PORT             the port to listen on (default 2567). Hosts set it themselves (Fly.io, Railway).
 *   NODE_ENV         'production' switches on the production rules below.
 *   ALLOWED_ORIGINS  comma-separated exact origins allowed to use the server, e.g.
 *                    "https://play.example.com,https://example.pages.dev". REQUIRED in production (the server refuses
 *                    to start without it, so a deployment can never accept every origin by accident); https only.
 *
 *   METRICS_TOKEN    optional, S32: the bearer token for GET /internal/metrics (at least 24 characters). Unset → the
 *                    endpoint does not exist (404).
 *
 *   TRUSTED_IP_HEADER  optional, S37: the exact request header the deployment's own proxy sets to the client address
 *                    (e.g. cf-connecting-ip). Unset → the rightmost X-Forwarded-For entry. X-Real-IP is refused: it is
 *                    never trusted. See limits.ts resolveClientIp.
 *   DEBUG_CLIENT_IP  optional, S37: "1" or "true" logs, for every matchmaking request, the resolved client address and
 *                    the forwarding headers — to verify the proxy chain on a deployed service. Leave off otherwise.
 *
 * Development (NODE_ENV not 'production'): any http(s)://localhost / 127.0.0.1 / [::1] origin on any port is allowed,
 * plus anything in ALLOWED_ORIGINS, plus requests with no Origin header at all (node tests, curl). Production: only
 * the listed origins; a request with no Origin is refused (every browser sends one).
 */

export interface ServerConfig {
  readonly port: number;
  readonly production: boolean;
  /** Normalised (lower-case scheme and host, no trailing slash). */
  readonly allowedOrigins: readonly string[];
  /** S32: the metrics endpoint's bearer token; absent → no metrics endpoint. */
  readonly metricsToken?: string;
  /** S37: the header the limiter takes the client address from (lower-case); absent → rightmost X-Forwarded-For. */
  readonly trustedIpHeader?: string;
  /** S37: log each matchmaking request's resolved client address and forwarding headers. */
  readonly debugClientIp?: true;
}

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;

export const MIN_METRICS_TOKEN_LENGTH = 24;

export function normalizeOrigin(origin: string): string | null {
  try {
    const u = new URL(origin.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) return null; // an origin, not a URL
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return null;
  }
}

export function readServerConfig(env: Readonly<Record<string, string | undefined>> = process.env): ServerConfig {
  const production = env['NODE_ENV'] === 'production';
  const rawPort = env['PORT'] ?? '2567';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT must be an integer 0–65535 (got "${rawPort}").`);
  const listed = (env['ALLOWED_ORIGINS'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowedOrigins: string[] = [];
  for (const o of listed) {
    const n = normalizeOrigin(o);
    if (n === null) throw new Error(`ALLOWED_ORIGINS: "${o}" is not an origin (scheme://host[:port], nothing after it).`);
    if (production && !n.startsWith('https://')) throw new Error(`ALLOWED_ORIGINS: "${o}" must be https:// in production.`);
    allowedOrigins.push(n);
  }
  if (production && allowedOrigins.length === 0) throw new Error('ALLOWED_ORIGINS is required in production (comma-separated https origins of the client).');
  const metricsToken = env['METRICS_TOKEN']?.trim() ?? '';
  if (metricsToken !== '' && metricsToken.length < MIN_METRICS_TOKEN_LENGTH) throw new Error(`METRICS_TOKEN must be at least ${MIN_METRICS_TOKEN_LENGTH} characters (use a long random string).`);
  const trustedIpHeader = env['TRUSTED_IP_HEADER']?.trim().toLowerCase() ?? '';
  if (trustedIpHeader !== '' && !HEADER_NAME.test(trustedIpHeader)) throw new Error(`TRUSTED_IP_HEADER: "${trustedIpHeader}" is not a header name.`);
  if (trustedIpHeader === 'x-real-ip') throw new Error('TRUSTED_IP_HEADER: X-Real-IP is never trusted — a client can send it. Name the header your proxy sets.');
  const debug = (env['DEBUG_CLIENT_IP'] ?? '').trim().toLowerCase();
  const debugClientIp = debug === '1' || debug === 'true';
  return {
    port,
    production,
    allowedOrigins,
    ...(metricsToken !== '' ? { metricsToken } : {}),
    ...(trustedIpHeader !== '' ? { trustedIpHeader } : {}),
    ...(debugClientIp ? { debugClientIp: true as const } : {}),
  };
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether a request carrying this Origin header (or none) may use the server. */
export function isOriginAllowed(origin: string | null | undefined, config: ServerConfig): boolean {
  if (origin === null || origin === undefined || origin === '') return !config.production;
  const n = normalizeOrigin(origin);
  if (n === null) return false;
  if (config.allowedOrigins.includes(n)) return true;
  if (config.production) return false;
  return LOCAL_HOSTS.has(new URL(n).hostname);
}
