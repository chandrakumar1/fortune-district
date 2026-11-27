/**
 * Stage C-2 integration tests: a REAL in-process Colyseus server (port 0, no
 * external services) driven by REAL @colyseus/sdk clients over WebSockets.
 * Game time is a FakeClock injected through a test MatchRoom subclass, so the
 * timers are deterministic while the transport is genuine. SDK auto-reconnect
 * is disabled: our rejoin flow is joinById(roomId, { rejoinToken }).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { matchMaker } from '@colyseus/core';
import { Client } from '@colyseus/sdk';
import type { Room as SdkRoom } from '@colyseus/sdk';

import { FakeClock } from '../src/clock.ts';
import { applyCommand, createInitialState, hashState, legalCommands } from '../src/engine.ts';
import { projectForClient } from '../src/envelope.ts';
import type { Command, GameState, PlayerId } from '../src/engine.ts';
import { FINISHED_GRACE_MS, JOIN_ERROR, MAX_MESSAGES_PER_SECOND, MatchRoom } from '../src/match-room.ts';
import type { Envelope } from '../src/protocol.ts';
import { replayRecord } from '../src/replay.ts';
import type { ReplayRecord } from '../src/replay.ts';
import { boundPort, createMatchServer } from '../src/server.ts';

// ---------------------------------------------------------------------------
// Test room: FakeClock per room, findable by roomId. Everything else is production code.
// ---------------------------------------------------------------------------

class TestMatchRoom extends MatchRoom {
  static readonly clocks = new Map<string, FakeClock>();
  protected override createClock(): FakeClock {
    const clock = new FakeClock(9_000_000);
    TestMatchRoom.clocks.set(this.roomId, clock);
    return clock;
  }
}

interface Inbox {
  readonly type: string;
  readonly payload: unknown;
}

interface Peer {
  readonly room: SdkRoom;
  readonly inbox: Inbox[];
  readonly leaves: number[];
  playerId: PlayerId;
  token: string;
}

let server: ReturnType<typeof createMatchServer>;
let port: number;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor<T>(fn: () => T | undefined, what: string, timeoutMs = 4000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

function attach(room: SdkRoom): Peer {
  const peer: Peer = { room, inbox: [], leaves: [], playerId: '', token: '' };
  room.reconnection.enabled = false; // our rejoin flow is by token, never native reconnection
  room.onMessage('*', (type: string | number, payload: unknown) => peer.inbox.push({ type: String(type), payload }));
  room.onLeave((code: number) => peer.leaves.push(code));
  return peer;
}

async function join(displayName: string): Promise<Peer> {
  const client = new Client(`ws://127.0.0.1:${port}`);
  const room = await client.joinOrCreate('match', { displayName });
  const peer = attach(room);
  const welcome = await waitFor(() => peer.inbox.find((m) => m.type === 'WELCOME'), 'WELCOME');
  const w = welcome.payload as { playerId: PlayerId; rejoinToken: string };
  peer.playerId = w.playerId;
  peer.token = w.rejoinToken;
  return peer;
}

async function joinById(roomId: string, options: Record<string, unknown>): Promise<Peer> {
  const client = new Client(`ws://127.0.0.1:${port}`);
  const room = await client.joinById(roomId, options);
  return attach(room);
}

const views = (p: Peer): Envelope[] => p.inbox.filter((m) => m.type === 'VIEW').map((m) => (m.payload as { envelope: Envelope }).envelope);
const lastView = (p: Peer): Envelope | undefined => views(p).at(-1);
const rejections = (p: Peer) => p.inbox.filter((m) => m.type === 'REJECTED').map((m) => m.payload as { code: string; commandType: string });

/** Wait until the peer has more VIEWs than `n`. */
async function nextView(p: Peer, n: number, what = 'VIEW'): Promise<Envelope> {
  return waitFor(() => (views(p).length > n ? views(p).at(-1) : undefined), what);
}

function activeOf(env: Envelope): PlayerId {
  const ph = env.playerView!.state.phase;
  return ph.kind === 'turn' ? ph.activePlayer : '';
}

/**
 * Legal commands for `id` from that player's own projection (a real client
 * can do exactly this with the engine). Also filters out an unaffordable
 * `SUBMIT_BID` — a genuine, documented engine-v2 quirk (`legalCommands()`'s
 * `'auction'` branch doesn't check cash; `applyCommand` correctly rejects
 * it anyway) that `packages/simulator/src/runner-v2.ts`'s own
 * `safeLegalCommands` works around the same way at its boundary. (S18b:
 * auction bids are public, so the projected phase is used as-is.)
 */
function legalFrom(env: Envelope, id: PlayerId): Command[] {
  const st = env.playerView!.state;
  const phase = st.phase;
  const patched = { ...st, rng: { seed: 0, counter: 0 }, phase } as unknown as GameState;
  const legal = legalCommands(patched, id);
  if (phase.kind !== 'auction') return [...legal];
  const cash = st.players.find((p) => p.id === id)?.cash ?? 0;
  return legal.filter((c) => c.type !== 'SUBMIT_BID' || c.amount <= cash);
}

function stripBy(c: Command): Record<string, unknown> {
  const { by: _by, ...rest } = c as Command & { by: unknown };
  void _by;
  return rest;
}

async function send(p: Peer, type: string, payload?: unknown): Promise<void> {
  p.room.send(type, payload);
}

/** Send a command and wait for either the resulting VIEW or a REJECTED. */
async function command(p: Peer, cmd: Record<string, unknown>): Promise<'accepted' | string> {
  const v = views(p).length;
  const r = rejections(p).length;
  await send(p, 'COMMAND', { command: cmd });
  return waitFor(() => (views(p).length > v ? 'accepted' : rejections(p).length > r ? rejections(p).at(-1)!.code : undefined), `response to ${String(cmd['type'])}`);
}

async function startMatch(peers: Peer[]): Promise<void> {
  for (const p of peers) await send(p, 'READY', { ready: true });
  await waitFor(() => (Object.values(lastView(peers[0]!)?.presence.players ?? {}).every((x) => x.ready) ? true : undefined), 'all ready');
  const n = views(peers[0]!).length;
  await send(peers[0]!, 'START');
  await waitFor(() => (views(peers[0]!).length > n && lastView(peers[0]!)!.presence.phase === 'playing' ? true : undefined), 'playing');
  await waitFor(() => (peers.every((p) => lastView(p)?.presence.phase === 'playing') ? true : undefined), 'all peers playing');
}

/** The peer whose turn it is, per the latest view. */
function actor(peers: Peer[]): Peer {
  const active = activeOf(lastView(peers[0]!)!);
  return peers.find((p) => p.playerId === active)!;
}

const clockOf = (roomId: string): FakeClock => TestMatchRoom.clocks.get(roomId)!;
const local = (roomId: string): TestMatchRoom => matchMaker.getLocalRoomById(roomId) as TestMatchRoom;

/** Advance the room's game clock, then wait until every connected peer has received a newer VIEW (or a given count). */
async function tick(peers: Peer[], roomId: string, ms: number): Promise<void> {
  const before = peers.map((p) => views(p).length);
  clockOf(roomId).advance(ms);
  await Promise.all(peers.map((p, i) => nextView(p, before[i]!, 'VIEW after tick')));
}

// ---------------------------------------------------------------------------

test('A. boot: real server on port 0, bound port discovered, healthcheck 200, match room registered', async () => {
  server = createMatchServer({ roomClass: TestMatchRoom, gracefullyShutdown: false });
  await server.listen(0);
  port = boundPort(server)!;
  assert.ok(port > 0);
  const res = await fetch(`http://127.0.0.1:${port}/__healthcheck`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'OK');
  const p = await join('Probe');
  assert.equal(p.playerId, 'p1');
  assert.ok(p.room.roomId.length > 0, 'a match room was created by joinOrCreate');
  await p.room.leave(true);
});

test('B–D. real join/lobby, ready/start, commands over the wire', async () => {
  const a = await join('Maya');
  const b = await join('Ravi');
  assert.equal(a.room.roomId, b.room.roomId, 'both landed in the same room');
  assert.deepEqual([a.playerId, b.playerId], ['p1', 'p2']);
  // WELCOME precedes the first VIEW on each client.
  for (const p of [a, b]) {
    assert.equal(p.inbox[0]!.type, 'WELCOME');
    assert.ok(p.inbox.some((m) => m.type === 'VIEW'));
  }
  // Tokens: only in own WELCOME, never on the other client.
  assert.ok(a.token.length >= 40 && b.token.length >= 40 && a.token !== b.token);
  assert.ok(!JSON.stringify(b.inbox).includes(a.token) && !JSON.stringify(a.inbox).includes(b.token));
  assert.ok(!JSON.stringify(a.inbox.filter((m) => m.type !== 'WELCOME')).includes(a.token), 'own token only in WELCOME');
  await nextView(b, 0);
  assert.equal(lastView(b)!.playerView, null);
  assert.deepEqual(Object.keys(lastView(b)!.presence.players), ['p1', 'p2']);

  // C. non-creator START → REJECTED to sender only.
  const ra = rejections(a).length;
  await send(b, 'START');
  await waitFor(() => rejections(b).find((r) => r.code === 'NOT_CREATOR'), 'NOT_CREATOR');
  await sleep(30);
  assert.equal(rejections(a).length, ra, 'creator received no rejection');
  await startMatch([a, b]);
  for (const p of [a, b]) {
    const env = lastView(p)!;
    assert.equal(env.playerView!.viewer, p.playerId);
    assert.ok(!('rng' in env.playerView!.state), 'no rng over the wire');
    assert.ok(!('seed' in env.playerView!.state.config), 'no config.seed over the wire (K-B2)');
    assert.deepEqual(Object.keys(env.playerView!.state.config).sort(), ['matchId', 'players']);
    assert.equal(env.deadline!.kind, 'turn');
    assert.equal(env.deadline!.totalMs, 20_000);
  }

  // D. real commands.
  const act = actor([a, b]);
  const idle = act === a ? b : a;
  assert.equal(await command(idle, { type: 'ADVANCE' }), 'NOT_YOUR_TURN');
  const idleViews = views(idle).length;
  assert.equal(await command(act, { type: 'ADVANCE' }), 'accepted');
  await nextView(idle, idleViews - 1);
  assert.equal(await command(act, { type: 'START_MATCH', by: 'host' }), 'HOST_ONLY', 'the only host-only command engine-v2 has at all');
  assert.equal(await command(act, { type: 'BUY_DISTRICT', tileIndex: 'x' }), 'MALFORMED');
  const rb = rejections(act).length;
  await send(act, 'BOGUS', { anything: 1 });
  await waitFor(() => (rejections(act).length > rb ? true : undefined), 'MALFORMED for unknown type');
  assert.equal(rejections(act).at(-1)!.code, 'MALFORMED');
  const rn = rejections(act).length;
  act.room.send(7, { x: 1 }); // numeric message type
  await waitFor(() => (rejections(act).length > rn ? true : undefined), 'MALFORMED for numeric type');
  assert.equal(rejections(act).at(-1)!.code, 'MALFORMED');
  const ru = rejections(act).length;
  act.room.send('READY'); // no payload at all → structurally malformed (READY needs a boolean)
  await waitFor(() => (rejections(act).length > ru ? true : undefined), 'MALFORMED for missing payload');
  assert.equal(rejections(act).at(-1)!.code, 'MALFORMED');
  const rp = rejections(act).length;
  act.room.send('READY', { ready: true }); // well-formed but the lobby is over
  await waitFor(() => (rejections(act).length > rp ? true : undefined), 'WRONG_ROOM_PHASE');
  assert.equal(rejections(act).at(-1)!.code, 'WRONG_ROOM_PHASE');
  // K. replay is refused while playing.
  const rr = rejections(act).length;
  await send(act, 'GET_REPLAY');
  await waitFor(() => (rejections(act).length > rr ? true : undefined), 'GET_REPLAY refused');
  assert.equal(rejections(act).at(-1)!.commandType, 'GET_REPLAY');
  assert.ok(!act.inbox.some((m) => m.type === 'REPLAY'));
  await a.room.leave(true);
  await b.room.leave(true);
});

test('E–F. S18b open ascending auctions and FakeClock timers through the real transport', async () => {
  const peers = [await join('Maya'), await join('Ravi'), await join('Lee'), await join('Ana')];
  const roomId = peers[0]!.room.roomId;
  await startMatch(peers);
  const byId = Object.fromEntries(peers.map((p) => [p.playerId, p])) as Record<PlayerId, Peer>;

  // Drive to an auction: roll, decline offers.
  let guard = 0;
  while (lastView(peers[0]!)!.playerView!.state.phase.kind !== 'auction' && guard++ < 120) {
    const env = lastView(peers[0]!)!;
    if (env.playerView!.state.phase.kind !== 'turn') break;
    const p = actor(peers);
    const legal = legalFrom(lastView(p)!, p.playerId);
    const pick = legal.find((c) => c.type === 'ADVANCE') ?? legal.find((c) => c.type === 'DECLINE_DISTRICT') ?? legal.find((c) => c.type === 'END_TURN')!;
    const before = peers.map((x) => views(x).length);
    assert.equal(await command(p, stripBy(pick)), 'accepted');
    await Promise.all(peers.map((x, i) => nextView(x, before[i]!)));
  }
  const auctionEnv = lastView(peers[0]!)!;
  assert.equal(auctionEnv.playerView!.state.phase.kind, 'auction');
  assert.equal(auctionEnv.deadline!.kind, 'auction');
  assert.equal(auctionEnv.deadline!.totalMs, 8_000, 'S18b: 8 s from opening');
  const auctionPhase = auctionEnv.playerView!.state.phase;
  const eligible = auctionPhase.kind === 'auction' ? auctionPhase.eligible : [];

  // E. Two bidders raise in turn; every client sees the same public bids, the high bid and its holder, and a clock reset to 5 s.
  const bidders = eligible.filter((id) => legalFrom(lastView(byId[id]!)!, id).some((c) => c.type === 'SUBMIT_BID')).slice(0, 2);
  assert.ok(bidders.length === 2);
  const amounts: Record<PlayerId, number> = {};
  let high = 0;
  for (const id of bidders) {
    const bid = legalFrom(lastView(byId[id]!)!, id).find((c) => c.type === 'SUBMIT_BID')! as Command & { amount: number };
    assert.ok(bid.amount > high, 'each bid offered beats the current high bid');
    amounts[id] = high = bid.amount;
    const before = peers.map((x) => views(x).length);
    assert.equal(await command(byId[id]!, stripBy(bid)), 'accepted');
    await Promise.all(peers.map((x, i) => nextView(x, before[i]!)));
    for (const p of peers) {
      const env = lastView(p)!;
      const vp = env.playerView!.state.phase;
      assert.equal(vp.kind, 'auction');
      if (vp.kind !== 'auction') continue;
      assert.deepEqual(vp.bids, amounts, `${p.playerId} sees every live bid`);
      assert.equal(vp.myBid, amounts[p.playerId] ?? null);
      assert.equal(env.deadline!.kind, 'auction');
      assert.equal(env.deadline!.totalMs, 5_000, 'every bid resets the clock to 5 s');
    }
  }

  // F. Clock expiry: the server submits the host-only CLOSE_AUCTION; the high bidder wins at their bid.
  assert.equal(lastView(peers[0]!)!.playerView!.state.phase.kind, 'auction');
  const beforeExpiry = local(roomId).session.commandCount;
  await tick(peers, roomId, 5_000);
  const closing = local(roomId).session.record()!.commands.slice(beforeExpiry);
  assert.deepEqual(closing.map((c) => [c.type, c.by]), [['CLOSE_AUCTION', 'host']]);
  const afterClose = lastView(peers[0]!)!.playerView!.state;
  assert.equal(afterClose.phase.kind, 'turn');
  const resolved = [...afterClose.eventLog].reverse().find((e) => e.type === 'AUCTION_RESOLVED')!;
  assert.ok(resolved.type === 'AUCTION_RESOLVED' && resolved.winner === bidders[1] && resolved.winningBid === high, 'the high bidder wins at their bid');
  assert.equal(lastView(peers[0]!)!.deadline!.kind, 'turn');

  // Turn timeout → the real active player's own locked-safe-default command (never a host-authored one).
  const eventsBefore = afterClose.eventLog.length;
  const expectedStepKind = (afterClose.phase as { step?: { kind: string } }).step?.kind;
  await tick(peers, roomId, 20_000);
  const afterTimeout = lastView(peers[0]!)!.playerView!.state.eventLog;
  assert.ok(afterTimeout.length > eventsBefore);
  const expectedType = expectedStepKind === 'buy_or_decline' ? 'DISTRICT_DECLINED' : expectedStepKind === 'actions' ? 'TURN_ENDED' : 'DICE_ROLLED';
  assert.ok(afterTimeout.slice(eventsBefore).some((e) => e.type === expectedType), `turn timer produced the real player event ${expectedType} over the real transport — engine-v2 has no TURN_TIMED_OUT`);

  for (const p of peers) await p.room.leave(true);
});

test('G–I. drop/rejoin, private running room, all-player disconnect survival', async () => {
  const peers = [await join('Maya'), await join('Ravi'), await join('Lee')];
  const roomId = peers[0]!.room.roomId;
  await startMatch(peers);
  const listingAfterStart = await matchMaker.query({ roomId });
  assert.equal(listingAfterStart[0]?.private, true, 'room is private once playing');
  assert.equal(listingAfterStart[0]?.locked, false, 'room is NOT locked (joinById must keep working)');

  // H. A stranger's joinOrCreate lands in a DIFFERENT (new lobby) room.
  const stranger = await join('Zed');
  assert.notEqual(stranger.room.roomId, roomId);
  assert.equal(stranger.playerId, 'p1');
  await stranger.room.leave(true);

  // Fresh join by id after START is refused with the application code.
  await assert.rejects(joinById(roomId, { displayName: 'Late' }), (e: { code?: number; message: string }) => e.code === JOIN_ERROR.MATCH_STARTED);
  // Wrong token refused.
  await assert.rejects(joinById(roomId, { rejoinToken: 'not-a-token' }), (e: { code?: number }) => e.code === JOIN_ERROR.REJOIN_REFUSED);

  // G. A non-active player drops (non-consented close).
  const active = actor(peers);
  const dropped = peers.find((p) => p !== active)!;
  const stayer = peers.find((p) => p !== active && p !== dropped)!;
  const stayerViews = views(stayer).length;
  await dropped.room.leave(false);
  await waitFor(() => (views(stayer).length > stayerViews && lastView(stayer)!.presence.players[dropped.playerId]!.connected === false ? true : undefined), 'presence disconnected');
  const droppedInbox = dropped.inbox.length;
  // Active player acts; the dropped client receives nothing.
  const legal = legalFrom(lastView(active)!, active.playerId);
  const pick = legal.find((c) => c.type === 'ADVANCE') ?? legal.find((c) => c.type === 'DECLINE_DISTRICT') ?? legal.find((c) => c.type === 'END_TURN')!;
  assert.equal(await command(active, stripBy(pick)), 'accepted');
  await sleep(50);
  assert.equal(dropped.inbox.length, droppedInbox, 'dropped client received nothing while absent');
  const deadlineBefore = lastView(active)!.deadline!;

  // Rejoin with the token restores the seat, the view and the live deadline.
  const back = await joinById(roomId, { rejoinToken: dropped.token });
  const restored = await nextView(back, 0, 'restored VIEW');
  assert.equal(restored.playerView!.viewer, dropped.playerId);
  assert.equal(restored.presence.players[dropped.playerId]!.connected, true);
  assert.deepEqual(restored.deadline, deadlineBefore, 'live deadline unchanged by the rejoin');
  assert.ok(!back.inbox.some((m) => m.type === 'WELCOME'), 'no new token on rejoin');
  // The rejoined seat can act when it is its turn (rejected now: not its turn).
  back.playerId = dropped.playerId;
  assert.equal(await command(back, { type: 'ADVANCE' }), active.playerId === back.playerId ? 'accepted' : 'NOT_YOUR_TURN');

  // I. Everyone disconnects mid-match: the room must survive, timers keep running, tokens keep working.
  const tokens = { [active.playerId]: active.token, [stayer.playerId]: stayer.token, [dropped.playerId]: dropped.token };
  await Promise.all([active.room.leave(false), stayer.room.leave(false), back.room.leave(false)]);
  await sleep(100);
  const local = matchMaker.getLocalRoomById(roomId) as TestMatchRoom | undefined;
  assert.ok(local, 'room still alive with zero connected clients');
  assert.equal(local!.session.roomPhase, 'playing');
  assert.equal((await matchMaker.query({ roomId })).length, 1, 'still listed for joinById');
  const countBefore = local!.session.commandCount;
  clockOf(roomId).advance(20_000);
  assert.equal(local!.session.commandCount, countBefore + 1, 'a timeout was applied with nobody connected');
  const returning = await joinById(roomId, { rejoinToken: tokens[active.playerId]! });
  const v = await nextView(returning, 0);
  assert.equal(v.playerView!.viewer, active.playerId);
  assert.equal(v.presence.players[active.playerId]!.connected, true);
  await returning.room.leave(true);
  // Leave the abandoned room to the finish/grace path in test J by finishing it here.
  const cl = clockOf(roomId);
  for (let i = 0; i < 400 && local!.session.roomPhase === 'playing'; i++) cl.advance(20_000);
  assert.equal(local!.session.roomPhase, 'finished');
  cl.advance(FINISHED_GRACE_MS);
  await waitFor(() => (matchMaker.getLocalRoomById(roomId) === undefined ? true : undefined), 'abandoned room disposed after the grace');
});

test('J–K. finish, replay only when finished, grace disposal disconnects clients and disposes the room', async () => {
  const peers = [await join('Maya'), await join('Ravi')];
  const roomId = peers[0]!.room.roomId;
  await startMatch(peers);
  const local = matchMaker.getLocalRoomById(roomId) as TestMatchRoom;
  // Time the whole match out.
  for (let i = 0; i < 400 && local.session.roomPhase === 'playing'; i++) {
    const before = peers.map((p) => views(p).length);
    clockOf(roomId).advance(20_000);
    await Promise.all(peers.map((p, i2) => nextView(p, before[i2]!)));
  }
  assert.equal(local.session.roomPhase, 'finished');
  for (const p of peers) assert.equal(lastView(p)!.presence.phase, 'finished');
  const finalHash = local.session.stateHash()!;

  // K. GET_REPLAY now succeeds, to the requester only.
  await send(peers[1]!, 'GET_REPLAY');
  const replay = await waitFor(() => peers[1]!.inbox.find((m) => m.type === 'REPLAY'), 'REPLAY');
  await sleep(30);
  assert.ok(!peers[0]!.inbox.some((m) => m.type === 'REPLAY'), 'replay goes to the requester only');
  const record = (replay.payload as { record: ReplayRecord }).record;
  assert.deepEqual(Object.keys(record).sort(), ['commands', 'matchId', 'players', 'seed']);
  const text = JSON.stringify(record);
  for (const word of ['token', 'presence', 'deadline', 'connected', 'ready']) assert.ok(!text.includes(word), `${word} in replay`);
  for (const p of peers) assert.ok(!text.includes(p.token));
  assert.equal(replayRecord(record).finalHash, finalHash, 'replay reproduces the authoritative final hash');
  let s: GameState = createInitialState({ matchId: record.matchId, seed: record.seed, players: record.players });
  for (const c of record.commands) {
    const r = applyCommand(s, c);
    assert.ok(r.ok);
    s = r.state;
  }
  assert.equal(hashState(s), finalHash);
  for (const p of peers) assert.deepEqual(lastView(p)!.playerView, projectForClient(s, p.playerId), 'final VIEW equals the client projection of the replayed state');

  // Grace → clients disconnected, room disposed.
  clockOf(roomId).advance(FINISHED_GRACE_MS);
  await waitFor(() => (peers.every((p) => p.leaves.length > 0) ? true : undefined), 'clients disconnected after the grace');
  await waitFor(() => (matchMaker.getLocalRoomById(roomId) === undefined ? true : undefined), 'room disposed');
  assert.equal((await matchMaker.query({ roomId })).length, 0);
});

test('L. concurrency over real sockets: conflicting commands, simultaneous bids, rejoin-token race', async () => {
  const peers = [await join('Maya'), await join('Ravi'), await join('Lee')];
  const roomId = peers[0]!.room.roomId;
  await startMatch(peers);
  const local = matchMaker.getLocalRoomById(roomId) as TestMatchRoom;

  // Conflicting ADVANCE from everyone at once: exactly one accepted.
  const count = local.session.commandCount;
  const rej = peers.map((p) => rejections(p).length);
  for (const p of peers) p.room.send('COMMAND', { command: { type: 'ADVANCE' } });
  await waitFor(() => (local.session.commandCount === count + 1 && peers.filter((p, i) => rejections(p).length > rej[i]!).length === 2 ? true : undefined), 'one accepted, two rejected');
  assert.equal(local.session.commandCount, count + 1);

  // Drive to an auction with ≥ 2 eligible bidders, then bid simultaneously.
  let guard = 0;
  while (local.session.roomPhase === 'playing' && guard++ < 150) {
    const st = lastView(peers[0]!)!.playerView!.state;
    if (st.phase.kind === 'auction') break;
    if (st.phase.kind !== 'turn') break;
    const p = actor(peers);
    const legal = legalFrom(lastView(p)!, p.playerId);
    const pick = legal.find((c) => c.type === 'ADVANCE') ?? legal.find((c) => c.type === 'DECLINE_DISTRICT') ?? legal.find((c) => c.type === 'END_TURN')!;
    const before = peers.map((x) => views(x).length);
    assert.equal(await command(p, stripBy(pick)), 'accepted');
    await Promise.all(peers.map((x, i) => nextView(x, before[i]!)));
  }
  assert.equal(lastView(peers[0]!)!.playerView!.state.phase.kind, 'auction');
  const bidders = peers.filter((p) => legalFrom(lastView(p)!, p.playerId).some((c) => c.type === 'SUBMIT_BID'));
  assert.ok(bidders.length >= 2);
  // S18b: both send the same opening bid at once — the first to arrive takes the high bid; the other is now too low and
  // is refused (it must beat the high bid). Exactly one bid applies, never two at one price.
  const c2 = local.session.commandCount;
  const rej2 = bidders.map((p) => rejections(p).length);
  for (const p of bidders.slice(0, 2)) {
    const bid = legalFrom(lastView(p)!, p.playerId).find((c) => c.type === 'SUBMIT_BID')!;
    p.room.send('COMMAND', { command: stripBy(bid) });
  }
  await waitFor(() => (local.session.commandCount === c2 + 1 && bidders.slice(0, 2).filter((p, i) => rejections(p).length > rej2[i]!).length === 1 ? true : undefined), 'one simultaneous bid applied, the other refused');
  const refused = bidders.slice(0, 2).find((p, i) => rejections(p).length > rej2[i]!)!;
  assert.equal(rejections(refused).at(-1)!.code, 'INVALID_BID');
  const log = local.session.eventLog();
  const openedSeq = [...log].reverse().find((e) => e.type === 'AUCTION_OPENED')!.seq;
  assert.equal(log.filter((e) => e.type === 'BID_SUBMITTED' && e.seq > openedSeq).length, 1);

  // Rejoin-token race: drop one player, then two clients race the same token — exactly one wins.
  const victim = peers.find((p) => p !== actor(peers))!;
  await victim.room.leave(false);
  await waitFor(() => (local.session.seats.find((s) => s.playerId === victim.playerId)!.clientId === null ? true : undefined), 'seat unbound');
  const results = await Promise.allSettled([joinById(roomId, { rejoinToken: victim.token }), joinById(roomId, { rejoinToken: victim.token })]);
  const won = results.filter((r) => r.status === 'fulfilled');
  const lost = results.filter((r) => r.status === 'rejected');
  assert.equal(won.length, 1, 'exactly one client holds the seat');
  assert.equal(lost.length, 1);
  assert.equal((lost[0] as PromiseRejectedResult).reason.code, JOIN_ERROR.REJOIN_REFUSED);
  const winner = (won[0] as PromiseFulfilledResult<Peer>).value;
  await nextView(winner, 0);
  assert.equal(lastView(winner)!.playerView!.viewer, victim.playerId);
  for (const p of peers.filter((x) => x !== victim)) await p.room.leave(true);
  await winner.room.leave(true);
});

test('M. C-3: oversized displayName is capped over the real matchmaking path; rate-limited client is closed, others unaffected, rejoin by token works', async () => {
  const raw = 'N'.repeat(5000);
  const a = await join(raw);
  const b = await join('Ravi');
  assert.equal(a.room.roomId, b.room.roomId);
  await nextView(b, 0);
  assert.equal(lastView(b)!.presence.players['p1']!.displayName, 'N'.repeat(24), 'capped name in presence over the wire');
  assert.ok(!JSON.stringify(b.inbox).includes(raw) && !JSON.stringify(a.inbox).includes(raw), 'raw name never delivered');
  await startMatch([a, b]);
  assert.deepEqual(lastView(b)!.playerView!.state.config.players.map((p) => p.displayName), ['N'.repeat(24), 'Ravi']);

  // Rate limit: a burst well above 30 messages within one second closes the offender only.
  const local = matchMaker.getLocalRoomById(a.room.roomId) as TestMatchRoom;
  assert.equal(local.maxMessagesPerSecond, MAX_MESSAGES_PER_SECOND);
  const bInbox = b.inbox.length;
  const commandsBefore = local.session.commandCount;
  for (let i = 0; i < MAX_MESSAGES_PER_SECOND * 2; i++) a.room.send('GET_REPLAY');
  await waitFor(() => (a.leaves.length > 0 ? true : undefined), 'rate-limited client closed by the server');
  await sleep(50);
  assert.equal(b.leaves.length, 0, 'the other client stays connected');
  assert.equal(local.session.commandCount, commandsBefore, 'no engine command was produced by the burst');
  await waitFor(() => (lastView(b)!.presence.players[a.playerId]!.connected === false ? true : undefined), 'presence shows the offender disconnected');
  assert.ok(b.inbox.length > bInbox, 'the other client kept receiving envelopes');
  // The offender's seat is reserved; it rejoins with its token like any dropped player.
  const back = await joinById(a.room.roomId, { rejoinToken: a.token });
  const v = await nextView(back, 0);
  assert.equal(v.playerView!.viewer, a.playerId);
  assert.equal(v.presence.players[a.playerId]!.connected, true);
  await back.room.leave(true);
  await b.room.leave(true);
});

test('Z. shutdown: the in-process server stops cleanly', async () => {
  await server.gracefullyShutdown(false);
});
