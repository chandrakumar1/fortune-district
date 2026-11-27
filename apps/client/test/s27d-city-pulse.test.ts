/**
 * S27d — City Pulse on screen: the active AND the next event in the top bar beside the round; boosted / suppressed
 * districts marked on their category strip (filled while active, outlined while next); an activation moment that
 * lands like the network beat (the same documented 1000 ms exception to S17's 600 ms cap); a quieter telegraph
 * heads-up (≤ 600 ms); history and activity entries; v0.1's orphaned .pulse-indicator CSS replaced.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { cityPulseView, pulseFactorText, pulseRoleFor, pulseSummary } from '../src/adapters/cityPulse.ts';
import type { CityPulseEvent, GameEvent } from '../src/engine.ts';

const src = resolve(import.meta.dirname, '..', 'src');
const read = (rel: string): string => readFileSync(resolve(src, rel), 'utf8');
const app = read('App.tsx');
const scene = read('game/BoardScene.ts');
const css = read('theme.css');
const fn = (text: string, name: string): string => {
  const start = text.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = text.indexOf('\nfunction ', start + 10);
  return text.slice(start, next < 0 ? undefined : next);
};
const e4: CityPulseEvent = { round: 4, boosted: 'Technology', suppressed: 'Industry' };
const e7: CityPulseEvent = { round: 7, boosted: 'Culture', suppressed: 'Transit' };

test('S27d facts: the active and next events come straight from the view; the latest activation / telegraph seqs key each moment', () => {
  const events = [
    { seq: 10, type: 'CITY_PULSE_TELEGRAPHED', event: e4 },
    { seq: 20, type: 'CITY_PULSE_ACTIVATED', event: e4, replaced: null },
    { seq: 30, type: 'CITY_PULSE_TELEGRAPHED', event: e7 },
  ] as unknown as GameEvent[];
  assert.deepEqual(cityPulseView({ active: e4, next: e7 }, events), { active: e4, next: e7, activatedSeq: 20, telegraphedSeq: 30 });
  assert.deepEqual(cityPulseView(undefined, []), { active: null, next: null, activatedSeq: null, telegraphedSeq: null });
});

test('S27d facts: a network\'s role in an event; ×1.5 / ×0.6 read from the engine\'s exact fractions; a one-line summary', () => {
  assert.equal(pulseRoleFor(e4, 'Technology'), 'boost');
  assert.equal(pulseRoleFor(e4, 'Industry'), 'suppress');
  assert.equal(pulseRoleFor(e4, 'Living'), null);
  assert.equal(pulseRoleFor(null, 'Technology'), null);
  assert.equal(pulseRoleFor(e4, null), null);
  assert.equal(pulseFactorText('boost'), '×1.5');
  assert.equal(pulseFactorText('suppress'), '×0.6');
  assert.equal(pulseSummary(e4), '▲ Technology ×1.5 · ▼ Industry ×0.6');
});

test('S27d board data: each district carries its role in the ACTIVE event and in the NEXT one', () => {
  const data = read('game/boardData.ts');
  assert.match(data, /pulse: pulseRoleFor\(display\.cityPulse\?\.active \?\? null, tile\.network\),/);
  assert.match(data, /pulseNext: pulseRoleFor\(display\.cityPulse\?\.next \?\? null, tile\.network\),/);
  assert.match(data, /cityPulse: display\.cityPulse,/);
  assert.match(read('adapters/sessionDisplay.ts'), /cityPulse = cityPulseView\(state\.cityPulse, state\.eventLog\);/);
});

test('S27d board: a filled ▲ / ▼ badge on the strip while active, an outlined △ / ▽ one while next', () => {
  assert.match(scene, /const role = tile\.pulse \?\? tile\.pulseNext \?\? null;\s*if \(role\) this\.#buildPulseBadge\(container, role, tile\.pulse \? 'active' : 'next', hexRadius, bandCenterY\);/);
  const badge = fn(scene.replace(/\n  #/g, '\nfunction '), 'buildPulseBadge');
  assert.match(badge, /state === 'active' \? \(role === 'boost' \? '▲' : '▼'\) : role === 'boost' \? '△' : '▽'/);
  assert.match(badge, /const fill = role === 'boost' \? COLOR\.gold : COLOR\.pulseDown;/);
});

test('S27d moments: once per real event (by seq); the activation takes the network beat\'s documented 1000 ms exception and holds like it; the telegraph stays ≤ 600 ms with no hold', () => {
  assert.match(scene, /pulse\.activatedSeq !== \(prev\.cityPulse\?\.activatedSeq \?\? null\)\) \{[\s\S]*?this\.#pendingMoments\.push\(\(\) => this\.#playPulseActivation\(event\)\);/);
  assert.match(scene, /pulse\.telegraphedSeq !== \(prev\.cityPulse\?\.telegraphedSeq \?\? null\)\) \{[\s\S]*?this\.#pendingMoments\.push\(\(\) => this\.#playPulseTelegraph\(event\)\);/);
  const act = scene.slice(scene.indexOf('  #playPulseActivation('), scene.indexOf('  #playPulseTelegraph('));
  assert.match(act, /this\.#beatActive = true;/, 'holds the game like the network beat');
  assert.match(act, /const timer = this\.time\.delayedCall\(NETWORK_BEAT_MS, end\);/);
  assert.match(act, /this\.#endBeat = end;/, 'a click or Escape ends it early');
  assert.match(act, /if \(this\.#reducedMotion\) return; \/\/ the same picture, held still/);
  const tel = scene.slice(scene.indexOf('  #playPulseTelegraph('), scene.indexOf('\n  }\n', scene.indexOf('  #playPulseTelegraph(')));
  assert.ok(!tel.includes('#beatActive') && !tel.includes('rectangle('), 'no hold, no dim — a heads-up, not an event');
  assert.match(tel, /duration: 600/);
  assert.match(tel, /duration: 160, hold: 280, yoyo: true/, '160 + 280 + 160 = 600 ms');
});

test('S27d readout: in the top bar beside the round — the active event and, just as legibly, the next one with the round it lands', () => {
  const bar = fn(app, 'TopBar');
  assert.match(bar, /<div className="topbar-centre">\s*<span className=\{`topbar-round[\s\S]*?\{!matchComplete && display\.cityPulse && <CityPulseReadout pulse=\{display\.cityPulse\} \/>\}/);
  const readout = fn(app, 'CityPulseReadout');
  assert.match(readout, /<PulseChip role="boost" network=\{pulse\.active\.boosted\} next=\{false\} \/>/);
  assert.match(readout, /<span key=\{pulse\.next\.round\} className="pulse-group is-next">/, 're-mounts per announcement — its heads-up flash plays once');
  assert.match(readout, /Next · round \{pulse\.next\.round\}/);
  assert.match(css, /@media \(max-width: 1359px\) \{\s*\.topbar:has\(\.pulse-group\.is-next\) \.topbar-brand-code \{\s*display: none;/, 'room for the widest readout');
  assert.match(css, /\.pulse-chip\.is-boost \{\s*background: var\(--gold\);\s*color: var\(--on-accent\);/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.pulse-group\.is-next \{ animation: none; \}/);
});

test('S27d history and activity: both the telegraph and the activation have an entry', () => {
  assert.match(app, /'CITY_PULSE_TELEGRAPHED',\s*'CITY_PULSE_ACTIVATED',\s*'DISTRICT_PURCHASED',/, 'history rail');
  assert.match(app, /'MATCH_ENDED', 'CITY_PULSE_TELEGRAPHED', 'CITY_PULSE_ACTIVATED'\]/, 'activity bar');
  assert.match(app, /actor: 'City Pulse', verb: pulseSummary\(event\.event\)/);
  assert.match(app, /actor: `Next Pulse \(round \$\{event\.event\.round\}\)`/);
  assert.match(app, /return `Next City Pulse \(round \$\{e\.round\}\): \$\{pulseSummary\(e\)\}`;/);
});

test('S27d cleanup: v0.1\'s orphaned .pulse-indicator styles are gone', () => {
  assert.ok(!/\.pulse-indicator[\s.{]/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), 'no .pulse-indicator rule left');
  assert.ok(!/@keyframes pulse-flash/.test(css));
});
