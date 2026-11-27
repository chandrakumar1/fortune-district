/**
 * S27e — the strong bot's opt-in telegraph awareness: BUY and AUCTION decisions may count the City Pulse telegraph
 * (strategy-v2.ts `telegraphPremium`, the horizon model) against the cash reserve. Off by default.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createInitialState, districtsOf, projectForPlayer } from '../src/engine-v2.ts';
import type { CityPulseEvent, Command, GameState } from '../src/engine-v2.ts';
import { StrongGreedyBot } from '../src/bots-v2.ts';
import { playersFor } from '../src/runner-v2.ts';
import { liquidityFloor, telegraphPremium } from '../src/strategy-v2.ts';

const tile = districtsOf('Living')[0]!;
const event = (round: number, boosted: CityPulseEvent['boosted'], suppressed: CityPulseEvent['suppressed']): CityPulseEvent => ({ round, boosted, suppressed });
const at = (next: CityPulseEvent | null, cash?: number): GameState => {
  const s = createInitialState({ matchId: 'm', seed: 5, players: playersFor(4) });
  return { ...s, round: 6, cityPulse: { active: event(4, 'Energy', 'Transit'), next }, players: s.players.map((p) => (p.id === 'p1' && cash !== undefined ? { ...p, cash } : p)) };
};
const price = (s: GameState): number => (s.board[tile] as { price: number }).price;

test('S27e telegraphPremium: positive for the network announced to boost, negative for the suppressed one, 0 with nothing announced', () => {
  assert.ok(telegraphPremium(at(event(7, 'Living', 'Culture')), 'p1', tile) > 0);
  assert.ok(telegraphPremium(at(event(7, 'Culture', 'Living')), 'p1', tile) < 0);
  assert.equal(telegraphPremium(at(null), 'p1', tile), 0);
  assert.equal(telegraphPremium(at(event(7, 'Culture', 'Industry')), 'p1', tile), 0, 'an event elsewhere does not touch this district');
});

test('S27e strong bot: telegraph-blind by default; with a weight, a boosted district just inside the premium is bought', () => {
  const probe = at(event(7, 'Living', 'Culture'));
  const premium = telegraphPremium(probe, 'p1', tile);
  const floor = liquidityFloor(probe, 'p1');
  const short = Math.max(1, Math.floor(premium / 2));
  assert.ok(premium >= short, 'the premium covers the shortfall');
  const s = at(event(7, 'Living', 'Culture'), price(probe) + floor - short); // cash − price is `short` below the reserve
  const legal: Command[] = [{ type: 'BUY_DISTRICT', by: 'p1', tileIndex: tile }, { type: 'DECLINE_DISTRICT', by: 'p1', tileIndex: tile }];
  const view = projectForPlayer(s, 'p1');
  assert.equal(new StrongGreedyBot('p1').decide(view, legal)?.type, 'DECLINE_DISTRICT', 'blind: below the reserve, declines');
  assert.equal(new StrongGreedyBot('p1', { telegraphWeight: 1 }).decide(view, legal)?.type, 'BUY_DISTRICT', 'aware: the announced boost covers it');
  const suppressed = at(event(7, 'Culture', 'Living'), price(probe) + floor);
  assert.equal(new StrongGreedyBot('p1').decide(projectForPlayer(suppressed, 'p1'), legal)?.type, 'BUY_DISTRICT', 'blind: exactly at the reserve, buys');
  assert.equal(new StrongGreedyBot('p1', { telegraphWeight: 1 }).decide(projectForPlayer(suppressed, 'p1'), legal)?.type, 'DECLINE_DISTRICT', 'aware: an announced suppression tips it to decline');
});
