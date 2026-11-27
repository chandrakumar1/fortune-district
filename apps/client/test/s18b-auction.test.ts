/**
 * S18b (client): the live, ascending auction — the current high bid and who holds it, the clock (reset by every
 * bid), and a one-tap "Bid ₡next". The standing logic is pure and tested directly; the wiring is checked at source
 * level (no React renderer under node:test).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { auctionStanding, stillBidding } from '../src/adapters/auctionStatus.ts';
import type { AuctionView } from '../src/adapters/sessionDisplay.ts';
import { AUCTION_URGENT_SECONDS, BID_CHANGE_GUARD_MS, LOW_TIME_SECONDS, isAuctionUrgent, isLowTime } from '../src/ui/controls.ts';

const src = resolve(import.meta.dirname, '..', 'src');
const read = (rel: string): string => readFileSync(resolve(src, rel), 'utf8');
const app = read('App.tsx');
const css = read('theme.css');
const fn = (name: string): string => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = app.indexOf('\nfunction ', start + 10);
  return app.slice(start, next < 0 ? undefined : next);
};

const base: AuctionView = { tileIndex: 3, eligible: ['p1', 'p2', 'p3'], minimumBid: 187, passed: [], myBid: null, highBid: null, nextBid: 187 };

test('S18b standing: open → winning → outbid → dropped; cannot-afford when still in but the next bid is beyond cash; watching for a non-bidder', () => {
  assert.equal(auctionStanding(base, 'p1', true), 'open');
  const p1High: AuctionView = { ...base, myBid: 187, highBid: { bidder: 'p1', amount: 187 }, nextBid: 188 };
  assert.equal(auctionStanding(p1High, 'p1', false), 'winning', 'the high bidder has no bid to make — and is winning, not stuck');
  const p2High: AuctionView = { ...p1High, highBid: { bidder: 'p2', amount: 210 }, nextBid: 211 };
  assert.equal(auctionStanding(p2High, 'p1', true), 'outbid');
  assert.equal(auctionStanding({ ...p2High, myBid: null }, 'p3', true), 'open', 'never bid: open, not outbid');
  assert.equal(auctionStanding(p2High, 'p3', false), 'cannot-afford');
  assert.equal(auctionStanding({ ...p2High, passed: ['p1'] }, 'p1', false), 'dropped');
  assert.equal(auctionStanding(base, 'p4', false), 'watching');
  assert.equal(auctionStanding(base, null, false), 'watching');
  assert.deepEqual(stillBidding({ ...base, passed: ['p2'] }), ['p1', 'p3']);
});

test('S18b/S18c clock: urgent in the last 3 s only (every bid resets the clock to 5 s); the top bar warns at the same moment', () => {
  assert.equal(AUCTION_URGENT_SECONDS, 3);
  assert.equal(AUCTION_URGENT_SECONDS, LOW_TIME_SECONDS, 'one threshold for both timers');
  for (const s of [8, 5, 4, 3, 2, 1, 0, null]) assert.equal(isLowTime(s), isAuctionUrgent(s), `${s}s`);
  assert.deepEqual([8, 5, 4, 3, 1, 0, null].map((s) => isAuctionUrgent(s)), [false, false, false, true, true, false, false]);
});

test('S18b wiring: everyone in an auction sees the live block; a bidder gets "Bid ₡next" (the next bid, following the price up) and "Drop out"', () => {
  const panel = fn('ActionPanel');
  assert.match(panel, /\{!landingPending && inAuction && <AuctionLive display=\{display\} remainingSeconds=\{remainingSeconds\} remainingMs=\{remainingMs\} \/>\}/);
  assert.match(panel, /<AuctionBidControl key=\{display\.auction\.tileIndex\} minimumBid=\{display\.auction\.nextBid\}/, 'the bid control starts at, and is clamped to, the next bid');
  assert.match(panel, /Drop out/);
  assert.ok(!/Sealed bid/.test(app), 'no sealed-bid wording left');
  assert.match(app, /remainingSeconds=\{remainingSeconds\} remainingMs=\{remainingMsNow\} \/>/, 'the ActionPanel shares the one real clock');
});

test('S18b live block: the high bid and its holder (seat colour), the seconds and a bar that drains on the real deadline and refills on each bid, who is still in', () => {
  const live = fn('AuctionLive');
  assert.match(live, /const standing = auctionStanding\(auction, me, canBid\);/);
  assert.match(live, /<span key=\{drain\.key\} style=\{drain\.style\} \/>/, 'one drain per armed deadline');
  assert.match(live, /return \{ key: deadline\.endsAt, style: \{ animationDuration: `\$\{deadline\.totalMs\}ms`, animationDelay: `-\$\{deadline\.totalMs - left\}ms` \} \};/);
  assert.match(live, /seatColorHex\(high\.bidder\)/);
  assert.match(live, /auction\.passed\.includes\(id\) \? ' is-out' : ''/);
  assert.match(css, /@keyframes auction-drain \{\s*from \{ transform: scaleX\(1\); \}\s*to \{ transform: scaleX\(0\); \}\s*\}/, 'transform only');
  assert.match(css, /\.auction-live-bar > span \{ animation: none; \}/, 'no drain under reduced motion');
});

test('S18b fast and safe: the Bid button is focused when it appears (Enter bids), and ignores clicks for 400 ms after the price rises — never paying a higher price unseen', () => {
  assert.equal(BID_CHANGE_GUARD_MS, 400);
  const bid = fn('AuctionBidControl');
  assert.match(bid, /const priceJustRose = useRecentlyChanged\(minimumBid, BID_CHANGE_GUARD_MS\);/);
  assert.match(bid, /aria-disabled=\{priceJustRose\} onClick=\{\(\) => !priceJustRose && onSubmit\(finalAmount\)\} autoFocus>/, 'aria-disabled, not disabled — focus stays on the button');
  assert.match(fn('ActionPanel'), /!rollCommand && !inAuction && [^\n]*<p className="empty-note">No actions available right now<\/p>/, 'the high bidder is not told there is nothing happening');
});
