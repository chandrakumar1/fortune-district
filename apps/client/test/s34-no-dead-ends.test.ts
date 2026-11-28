/**
 * S34 — no dead ends: a lobby whose room is gone (and any other lost connection) offers "Back to main menu"; the
 * rematch-could-not-be-joined notice survives the clear-on-VIEW rule; "Connection error:" only prefixes texts that are
 * not already a sentence; and the top bar's City Pulse chips can never be drawn over the controls on its right.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { NO_BANNERS, bannerText, bannersReducer, isCompleteSentence, isConnectionLost } from '../src/adapters/banners.ts';

const app = readFileSync(resolve(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8');
const css = readFileSync(resolve(import.meta.dirname, '..', 'src', 'theme.css'), 'utf8');
const fn = (name: string): string => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = app.indexOf('\nfunction ', start + 10);
  return app.slice(start, next < 0 ? undefined : next);
};
/** Every top-level block for `selector`, joined (a selector may have more than one, e.g. S8's and S34's .topbar-centre). */
const rule = (selector: string): string => {
  const blocks: string[] = [];
  for (let at = css.indexOf(`\n${selector} {`); at >= 0; at = css.indexOf(`\n${selector} {`, at + 1)) blocks.push(css.slice(at, css.indexOf('}', at)));
  assert.ok(blocks.length > 0, `${selector} rule exists`);
  return blocks.join('\n');
};

test('S34 a disconnected lobby offers a route back to the main menu', () => {
  // When the connection counts as lost: a failed join/rejoin and no live room.
  assert.equal(isConnectionLost('That room no longer exists.', 'disconnected'), true, 'the room is gone');
  assert.equal(isConnectionLost('Failed to fetch', 'connecting'), true, 'the server could not be reached at all');
  assert.equal(isConnectionLost(null, 'disconnected'), false, 'a rejoin still in flight — not yet');
  assert.equal(isConnectionLost('x', 'connected'), false, 'connected again — never');

  // App hands the lobby the way back exactly then, and it is the same reset the results screen uses.
  assert.match(app, /const roomLost = isConnectionLost\(connectError, display\?\.connectionState\);/);
  assert.match(app, /<Lobby [^>]*onBackToMenu=\{roomLost \? backToLobby : undefined\} \/>/);
  const back = app.slice(app.indexOf('const backToLobby = () => {'), app.indexOf('};', app.indexOf('const backToLobby = () => {')));
  for (const step of ['sessionRef.current?.clearRejoinToken();', 'setDisplay(null);', 'setRoom(null);', 'setConnectError(null);', 'setConnection((c) => c + 1);']) assert.ok(back.includes(step), `backToLobby: ${step}`);

  // The lobby shows the route back instead of the dead roster and Ready/Start controls.
  const lobby = fn('Lobby');
  assert.match(lobby, /\{onBackToMenu \? \(/);
  assert.match(lobby, /<button type="button" className="action-button primary lobby-back" onClick=\{onBackToMenu\}>\s*Back to main menu\s*<\/button>/);
  const lost = lobby.slice(lobby.indexOf('{onBackToMenu ? ('), lobby.indexOf(') : ('));
  assert.ok(!lost.includes('Ready up') && !lost.includes('Start match'), 'no dead controls beside it');

  // Rejoin with nothing to rejoin with is a lost room too (it used to do nothing at all).
  assert.match(app, /if \(!rejoined\) \{\s*\/\/[^\n]*\n\s*forgetRoom\(\);\s*reportConnectionError\('The connection to the room was lost\.'\);/);
});

test('S34 no dead ends elsewhere: mid-match or before any screen, the same way back (results screen keeps its own)', () => {
  assert.match(app, /\{roomLost && !lobbyShown && display\?\.gamePhase !== 'ended' && <ConnectionLost inMatch=\{inMatch\} onBackToMenu=\{backToLobby\} \/>\}/);
  const overlay = fn('ConnectionLost');
  assert.match(overlay, /onClick=\{onBackToMenu\}[^>]*>\s*Back to main menu/);
  assert.match(rule('.connection-lost-backdrop'), /position: fixed;/, 'an overlay — the layout never moves');
  assert.match(app, /\{connectError && display\?\.gamePhase === 'ended' && \(/, 'S18 results-screen route unchanged');
});

test('S34 the rematch-could-not-be-joined notice survives the clear-on-VIEW rule, and still times out', () => {
  let s = bannersReducer(NO_BANNERS, { type: 'raise', kind: 'connection', message: 'The rematch could not be joined (gone). Back to the main menu instead.', now: 0, keepOnView: true });
  s = bannersReducer(s, { type: 'raise', kind: 'action', message: 'Not your turn.', now: 0 });
  s = bannersReducer(s, { type: 'viewReceived' });
  assert.deepEqual(s.banners.map((b) => b.kind), ['connection'], 'the notice stays through the new lobby’s VIEW; the ordinary banner goes');
  assert.equal(s.banners[0]!.raisedAt, 0, 'its 6 s clock is unchanged (App dismisses it by msUntilExpiry)');
  s = bannersReducer(s, { type: 'raise', kind: 'connection', message: 'Failed to fetch', now: 1 });
  s = bannersReducer(s, { type: 'viewReceived' });
  assert.equal(s.banners.length, 0, 'replaced by an ordinary connection error, which VIEW clears');
  // App raises it that way, and only it.
  assert.equal(app.match(/keepOnView: true/g)?.length, 1);
  assert.match(app, /message: `The rematch could not be joined \([^`]*`, now: Date\.now\(\), keepOnView: true \}\);/);
});

test('S34 "Connection error:" only prefixes a message that is not already a complete sentence', () => {
  assert.equal(isCompleteSentence('That room no longer exists.'), true);
  assert.equal(isCompleteSentence('The rematch could not be joined (room "x" not found). Back to the main menu instead.'), true);
  assert.equal(isCompleteSentence('Failed to fetch'), false);
  assert.equal(isCompleteSentence('room "x" is locked'), false);
  assert.equal(bannerText({ kind: 'connection', message: 'That room no longer exists.' }), 'That room no longer exists.');
  assert.equal(bannerText({ kind: 'connection', message: 'Failed to fetch' }), 'Connection error: Failed to fetch');
  assert.equal(bannerText({ kind: 'action', message: 'not a sentence' }), 'not a sentence', 'action banners never get the prefix');
  assert.match(fn('BannerStack'), /<span className="alert-text">\{bannerText\(b\)\}<\/span>/);
});

test('S34 top bar: the City Pulse chips can never be drawn over the controls on the right (and step aside before they would)', () => {
  assert.match(css, /\.topbar-brand,\s*\.topbar-right \{\s*flex: none;/, 'brand and controls keep their size');
  const centre = rule('.topbar-centre');
  assert.match(centre, /flex: 1 1 auto;/);
  assert.match(centre, /justify-content: safe center;/);
  assert.match(centre, /overflow: hidden;/, 'clipped at its own edge — never over a neighbour');
  assert.match(centre, /margin: -8px 8px;/, '8px clear of each side; the padding keeps the heads-up glow inside the clip');
  assert.match(css, /\.topbar-round \{\s*flex: none;\s*white-space: nowrap;/, 'the round never wraps');
  assert.match(css, /@media \(max-width: 1239px\) \{\s*\.topbar:has\(\.pulse-group\.is-next\) \.topbar-brand \{\s*display: none;/);
  assert.match(css, /@media \(max-width: 1099px\) \{[\s\S]*?\.topbar:has\(\.pulse-group\.is-next\) \.pulse-group\.is-active \.pulse-label \{\s*display: none;/);
  assert.match(rule('.topbar'), /height: 44px;/, 'the bar stays 44px');
});
