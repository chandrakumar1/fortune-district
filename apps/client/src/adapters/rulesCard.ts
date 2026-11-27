/**
 * S29 — the rules card's content: one screen, plain language, every figure read from engine-v2's own constants (so
 * the card can never drift from the rules the server enforces). Pure — no React, no DOM; App.tsx renders it.
 * Words are the ones the game already shows on screen (Buy district, Decline, Develop, Pledge, Liquidate
 * development, Draw emergency credit, End turn, City Pulse, Net worth).
 */
import {
  AUCTION_MIN_BID_MULTIPLIER,
  CITY_PULSE_ROUNDS,
  DEVELOPMENTS_PER_TURN,
  NETWORK_BONUS_MULTIPLIER,
  NETWORK_IDS,
  PAYMENT_CAP_MULTIPLIER,
  PLEDGE_VALUE_MULTIPLIER,
  PULSE_BOOST,
  PULSE_SUPPRESS,
  ROUND_COUNT,
  TRADE_CASH_TIERS,
  passiveYieldFor,
} from '../engine.ts';

export interface RulesSection {
  readonly id: 'turn' | 'networks' | 'trading' | 'auctions' | 'debt' | 'pulse' | 'scoring';
  readonly title: string;
  /** Short paragraphs or list lines, in order. */
  readonly lines: readonly string[];
  /** The one section said to matter most (networks). */
  readonly key?: boolean;
}

interface Fraction {
  readonly numerator: number;
  readonly denominator: number;
}
const C = '₡';
const times = (f: Fraction): string => `×${Number((f.numerator / f.denominator).toFixed(2))}`;
const percent = (f: Fraction): string => `${Math.round((100 * f.numerator) / f.denominator)}%`;
const list = (items: readonly string[], last: 'or' | 'and'): string => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} ${last} ${items[items.length - 1]}`);
const count = (n: number): string => (['no', 'one', 'two', 'three'][n] ?? String(n));

/** The passive yield of a completed network — the same for every network today; a range if that ever changes. */
export function networkYieldText(): string {
  const yields = [...new Set(NETWORK_IDS.map((n) => passiveYieldFor(n)))].sort((a, b) => a - b);
  return yields.length === 1 ? `${C}${yields[0]}` : `${C}${yields[0]}–${C}${yields[yields.length - 1]}`;
}

export function rulesSections(): readonly RulesSection[] {
  const pulseRounds = CITY_PULSE_ROUNDS;
  return [
    {
      id: 'turn',
      title: 'Your turn',
      lines: [
        'Roll the dice and move.',
        'Land on a district nobody owns: Buy district at its price, or Decline it and it goes to auction.',
        `Develop a district you own to raise what others pay when they land on it (${count(DEVELOPMENTS_PER_TURN)} per turn).`,
        'End turn.',
      ],
    },
    {
      id: 'networks',
      title: 'Networks — the main way to win',
      key: true,
      lines: [
        'The 18 districts come in six colours of three. Own all three of a colour to complete its network.',
        `A complete network earns ${times(NETWORK_BONUS_MULTIPLIER)} whenever someone lands on it, and pays you ${networkYieldText()} at the end of every round, whoever lands where.`,
      ],
    },
    {
      id: 'trading',
      title: 'Trading',
      lines: [
        'Propose a trade to anyone at any time — except while an auction is running or someone is paying what they owe.',
        `Each side gives at most one district, with or without cash (${list(TRADE_CASH_TIERS.map((t) => `${C}${t}`), 'or')}). Every trade includes at least one district.`,
      ],
    },
    {
      id: 'auctions',
      title: 'Auctions',
      lines: [`Decline a district and everyone can bid on it at once, starting at ${percent(AUCTION_MIN_BID_MULTIPLIER)} of its price. Bids go up; when the clock runs out, the highest bid wins.`],
    },
    {
      id: 'debt',
      title: 'Paying and debt',
      lines: [
        `Land on someone else’s district and you pay them. No single payment takes more than ${percent(PAYMENT_CAP_MULTIPLIER)} of your cash.`,
        'Cover the rest by selling developments, pledging districts or drawing emergency credit (once a match). Anything still unpaid becomes debt. Nobody is ever knocked out.',
      ],
    },
    {
      id: 'pulse',
      title: 'City Pulse',
      lines: [
        `In rounds ${list(pulseRounds.map(String), 'and')}, one network starts earning more (${times(PULSE_BOOST)}) from landings and one earns less (${times(PULSE_SUPPRESS)}), until the next change. Each change is announced in the top bar a round ahead.`,
      ],
    },
    {
      id: 'scoring',
      title: 'Winning',
      lines: [
        `After ${ROUND_COUNT} rounds, the highest net worth wins.`,
        `Net worth = cash + the price of every district you own (${percent(PLEDGE_VALUE_MULTIPLIER)} while pledged) + what you spent developing − debt.`,
      ],
    },
  ];
}
