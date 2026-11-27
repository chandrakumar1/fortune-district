# Deploying Fortune District

Two pieces, hosted separately:

| Piece | What it is | Host |
|---|---|---|
| **Client** (`apps/client`) | a static site (Vite build: HTML, JS, assets) | Cloudflare Pages **or** Vercel |
| **Server** (`apps/server`) | a long-running Node process holding every live match in memory, talking WebSockets | Fly.io **or** Railway |

The client is built with the server's address baked in; the server is told which client address(es) may use it. Do the server first — you need its URL to build the client — then come back and give the server the client's URL.

## What the server needs from a host

- **Always-on, one instance.** Every match lives in the server's memory, and players hold a WebSocket open for the whole match. A platform that **sleeps or scales idle instances to zero will not work** — it drops every live match and the next player waits for a cold start. Run **exactly one** instance: matches are not shared between instances (there is no Redis presence configured), so a second instance would split players who are trying to meet.
- **WebSockets** (long-lived, upgraded from HTTPS) with TLS terminated by the host, so the client connects with `wss://`.
- **Node 24** (the server runs its TypeScript directly; there is no build step) — the `Dockerfile` at the repo root provides it.
- A **restart drops live matches.** A deploy ends the matches in progress (the server shuts down gracefully on SIGTERM, but match state is not persisted). Deploy when nobody is playing.

## Environment variables

### Server (`apps/server`, see `apps/server/.env.example`)

| Variable | Required | Value |
|---|---|---|
| `NODE_ENV` | yes | `production` — turns on the production rules (below). The Dockerfile sets it. |
| `ALLOWED_ORIGINS` | **yes** | Comma-separated exact origins of the client: `scheme://host` with no path, `https://` only, e.g. `https://fortune-district.pages.dev,https://play.example.com`. **The server refuses to start in production without it.** Include every address the client is served from (the host's own `*.pages.dev` / `*.vercel.app` address *and* any custom domain). |
| `PORT` | host-dependent | The port to listen on. Railway injects it. On Fly.io it must equal `internal_port` in `fly.toml` (the Dockerfile defaults it to `8080`). |
| `METRICS_TOKEN` | optional | A long random string (24+ characters) — the password for the playtest numbers at `/internal/metrics` (below). Unset → that endpoint does not exist. **This one is a secret:** set it with `fly secrets set` / Railway's variables, never in a file in the repo. Generate one with `openssl rand -hex 24`. |

Production rules (`NODE_ENV=production`): only `ALLOWED_ORIGINS` may use the server — matchmaking requests and WebSocket handshakes from any other origin, or with no Origin, are refused (403 / 401) — and each client address may create at most 30 rooms per 10 minutes. In development everything on `localhost` is allowed.

### Client (`apps/client`, see `apps/client/.env.example`)

| Variable | Required | Value |
|---|---|---|
| `VITE_SERVER_URL` | **yes, at build time** | The server's WebSocket URL, `wss://` only, no path: e.g. `wss://fortune-district-server.fly.dev`. **A production build fails without it, or with `ws://`.** It is compiled into the bundle, so changing it means rebuilding. |
| `NODE_VERSION` | Cloudflare Pages only | `24` |

Only `METRICS_TOKEN` is secret — the server URL and the allowed origins are public by nature. No secret belongs in the repo: `.env` and `.env.*` are git-ignored (only `.env.example` files are tracked).

## Build commands

Run from the **repository root** (it is an npm workspace; the client and server import the shared packages under `packages/`).

| Piece | Install | Build | Output / start |
|---|---|---|---|
| Client | `npm ci` | `npm run build -w apps/client` | static files in `apps/client/dist` |
| Server | (in the Docker image) `npm ci --omit=dev --workspace @fortune-district/server` | none | `node --no-warnings apps/server/src/index.ts` |

Locally, a production-like server run: `cd apps/server && cp .env.example .env` (edit it), then `node --env-file=.env --no-warnings src/index.ts`.

## Server on Fly.io

1. Install `flyctl` and sign in (`fly auth login`).
2. From the repository root: `fly launch --no-deploy` — accept the detected `Dockerfile`, choose an app name (e.g. `fortune-district-server`) and a region near your players, and **decline** databases/Redis. Then edit the generated `fly.toml` to:

   ```toml
   app = "fortune-district-server"
   primary_region = "lhr"

   [build]
     dockerfile = "Dockerfile"

   [env]
     PORT = "8080"

   [http_service]
     internal_port = 8080
     force_https = true
     auto_stop_machines = "off"     # never sleep: live matches are in memory
     auto_start_machines = true
     min_machines_running = 1

     [[http_service.checks]]
       grace_period = "10s"
       interval = "15s"
       timeout = "2s"
       method = "GET"
       path = "/health"

   [[vm]]
     size = "shared-cpu-1x"
     memory = "512mb"
   ```
3. Set the allowed origin(s): `fly secrets set ALLOWED_ORIGINS=https://fortune-district.pages.dev` (a secret only so it can change without editing `fly.toml`; it is not sensitive).
4. `fly deploy`, then make sure there is exactly one machine: `fly scale count 1`.
5. The server URL is `wss://<app>.fly.dev` (HTTPS: `https://<app>.fly.dev`).

## Server on Railway

1. New project → **Deploy from GitHub repo** → this repository. Railway builds the root `Dockerfile` automatically.
2. Service → **Variables**: `ALLOWED_ORIGINS=https://…` (the client's origin). Leave `PORT` to Railway (it injects one and the server reads it); `NODE_ENV=production` comes from the Dockerfile.
3. Service → **Settings**:
   - **Networking → Generate Domain** (gives `https://<name>.up.railway.app`).
   - **Healthcheck path**: `/health`.
   - **Replicas: 1**, and make sure **Serverless / App Sleeping is off** — a sleeping service drops live matches.
4. Deploy. The server URL is `wss://<name>.up.railway.app`.

## Client on Cloudflare Pages

1. Workers & Pages → Create → **Pages** → connect this repository.
2. Build settings:
   - Framework preset: **None** (or Vite)
   - Root directory: *(leave empty — the repository root)*
   - Build command: `npm ci && npm run build -w apps/client`
   - Build output directory: `apps/client/dist`
3. Environment variables (Production, and Preview if you use it): `VITE_SERVER_URL=wss://<your server>` and `NODE_VERSION=24`.
4. Save and deploy. The client is at `https://<project>.pages.dev` — add that origin (and any custom domain) to the server's `ALLOWED_ORIGINS`. Preview deployments get their own `*.pages.dev` addresses; they can only play if you add those too.

## Client on Vercel

1. Add New → Project → import this repository.
2. Settings:
   - Framework preset: **Vite**
   - Root directory: `apps/client` (keep "include files outside the root directory" on — the client imports `packages/`)
   - Install command: `npm ci` (Vercel runs it at the workspace root)
   - Build command: `npm run build`
   - Output directory: `dist`
   - Node.js version: **24.x**
3. Environment variable: `VITE_SERVER_URL=wss://<your server>` (Production; Preview too if wanted).
4. Deploy. The client is at `https://<project>.vercel.app` — add it (and any custom domain) to the server's `ALLOWED_ORIGINS`.

## Custom domains

Point the domain at the client host (Pages / Vercel guide you through the DNS record), add `https://<your domain>` to the server's `ALLOWED_ORIGINS`, and restart/redeploy the server. If you give the server its own domain (e.g. `game-server.example.com` on Fly: `fly certs add …`), rebuild the client with the new `VITE_SERVER_URL`.

## Verifying a deployment

1. **Server health** — expect `200` and `{"status":"ok",…}`:
   ```sh
   curl -i https://<server>/health
   ```
2. **Origin allowlist** — the client's origin gets a seat reservation (`200`, JSON with a `roomId`); anything else gets `403`:
   ```sh
   curl -i -X POST https://<server>/matchmake/joinOrCreate/match \
     -H "Origin: https://<client origin>" -H "Content-Type: application/json" -d '{"displayName":"check"}'
   curl -i -X POST https://<server>/matchmake/joinOrCreate/match \
     -H "Origin: https://example.com" -H "Content-Type: application/json" -d '{}'
   ```
   (The first leaves an empty lobby behind; it closes itself when its seat reservation expires.)
3. **Client** — open the client URL, press **Quick match**: the board appears and the first roll happens within a couple of seconds. The browser's developer tools → Network → WS should show a `wss://<server>/…` connection.
4. **Two players** — open the client in two browsers; in one, stay in the lobby; the other's lobby shows two players (or play a match and use **Play again**).

If the client shows "Connection error": check `VITE_SERVER_URL` in the client build (rebuild after changing it), that the server's `ALLOWED_ORIGINS` contains the exact origin in the browser's address bar (scheme and host, no trailing path), and the server's logs (`fly logs` / Railway → Deployments → Logs) — it prints its origins at start-up.

## Reading the playtest numbers

The server counts, anonymously and in memory: rooms created by players and for rematches, rooms a second human joined
before the match started (invite conversion), matches started and matches that reached the end, rematches offered
("Play again" clicked) and accepted (a rematch room was made), and match durations. **No names, addresses, room ids or
message contents — counts and durations only. A restart or deploy resets every number to zero**, so note them before
redeploying.

With `METRICS_TOKEN` set on the server:

```sh
curl -s -H "Authorization: Bearer $METRICS_TOKEN" https://<server>/internal/metrics
```

Without the header, with a wrong token, or with no `METRICS_TOKEN` configured, the path answers `404` like any unknown
path. The token goes in the header, never the URL (URLs end up in logs). Example answer:

```json
{
  "storage": "In memory, since the server started. A restart or deploy resets every number to zero. …",
  "since": "2026-12-01T18:00:00.000Z",
  "uptimeSeconds": 7260,
  "rooms": { "createdByPlayers": 41, "createdForRematches": 6, "joinedBySecondHuman": 9, "secondHumanRate": 0.22 },
  "matches": { "started": 37, "reachedMatchEnded": 33, "rematchesStarted": 6 },
  "rematches": { "offered": 14, "accepted": 6 },
  "durationSeconds": { "count": 33, "mean": 402.5, "min": 298.1, "max": 611.0, "median": 390.2, "p90": 540.7, "basedOnLast": 33 }
}
```

- `rooms.joinedBySecondHuman` counts player-made rooms where another person took a seat in the lobby — by the room
  link/id or by being matched into it; the server cannot tell those apart.
- `matches.started − matches.reachedMatchEnded` is matches still running, plus any cut off by a restart.
- `durationSeconds`: `count`, `mean`, `min`, `max` cover every measured match since start; `median` and `p90` cover the
  last `basedOnLast` (at most 1,000).

## Abuse limits (built in)

| Limit | Value | Why |
|---|---|---|
| WebSocket message size (client → server) | 4 KiB | the largest real message (a trade proposal) is ~150 bytes |
| Matchmaking request body | 8 KiB | a join request is under 200 bytes; over-long names are still trimmed to 24 characters |
| Messages per connection | 30 per second | a person clicking flat out sends a handful; beyond it the connection is closed (the player can rejoin) |
| Rooms created per client address | 30 per 10 minutes (production) | one room per match is normal; 30 covers a shared network |

Details and the measurements behind them: `apps/server/src/limits.ts`.
