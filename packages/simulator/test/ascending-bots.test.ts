/**
 * S18b — bots in an ascending auction: open at the opening bid, raise by a step (10% of list) each time they are
 * outbid, never past their valuation, and pass once the price is beyond it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AUCTION_RAISE_FRACTION, ascendingBid } from '../src/bots-v2.ts';

test('S18b bots: open at the opening bid; raise the current high bid by 10% of list; never past their valuation; pass beyond it', () => {
  assert.equal(AUCTION_RAISE_FRACTION, 0.1);
  const list = 250; // step ₡25
  assert.equal(ascendingBid({ tileIndex: 1, minimumBid: 187, cash: 1500, currentHigh: null }, 300, list), 187, 'opens at the opening bid');
  assert.equal(ascendingBid({ tileIndex: 1, minimumBid: 201, cash: 1500, currentHigh: 200 }, 300, list), 225, 'raises by a step');
  assert.equal(ascendingBid({ tileIndex: 1, minimumBid: 291, cash: 1500, currentHigh: 290 }, 300, list), 300, 'capped at its valuation');
  assert.equal(ascendingBid({ tileIndex: 1, minimumBid: 301, cash: 1500, currentHigh: 300 }, 300, list), null, 'passes once the price is beyond it');
});
