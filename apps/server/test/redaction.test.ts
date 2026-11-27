import { test } from 'node:test';
import assert from 'node:assert/strict';

import { projectForPlayer } from '../src/engine.ts';
import type { GameState, PlayerId } from '../src/engine.ts';
import { projectForClient } from '../src/envelope.ts';
import { replayRecord } from '../src/replay.ts';
import { harness, legalFor, playToEnd, sendCommand, start } from './harness.ts';

/**
 * Every VIEW envelope must be exactly the engine's projection for its
 * recipient, minus `rng`/`config.seed` (both stripped at the protocol
 * boundary, not by the engine itself — see envelope.ts's own header for why
 * engine-v2's `projectForPlayer` alone is not wire-safe). Auction state in
 * engine-v2 lives directly on `state.phase`. S18b (approved engine change):
 * auctions are ascending and open, so the live `bids` map — every player's
 * latest bid, and so the current high bid and its holder — is public, the
 * same in every recipient's view; `myBid` is the recipient's own entry.
 */
test("redaction: every envelope equals projectForClient(state, recipient); rng and the match seed never leave the session; S18b auction bids are public and identical for every recipient", () => {
  // Four recipients: one envelope per connected seat per broadcast.
  const h = harness(['Maya', 'Ravi', 'Lee', 'Ana']);
  start(h);
  let live = 0;
  const seen: { to: PlayerId; state: GameState; env: unknown }[] = [];
  // Walk the match manually so we can pair each sent envelope with the state that produced it.
  let sentIndex = h.sent.length;
  const check = () => {
    const state = h.state()!;
    for (const s of h.sent.slice(sentIndex)) {
      if (s.message.type !== 'VIEW') continue;
      seen.push({ to: s.to, state, env: s.message.envelope.playerView });
    }
    sentIndex = h.sent.length;
    if (state.phase.kind === 'auction' && Object.keys(state.phase.bids).length > 0) live++;
  };
  check();
  for (let i = 0; i < 20_000 && h.session.roomPhase === 'playing'; i++) {
    const s = h.state()!;
    if (s.phase.kind === 'auction') {
      // Each player who has not bid yet in this auction raises once, one at a time, so envelopes are emitted while bids are live.
      const { eligible, bids } = s.phase;
      const pending = eligible.find((id) => bids[id] === undefined && legalFor(h, id).some((c) => c.type === 'SUBMIT_BID'));
      if (pending) sendCommand(h, pending, legalFor(h, pending).find((c) => c.type === 'SUBMIT_BID')!);
      else h.clock.advance(8_000);
      check();
      continue;
    }
    if (s.phase.kind === 'obligation') {
      sendCommand(h, s.phase.payer, legalFor(h, s.phase.payer)[0]!);
      check();
      continue;
    }
    if (s.phase.kind !== 'turn') break;
    const p = s.phase.activePlayer;
    const legal = legalFor(h, p);
    const pick = legal.find((c) => c.type === 'ADVANCE') ?? legal.find((c) => c.type === 'DECLINE_DISTRICT') ?? legal.find((c) => c.type === 'DEVELOP_DISTRICT') ?? legal.find((c) => c.type === 'END_TURN')!;
    sendCommand(h, p, pick);
    check();
  }
  assert.equal(h.session.roomPhase, 'finished');
  assert.ok(live > 10, `envelopes were emitted while bids were live (${live})`);
  assert.ok(seen.length > 500, `envelopes captured: ${seen.length}`);

  for (const { to, state, env } of seen) {
    assert.deepEqual(env, projectForClient(state, to), `envelope to ${to} is exactly the client projection`);
    const engineView = projectForPlayer(state, to);
    const envState = (env as ReturnType<typeof projectForClient>).state;
    assert.deepEqual({ ...env, state: { ...envState, config: engineView.state.config, rng: engineView.state.rng } }, engineView, 'the client projection differs from the engine projection only by rng and config.seed');
    assert.ok(!('rng' in envState), 'no rng');
    assert.ok(!('seed' in envState.config), 'no config.seed');
    if (state.phase.kind === 'auction') {
      const viewedPhase = (env as { state: { phase: { myBid?: number | null; bids?: Readonly<Record<PlayerId, number>> } } }).state.phase;
      assert.deepEqual(viewedPhase.bids, state.phase.bids, 'S18b: the live bids (and so the high bid and its holder) are public');
      assert.equal(viewedPhase.myBid ?? null, state.phase.bids[to] ?? null, 'myBid is the recipient\'s own entry');
    }
  }
});

test('redaction: the rejoin token never appears in any envelope, rejection or replay record', () => {
  const h = harness(['Maya', 'Ravi']);
  start(h);
  playToEnd(h);
  const everything = JSON.stringify(h.sent) + JSON.stringify(h.session.record());
  for (const token of Object.values(h.tokens)) {
    assert.ok(token.length >= 40);
    assert.ok(!everything.includes(token), 'token leaked');
  }
});

test('redaction: S18b BID_SUBMITTED carries its (public) amount; AUCTION_RESOLVED\'s winning bid is the last bid submitted in that auction', () => {
  const h = harness(['Maya', 'Ravi', 'Lee']);
  start(h);
  playToEnd(h);
  const log = h.session.eventLog();
  const submitted = log.filter((e) => e.type === 'BID_SUBMITTED');
  assert.ok(submitted.length > 0);
  for (const e of submitted) assert.ok(e.type === 'BID_SUBMITTED' && typeof e.amount === 'number', 'BID_SUBMITTED has its amount');
  const resolved = log.filter((e) => e.type === 'AUCTION_RESOLVED');
  assert.ok(resolved.length > 0);
  let lastBid: number | null = null;
  let checked = 0;
  for (const e of log) {
    if (e.type === 'AUCTION_OPENED') lastBid = null;
    else if (e.type === 'BID_SUBMITTED') lastBid = e.amount;
    else if (e.type === 'AUCTION_RESOLVED') {
      assert.ok(typeof e.revealedBids === 'object');
      assert.equal(e.winningBid, lastBid, 'the highest bid is always the latest one');
      if (lastBid !== null) checked++;
    }
  }
  assert.ok(checked > 0);
});

test('redaction (K-B2): the authoritative match seed never appears in any envelope, rejection or client-facing payload', () => {
  const seed = 987_654_321; // distinctive: searching for it in the sent payloads is meaningful
  const h = harness(['Maya', 'Ravi', 'Lee'], { seed });
  start(h);
  playToEnd(h);
  assert.equal(h.session.roomPhase, 'finished');

  // 1. Nothing the session sent contains the seed, in any form.
  const sent = JSON.stringify(h.sent);
  assert.ok(!sent.includes(String(seed)), 'seed value absent from every sent message');
  assert.ok(!/"seed"/.test(sent), 'no "seed" key anywhere in the client-facing payloads');

  // 2. Every VIEW's config has the expected shape: matchId + players, no seed. No VIEW carries rng either.
  const views = h.sent.filter((m) => m.message.type === 'VIEW');
  assert.ok(views.length > 100);
  for (const v of views) {
    const env = (v.message as { envelope: { playerView: { state: { config: Record<string, unknown> } } | null } }).envelope;
    if (!env.playerView) continue;
    assert.deepEqual(Object.keys(env.playerView.state.config).sort(), ['matchId', 'players'], 'config carries no seed');
    assert.ok(!('rng' in env.playerView.state));
  }

  // 3. The seed is still authoritative server-side: it drove the match and is in the replay record.
  const record = h.session.record()!;
  assert.equal(record.seed, seed, 'the replay record keeps the seed');
  assert.equal(replayRecord(record).finalHash, h.session.stateHash(), 'replay from that seed reproduces the authoritative state');
});
