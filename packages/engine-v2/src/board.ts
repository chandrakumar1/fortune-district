/**
 * The locked v0.2 24-tile board (docs/GAME_DESIGN_V0.2.md §25.0). No
 * procedural generation. Tier assignment follows §25.1's mechanical rule:
 * within each network, sort its three districts by board index — first =
 * Entry, second = Growth, third = Premium.
 */

import { TIER_BASE_INCOME, TIER_PRICE } from './constants.ts';
import type { Tier } from './constants.ts';
import type { Board, DistrictTile, NetworkId, SpecialTile, TileIndex } from './types.ts';

function district(index: TileIndex, name: string, network: NetworkId, tier: Tier): DistrictTile {
  return { kind: 'district', index, name, network, tier, price: TIER_PRICE[tier], baseIncome: TIER_BASE_INCOME[tier] };
}

function special(index: TileIndex, name: string): SpecialTile {
  return { kind: 'special', index, name };
}

export const BOARD: Board = [
  special(0, 'District Hub'),
  district(1, 'Haven', 'Living', 'entry'),
  district(2, 'Data', 'Technology', 'entry'),
  district(3, 'Arcade', 'Culture', 'entry'),
  special(4, 'Exchange'),
  district(5, 'Foundry', 'Industry', 'entry'),
  district(6, 'Robotics', 'Technology', 'growth'),
  special(7, 'Event'),
  district(8, 'Solar', 'Energy', 'entry'),
  district(9, 'Metro', 'Transit', 'entry'),
  district(10, 'Cloud', 'Technology', 'premium'),
  special(11, 'Market'),
  district(12, 'Skyline', 'Living', 'growth'),
  district(13, 'Studio', 'Culture', 'growth'),
  district(14, 'Works', 'Industry', 'growth'),
  special(15, 'Junction'),
  district(16, 'Grid', 'Energy', 'growth'),
  district(17, 'Terminal', 'Transit', 'growth'),
  special(18, 'Pulse'),
  district(19, 'Arena', 'Culture', 'premium'),
  district(20, 'Logistics', 'Industry', 'premium'),
  district(21, 'Reactor', 'Energy', 'premium'),
  district(22, 'Express', 'Transit', 'premium'),
  district(23, 'Riverside', 'Living', 'premium'),
];

export const NETWORK_IDS = ['Living', 'Technology', 'Culture', 'Industry', 'Energy', 'Transit'] as const;

/** Indices of all three districts in a network, in board order. */
export function districtsOf(network: NetworkId): readonly TileIndex[] {
  return BOARD.filter((t): t is DistrictTile => t.kind === 'district' && t.network === network).map((t) => t.index);
}

// Structural sanity, evaluated once at module load (mirrors packages/engine/src/board.ts).
if (BOARD.length !== 24) throw new Error('BOARD must have 24 tiles');
if (BOARD.filter((t) => t.kind === 'district').length !== 18) throw new Error('BOARD must have 18 districts');
BOARD.forEach((t, i) => {
  if (t.index !== i) throw new Error(`BOARD tile ${i} has index ${t.index}`);
});
for (const network of NETWORK_IDS) {
  if (districtsOf(network).length !== 3) throw new Error(`network ${network} must have exactly 3 districts`);
}
