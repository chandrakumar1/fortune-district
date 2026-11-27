/**
 * S8 guard: the move history must never overlap the board. It lives in the right column (under the action panel),
 * not inside the board frame, and its CSS is no longer an absolutely-positioned overlay. Source-level checks
 * (React/CSS layout can't run under node:test), like no-server-import.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = resolve(import.meta.dirname, '..', 'src');
const app = readFileSync(resolve(src, 'App.tsx'), 'utf8');
const css = readFileSync(resolve(src, 'theme.css'), 'utf8');
const rule = (selector: string): string => {
  const m = css.match(new RegExp(`(^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`));
  assert.ok(m, `${selector} rule exists`);
  return m[2]!;
};

test('S8: HistoryRail is rendered in the right column, not inside the board frame', () => {
  const board = app.match(/<div className="board-placeholder">([\s\S]*?)<\/div>/);
  assert.ok(board);
  assert.ok(!board[1]!.includes('<HistoryRail'), 'the board frame contains only the board');
  assert.match(app, /<div className="right-column">[\s\S]*?<HistoryRail display=\{display\} \/>[\s\S]*?<\/div>/);
});

test('S8: the history panel is not an overlay — no absolute positioning; height-capped and scrollable as a panel', () => {
  const history = rule('.history-rail');
  assert.ok(!/position\s*:\s*absolute/.test(history));
  assert.match(history, /max-height\s*:/);
  assert.match(app, /className="panel history-rail"/, 'it is a .panel (which scrolls: overflow-y auto)');
  assert.match(rule('.panel'), /overflow-y\s*:\s*auto/);
});

test('S8: the top and bottom bars are slimmed so the board gets the height', () => {
  assert.match(rule('.topbar'), /height\s*:\s*44px/);
  assert.match(rule('.bottombar'), /height\s*:\s*36px/);
});
