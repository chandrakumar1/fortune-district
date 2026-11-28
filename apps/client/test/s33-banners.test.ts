/**
 * S33 — transient error banners: one slot per class (connection / action, so never more than two), cleared by the next
 * VIEW, gone after 6 s, dismissable; and a room the server reports as not found is forgotten (id and rejoin token).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { BANNER_TIMEOUT_MS, MAX_BANNERS, NO_BANNERS, applyBannerActions, bannerActionsFor, bannersReducer, msUntilExpiry } from '../src/adapters/banners.ts';
import type { BannerState } from '../src/adapters/banners.ts';
import { ROOM_NOT_FOUND_CODE, connectionErrorText, isRoomNotFound, rejoinMatch } from '../src/net/connect.ts';
import { ClientSession } from '../src/net/session.ts';
import type { SessionSnapshot } from '../src/net/session.ts';
import { createMemoryTokenStore } from '../src/net/tokenStore.ts';
import type { ClientLike } from '../src/net/transport.ts';

const app = readFileSync(resolve(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8');
const css = readFileSync(resolve(import.meta.dirname, '..', 'src', 'theme.css'), 'utf8');
const fn = (name: string): string => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = app.indexOf('\nfunction ', start + 10);
  return app.slice(start, next < 0 ? undefined : next);
};

const raise = (state: BannerState, kind: 'connection' | 'action', message: string, now = 0) => bannersReducer(state, { type: 'raise', kind, message, now });

test('S33 banners do not stack past two: a new error of the same class replaces the old one', () => {
  let s = raise(NO_BANNERS, 'action', 'That trade is no longer pending.');
  s = raise(s, 'action', 'That trade is no longer pending.');
  s = raise(s, 'action', 'Not your turn.');
  assert.equal(s.banners.length, 1, 'three rejections → one banner');
  assert.equal(s.banners[0]!.message, 'Not your turn.', 'the newest one');

  s = raise(s, 'connection', 'room "a" not found');
  s = raise(s, 'connection', 'Connection refused');
  for (let i = 0; i < 20; i++) s = raise(s, i % 2 ? 'connection' : 'action', `error ${i}`);
  assert.equal(MAX_BANNERS, 2);
  assert.equal(s.banners.length, 2);
  assert.deepEqual(s.banners.map((b) => b.kind), ['connection', 'action'], 'connection above action, one each');
  assert.deepEqual(s.banners.map((b) => b.message), ['error 19', 'error 18']);
  assert.notEqual(s.banners[0]!.id, s.banners[1]!.id);
});

test('S33 banners: auto-dismiss after 6 s; the dismiss control removes exactly that banner', () => {
  assert.equal(BANNER_TIMEOUT_MS, 6000);
  let s = raise(NO_BANNERS, 'connection', 'x', 10_000);
  s = raise(s, 'action', 'y', 13_000);
  const [conn, act] = s.banners;
  assert.equal(msUntilExpiry(conn!, 10_000), 6000);
  assert.equal(msUntilExpiry(conn!, 15_999), 1);
  assert.equal(msUntilExpiry(conn!, 16_000), 0);
  assert.equal(msUntilExpiry(act!, 16_000), 3000, 'each banner has its own clock');
  s = bannersReducer(s, { type: 'dismiss', id: conn!.id });
  assert.deepEqual(s.banners.map((b) => b.message), ['y']);
  assert.equal(bannersReducer(s, { type: 'dismiss', id: 999 }), s, 'an unknown id changes nothing');
  // App arms one timer per banner from msUntilExpiry, dispatching the same dismiss.
  assert.match(app, /setTimeout\(\(\) => dispatchBanners\(\{ type: 'dismiss', id: b\.id \}\), msUntilExpiry\(b, now\)\)/);
  assert.match(app, /return \(\) => timers\.forEach\(clearTimeout\)/);
});

const envelope = (phase: 'lobby' | 'playing' = 'playing') => ({ envelope: { playerView: {}, presence: { phase, creator: 'p1', players: {} }, deadline: null } });

test('S33 a banner clears on the next successful view update from the server', () => {
  const session = new ClientSession({ tokenStore: createMemoryTokenStore(), now: () => 0 });
  let state: BannerState = NO_BANNERS;
  let previous: SessionSnapshot | null = null;
  session.onChange((snap) => {
    state = applyBannerActions(state, bannerActionsFor(previous, snap, 0));
    previous = snap;
  });

  session.handleMessage('WELCOME', { type: 'WELCOME', playerId: 'p1', rejoinToken: 't' });
  session.handleMessage('VIEW', envelope());
  state = raise(state, 'connection', 'room "YTjmir4yp" not found'); // a stale failure from an earlier attempt
  session.handleMessage('REJECTED', { type: 'REJECTED', commandType: 'RESPOND_TRADE', code: 'ILLEGAL', message: 'That trade is no longer pending.' });
  assert.deepEqual(state.banners.map((b) => b.kind), ['connection', 'action'], 'a rejection does not clear anything');

  session.handleMessage('VIEW', envelope());
  assert.equal(state.banners.length, 0, 'connected and receiving views: every banner goes');

  // Only a VIEW counts: WELCOME, REJECTED or a leave never clear banners.
  state = raise(state, 'connection', 'x');
  session.handleMessage('WELCOME', { type: 'WELCOME', playerId: 'p1', rejoinToken: 't2' });
  session.handleLeave(1006);
  assert.equal(state.banners.length, 1);
  assert.deepEqual(bannerActionsFor(previous, previous!, 0), [], 'the same snapshot again is not an update');

  // App also drops the stale connection-failed state on a view.
  assert.match(app, /if \(action\.type === 'viewReceived'\) setConnectError\(null\);/);
});

test('S33 a stale room id is cleared when the server reports the room as not found', async () => {
  const notFound = Object.assign(new Error('room "YTjmir4yp" not found'), { code: ROOM_NOT_FOUND_CODE });
  assert.equal(isRoomNotFound(notFound), true);
  assert.equal(isRoomNotFound({ code: 522, message: 'room "YTjmir4yp" has been disposed.' }), true);
  assert.equal(isRoomNotFound({ code: 522, message: 'room "YTjmir4yp" is locked' }), false, 'a locked room still exists');
  assert.equal(isRoomNotFound(new Error('Connection refused')), false);
  assert.equal(connectionErrorText(notFound), 'That room no longer exists.', 'said plainly, without the id');
  assert.equal(connectionErrorText(new Error('Connection refused')), 'Connection refused');

  // The rejoin path: the stored token for the vanished room is discarded.
  const tokens = createMemoryTokenStore();
  tokens.set('old-token');
  const session = new ClientSession({ tokenStore: tokens });
  const client: ClientLike = { joinOrCreate: () => Promise.reject(new Error('unused')), joinById: () => Promise.reject(notFound) };
  await assert.rejects(rejoinMatch(client, session, 'YTjmir4yp'), /not found/);
  assert.equal(tokens.get(), null);

  // App: on not-found (rejoin or join) the room is forgotten — the lobby's "· room <id>" comes from this state.
  const forget = app.slice(app.indexOf('const forgetRoom = () => {'), app.indexOf('};', app.indexOf('const forgetRoom = () => {')));
  assert.match(forget, /roomRef\.current = null;/);
  assert.match(forget, /setRoom\(null\);/);
  assert.match(forget, /session\.clearRejoinToken\(\);/);
  assert.equal(app.match(/if \(isRoomNotFound\(err\)\) forgetRoom\(\);/g)?.length, 2, 'both the rejoin and the join failure paths');
  assert.match(fn('Lobby'), /room \? `· room \$\{room\.roomId\}` : ''/);
});

test('S33 render: one BannerStack replaces the old alerts; each banner has a dismiss button; a fixed overlay', () => {
  assert.equal(app.match(/className="alert"/g), null, 'no permanent alert paragraphs left');
  assert.match(app, /<BannerStack banners=\{banners\.banners\} onDismiss=\{dismissBanner\} \/>/);
  const stack = fn('BannerStack');
  assert.match(stack, /role="alert"/);
  assert.match(stack, /<button type="button" className="alert-dismiss" onClick=\{\(\) => onDismiss\(b\.id\)\} aria-label="Dismiss this message"/);
  const block = css.slice(css.indexOf('.alert-stack {'), css.indexOf('}', css.indexOf('.alert-stack {')));
  assert.match(block, /position: fixed;/, 'an overlay — the S10 layout never moves');
});
