/**
 * S13c: a usable trading interface. (1) The viewer's own outstanding offer follows its exact lifecycle (decline,
 * expiry, replacement, match end), so the propose form always returns. (2) tradeInsight gives every trade surface
 * the facts to judge it: district facts, networks one away, what a trade completes for either side, the engine's
 * own validity verdict, expiry wording. (3) The UI wiring — trading in the right-hand action panel, Accept only when
 * the engine would take it, full sides including cash, the pinned activity line, the board ★ — at source level.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { applyCommand, createInitialState, districtsOf, projectForPlayer } from '../src/engine.ts';
import type { Command, GameState, PlayerId, PlayerView } from '../src/engine.ts';
import type { ClientPlayerView, Envelope } from '../src/protocol.ts';
import type { SessionSnapshot } from '../src/net/session.ts';
import { deriveSessionDisplay } from '../src/adapters/sessionDisplay.ts';
import type { BoardOwnershipEntry, SessionDisplay } from '../src/adapters/sessionDisplay.ts';
import { districtFacts, expiryText, networkCompletingDistricts, networksOneAway, proposalBlocker, proposalProblem, proposeAvailability, tradeCompletions } from '../src/adapters/tradeInsight.ts';
import { buildBoardRenderData } from '../src/game/boardData.ts';

const src = resolve(import.meta.dirname, '..', 'src');
const read = (rel: string): string => readFileSync(resolve(src, rel), 'utf8');

function toClientView(view: PlayerView): ClientPlayerView {
  const { rng: _rng, config, ...rest } = view.state;
  void _rng;
  const { seed: _seed, ...safeConfig } = config;
  void _seed;
  return { ...view, state: { ...rest, config: safeConfig } };
}
function displayFor(state: GameState, viewer: PlayerId): SessionDisplay {
  const envelope: Envelope = { playerView: toClientView(projectForPlayer(state, viewer)), presence: { phase: 'playing', creator: viewer, players: {} }, deadline: null };
  const snapshot: SessionSnapshot = { connectionState: 'connected', playerId: viewer, envelope, lastRejected: null };
  return deriveSessionDisplay(snapshot);
}

// --- (1) the lockout fix: the viewer's own offer follows its real lifecycle -------------------------------------

function match() {
  let s = applyCommand(createInitialState({ matchId: 'm', seed: 3, players: [{ id: 'p1', displayName: 'A' }, { id: 'p2', displayName: 'B' }] }), { type: 'START_MATCH', by: 'host' });
  assert.ok(s.ok);
  let state = s.state;
  const me = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const other = state.players.find((p) => p.id !== me)!.id;
  const d = state.board.find((t) => t.kind === 'district')!.index;
  state = { ...state, ownership: { [d]: other }, phase: { kind: 'turn', activePlayer: me, step: { kind: 'actions', developmentsThisTurn: 0 } } };
  const ap = (c: Command): void => {
    s = applyCommand(state, c);
    assert.ok(s.ok, `${c.type}: ${!s.ok ? s.error.message : ''}`);
    state = s.state;
  };
  /** Play every other turn (and our own roll/buy steps) until it is `me`'s action step again. */
  const untilMyActions = (): void => {
    for (let guard = 0; guard < 80; guard++) {
      const p = state.phase;
      if (p.kind === 'turn' && p.activePlayer === me && p.step.kind === 'actions') return;
      if (p.kind === 'auction') {
        for (const id of p.eligible) {
          const r = applyCommand(state, { type: 'PASS_BID', by: id, tileIndex: p.tileIndex });
          if (r.ok) state = r.state;
        }
        ap({ type: 'CLOSE_AUCTION', by: 'host', tileIndex: p.tileIndex }); // S18b: the server closes an auction once everyone is out
        continue;
      }
      assert.equal(p.kind, 'turn', `unexpected phase ${p.kind}`);
      if (p.kind !== 'turn') return;
      const who = p.activePlayer;
      ap(p.step.kind === 'roll' ? { type: 'ADVANCE', by: who } : p.step.kind === 'buy_or_decline' ? { type: 'DECLINE_DISTRICT', by: who, tileIndex: p.step.tileIndex } : { type: 'END_TURN', by: who });
    }
    assert.fail('never got back to my action step');
  };
  const propose = (cash: number): number => {
    ap({ type: 'PROPOSE_TRADE', by: me, counterparty: other, give: { districts: [], cash }, receive: { districts: [d], cash: 0 } });
    return Object.values(state.pendingTrades).find((t) => t.proposer === me)!.id;
  };
  return { me, other, d, ap, untilMyActions, propose, get state() { return state; } };
}

test('S13c lockout: a decline BY THE RECIPIENT clears the proposer\'s outstanding offer', () => {
  const m = match();
  const id = m.propose(125);
  assert.equal(displayFor(m.state, m.me).myPendingTrade?.tradeId, id);
  m.ap({ type: 'CANCEL_TRADE', by: m.other, tradeId: id });
  assert.equal(displayFor(m.state, m.me).myPendingTrade, null);
});

test('S13c lockout: the silent expiry clears it — it survives the proposing turn (flagged) and is gone after the proposer\'s next turn, exactly when the engine drops it', () => {
  const m = match();
  m.propose(250);
  assert.equal(displayFor(m.state, m.me).myPendingTrade?.survivedProposerTurnEnd, undefined, 'still in the proposing turn');
  m.ap({ type: 'END_TURN', by: m.me });
  assert.equal(Object.keys(m.state.pendingTrades).length, 1, 'engine: still pending');
  assert.equal(displayFor(m.state, m.me).myPendingTrade?.survivedProposerTurnEnd, true, 'outlived its first turn');
  // The recipient sees the same flag on its incoming offer.
  assert.equal(displayFor(m.state, m.other).incomingTradeOffers![0]!.survivedProposerTurnEnd, true);
  m.untilMyActions();
  assert.ok(displayFor(m.state, m.me).myPendingTrade, 'still pending during the next turn');
  m.ap({ type: 'END_TURN', by: m.me });
  assert.equal(Object.keys(m.state.pendingTrades).length, 0, 'engine: expired');
  assert.equal(displayFor(m.state, m.me).myPendingTrade, null, 'the client agrees — and the propose form can return');
});

test('S19 lockout: an offer made during ANOTHER player\'s turn is gone at the end of the proposer\'s next turn — the client mirrors the engine\'s flag from the start', () => {
  const m = match();
  m.ap({ type: 'END_TURN', by: m.me }); // the other player's turn begins
  const id = m.propose(125); // off-turn (S19)
  assert.equal(m.state.pendingTrades[m.me]!.survivedProposerTurnEnd, true, 'engine: no proposing turn of mine to survive');
  assert.equal(displayFor(m.state, m.me).myPendingTrade?.tradeId, id);
  assert.equal(displayFor(m.state, m.me).myPendingTrade?.survivedProposerTurnEnd, true, 'the client agrees from the start');
  m.untilMyActions(); // the other player's turn ends — not mine; still pending
  assert.ok(displayFor(m.state, m.me).myPendingTrade, 'still pending through my next turn');
  m.ap({ type: 'END_TURN', by: m.me });
  assert.equal(Object.keys(m.state.pendingTrades).length, 0, 'engine: expired at the end of my next turn');
  assert.equal(displayFor(m.state, m.me).myPendingTrade, null, 'the client agrees');
});

test('S13c lockout: a newer proposal replaces the old one; an accepted trade clears it', () => {
  const m = match();
  m.propose(125);
  const second = m.propose(250);
  assert.equal(displayFor(m.state, m.me).myPendingTrade?.tradeId, second);
  assert.equal(displayFor(m.state, m.me).myPendingTrade?.give.cash, 250);
  m.ap({ type: 'ACCEPT_TRADE', by: m.other, tradeId: second });
  assert.equal(displayFor(m.state, m.me).myPendingTrade, null);
});

test('S13c lockout: MATCH_ENDED voids an outstanding offer', () => {
  const m = match();
  const id = m.propose(125);
  const ended: GameState = { ...m.state, eventLog: [...m.state.eventLog, { seq: m.state.nextSeq, type: 'MATCH_ENDED', winner: m.me, ranking: [] } as unknown as GameState['eventLog'][number]] };
  assert.ok(id);
  assert.equal(displayFor(ended, m.me).myPendingTrade, null);
});

// --- (2) tradeInsight -------------------------------------------------------------------------------------------------

const [living0, living1, living2] = districtsOf('Living');
const [transit0] = districtsOf('Transit');
const own = (owner: PlayerId, level = 0, pledged = false, developmentSpend = 0): BoardOwnershipEntry => ({ owner, developmentLevel: level, completedNetwork: false, pledged, developmentSpend });
const board = createInitialState({ matchId: 'm', seed: 1, players: [{ id: 'p1', displayName: 'A' }, { id: 'p2', displayName: 'B' }] }).board;

test('S13c insight: district facts — name, network, level, price, owner', () => {
  const f = districtFacts(board, { [living0!]: own('p2', 2) }, living0!)!;
  const tile = board[living0!]!;
  assert.ok(tile.kind === 'district');
  assert.deepEqual(f, { tileIndex: living0, name: tile.name, network: 'Living', level: 2, price: tile.price, tier: tile.tier, owner: 'p2', pledged: false, developmentSpend: 0, value: tile.price }); // S26: + tier; S35: + spend, value
  assert.equal(districtFacts(board, {}, 0), null, 'a special tile is not a district');
});

test('S13c insight: "2 of 3" networks name the missing district and its holder; the board marks only completable ones', () => {
  const ownership = { [living0!]: own('p1'), [living1!]: own('p1'), [living2!]: own('p2') };
  assert.deepEqual(networksOneAway(ownership, 'p1'), [{ network: 'Living', owned: [living0, living1], missing: living2, missingOwner: 'p2', completable: true }]);
  assert.deepEqual([...networkCompletingDistricts(ownership, 'p1')], [living2]);
  const unowned = { [living0!]: own('p1'), [living1!]: own('p1') };
  assert.equal(networksOneAway(unowned, 'p1')[0]!.missingOwner, null, 'unowned');
  const pledgedPiece = { [living0!]: own('p1', 0, true), [living1!]: own('p1'), [living2!]: own('p2') };
  assert.equal(networksOneAway(pledgedPiece, 'p1')[0]!.completable, false, 'the engine needs every district unpledged');
  assert.equal(networkCompletingDistricts(pledgedPiece, 'p1').size, 0);
});

test('S13c insight: what a trade completes, for each side, by the engine\'s own rule', () => {
  // p1 owns Living 0, Living 1 and Transit 0; p2 owns Living 2. p1 gives Transit 0 for Living 2 + ₡125 → completes p1's Living.
  const ownership = { [living0!]: own('p1'), [living1!]: own('p1'), [living2!]: own('p2'), [transit0!]: own('p1') };
  const c = tradeCompletions(board, ownership, 'p1', 'p2', { district: transit0!, cash: 0 }, { district: living2!, cash: 125 });
  assert.deepEqual(c, { forProposer: ['Living'], forCounterparty: [] });
  const none = tradeCompletions(board, ownership, 'p1', 'p2', { district: living0!, cash: 0 }, { district: living2!, cash: 0 });
  assert.deepEqual(none.forProposer, [], 'giving away a Living piece to get another does not complete it');
});

test('S13c insight: the engine\'s own verdict — district + cash on either or both sides is valid; cash ↔ cash and unaffordable cash are refused', () => {
  const ownership = { [living0!]: own('p1'), [living2!]: own('p2') };
  const cash = { p1: 1000, p2: 300 };
  assert.equal(proposalProblem(ownership, cash, 'p1', 'p2', { district: living0!, cash: 0 }, { district: living2!, cash: 0 }), null, 'swap');
  assert.equal(proposalProblem(ownership, cash, 'p1', 'p2', { district: living0!, cash: 125 }, { district: living2!, cash: 250 }), null, 'cash on both sides');
  assert.match(proposalProblem(ownership, cash, 'p1', 'p2', { district: null, cash: 125 }, { district: null, cash: 250 }) ?? '', /at least one district/);
  assert.match(proposalProblem(ownership, cash, 'p1', 'p2', { district: living0!, cash: 0 }, { district: living2!, cash: 400 }) ?? '', /cannot afford/);
});

test('S13c insight: expiry wording follows the engine\'s "end of the proposer\'s NEXT turn"', () => {
  assert.equal(expiryText('Bot 1', false, true, false), "Expires at the end of Bot 1's next turn", 'still in the proposing turn');
  assert.equal(expiryText('Bot 1', false, false, true), "Expires at the end of Bot 1's next turn");
  assert.equal(expiryText('Bot 1', false, true, true), 'Expires when Bot 1 ends this turn', 'its last turn');
  assert.equal(expiryText('you', true, true, true), 'Expires when you end this turn');
  assert.equal(expiryText('you', true, true, false), 'Expires at the end of your next turn');
});

test('S13c board: the district that would complete one of the viewer\'s networks is flagged for the ★', () => {
  const s = createInitialState({ matchId: 'm', seed: 1, players: [{ id: 'p1', displayName: 'A' }, { id: 'p2', displayName: 'B' }] });
  const started = applyCommand(s, { type: 'START_MATCH', by: 'host' });
  assert.ok(started.ok);
  const state: GameState = { ...started.state, ownership: { [living0!]: 'p1', [living1!]: 'p1', [living2!]: 'p2' } };
  const tiles = buildBoardRenderData(displayFor(state, 'p1'))!.tiles;
  assert.deepEqual(tiles.filter((t) => t.completesMyNetwork).map((t) => t.tileIndex), [living2]);
  assert.match(read('game/BoardScene.ts'), /if \(tile\.completesMyNetwork\) this\.#buildNetworkCompleterMark\(/);
});

// --- (3) UI wiring ----------------------------------------------------------------------------------------------------

const app = read('App.tsx');
const fn = (name: string): string => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = app.indexOf('\nfunction ', start + 10);
  return app.slice(start, next < 0 ? undefined : next);
};

test('S13c wiring: trading lives in the right-hand action panel, not the left panel', () => {
  assert.ok(!fn('PlayerPanel').includes('Trade'), 'no trade UI in the left panel');
  assert.match(fn('PlayerPanel'), /<NetworkProgress display=\{display\} \/>/);
  const panel = fn('ActionPanel');
  assert.match(panel, /<TradesSection display=\{display\} onCommand=\{onCommand\} \/>/);
  assert.ok(panel.indexOf('<TradesSection') < panel.indexOf('<YieldResultBanner'), 'right under the banner, above everything else');
  assert.match(panel, /\{showTradeForm && <ProposeTradeForm /);
});

test('S19 wiring: Propose whenever the engine allows it (not only the viewer\'s own action step), no offer outstanding; otherwise the reason is shown; the form returns once it clears', () => {
  const panel = fn('ActionPanel');
  assert.match(panel, /const proposeState = proposeAvailability\(\{/);
  assert.match(panel, /const \{ canPropose, blockedReason: proposeBlockedReason \} = proposeControls\(proposeState, display\.gamePhase, landingPending\);/);
  assert.ok(!/const canPropose = yourTurn/.test(panel), 'no longer tied to the viewer\'s own turn');
  assert.match(panel, /\{canPropose && !composing && \(\s*<button[^>]*propose-trade-button/);
  assert.match(panel, /\{proposeBlockedReason && \(\s*<p className="waiting-note trade-unavailable" role="status">/);
  assert.match(panel, /if \(!canPropose\) setComposing\(false\);/);
});

test('S19 availability: any step of any turn; never during an obligation (with the reason the payer needs) or an auction; one offer at a time', () => {
  const base = { gamePhase: 'turn', viewer: 'p1', obligationPayer: null, payerName: null, hasOutstandingOffer: false } as const;
  assert.deepEqual(proposeAvailability(base), { ok: true }, 'another player\'s turn, any step');
  assert.deepEqual(proposeAvailability({ ...base, gamePhase: 'obligation', obligationPayer: 'p1', payerName: "Maya's" }), { ok: false, reason: 'You can trade once your payment is settled' });
  assert.deepEqual(proposeAvailability({ ...base, gamePhase: 'obligation', obligationPayer: 'p2', payerName: "Bot 2's" }), { ok: false, reason: "You can trade once Bot 2's payment is settled" });
  assert.deepEqual(proposeAvailability({ ...base, gamePhase: 'auction' }), { ok: false, reason: 'You can trade once the auction closes' });
  assert.deepEqual(proposeAvailability({ ...base, hasOutstandingOffer: true }), { ok: false, reason: 'One offer at a time — withdraw yours or wait for a reply' });
  assert.deepEqual(proposeAvailability({ ...base, gamePhase: 'ended' }), { ok: false, reason: null });
  assert.deepEqual(proposeAvailability({ ...base, viewer: null }), { ok: false, reason: null });
});

test('S13c wiring: Accept and Decline appear only when the engine would take them — never during an auction or obligation', () => {
  const sec = fn('TradesSection');
  assert.match(sec, /const canAccept = \(tradeId: number\): boolean => legal\.some\(\(c\) => c\.type === 'ACCEPT_TRADE' && c\.tradeId === tradeId\);/);
  const card = fn('IncomingOfferCard');
  assert.match(card, /\{canAccept \|\| canDecline \? \(/, 'no answer buttons at all when the engine would refuse both');
  assert.match(card, /\{canAccept && \(/);
  assert.match(card, /<p className="trade-wait-note">\{waitNote\}<\/p>/);
  assert.match(sec, /'You can answer once the auction closes\.'/);
});

test('S13c wiring: every side shows its district facts AND its cash; offers show what they complete and when they expire', () => {
  const side = fn('TradeSideView');
  assert.match(side, /\{facts && <TradeDistrict facts=\{facts\} \/>\}/);
  assert.match(side, /\{side\.cash > 0 && \(/, 'cash is shown whether or not a district is on the same side');
  // S26: a district card — name, network, development level and value. (S35: the tier word is gone — it crowded the price off the line.)
  const card = fn('TradeDistrict');
  assert.match(card, /\{facts\.name\}/);
  assert.match(card, /\{categoryGlyph\(facts\.network\)\} \{facts\.network\}/);
  // S35: the value shown is the district's net-worth value (price + development spend; half price while pledged), labelled "worth".
  assert.match(card, /<span className="trade-district-level">L\{facts\.level\}<\/span> ·\{' '\}\s*<span className="trade-district-price">\s*<span className="trade-district-worth">worth<\/span> \{CURRENCY_SYMBOL\}\s*\{facts\.value\.toLocaleString\('en-US'\)\}/);
  const offerCard = fn('IncomingOfferCard');
  assert.match(offerCard, /<CompletionTags forYou=\{completions\.forCounterparty\} forThem=\{completions\.forProposer\}/);
  assert.match(offerCard, /expiryText\(proposerName, false, display\.activePlayer === offer\.proposer, offer\.survivedProposerTurnEnd === true\)/);
});

test('S26 wiring: districts are picked as cards; cash is the four legal tiers on either side (never a free amount); the engine\'s verdict still gates Send; completion hints on the cards', () => {
  const form = fn('ProposeTradeForm');
  assert.match(form, /<TradeDistrict key=\{tileIndex\} facts=\{f\} selected=\{chosen === tileIndex\} onSelect=\{\(\) => choose\(chosen === tileIndex \? null : tileIndex\)\}/, 'a card per district; tapping again takes it back');
  assert.match(form, /<CashTiers value=\{giveCash\} onChange=\{setGiveCash\} label="Cash you add" \/>/);
  assert.match(form, /<CashTiers value=\{receiveCash\} onChange=\{setReceiveCash\} label="Cash you ask for" \/>/);
  assert.match(fn('CashTiers'), /\[0, \.\.\.TRADE_CASH_TIERS\]\.map\(/, 'exactly ₡0 and the locked tiers');
  assert.ok(!/type="range"|type="number"|<select/.test(form + fn('CashTiers')), 'no slider, no free amount, no dropdowns');
  assert.match(form, /proposalProblem\(display\.boardOwnership, display\.playerCash, me, counterparty, giveSide, receiveSide\)/, 'the engine\'s verdict gates Send');
  assert.match(form, /const canSubmit = blocker === null && engineProblem === null/);
  assert.match(form, /disabled=\{!canSubmit\}/);
  assert.match(form, /★ completes your/);
});

test('S26 Send reasons: the usual problems in plain language, from the player\'s side; otherwise the engine\'s own reason', () => {
  const base = { hasCounterparty: true, myCash: 1500, theirCash: 300, themName: 'Bot 1', engineProblem: null };
  const none = { district: null, cash: 0 };
  assert.equal(proposalBlocker({ ...base, give: none, receive: none }), 'Choose what you give and what you want');
  assert.equal(proposalBlocker({ ...base, give: none, receive: { district: 5, cash: 0 } }), 'Choose a district or cash to give');
  assert.equal(proposalBlocker({ ...base, give: { district: 3, cash: 0 }, receive: none }), 'Choose what you want from Bot 1');
  assert.equal(proposalBlocker({ ...base, give: { district: null, cash: 125 }, receive: { district: null, cash: 250 } }), 'A trade needs at least one district — cash can’t be swapped for cash');
  assert.equal(proposalBlocker({ ...base, myCash: 100, give: { district: null, cash: 125 }, receive: { district: 5, cash: 0 } }), 'You only have ₡100');
  assert.equal(proposalBlocker({ ...base, give: { district: 3, cash: 0 }, receive: { district: null, cash: 400 } }), 'Bot 1 only has ₡300');
  assert.equal(proposalBlocker({ ...base, engineProblem: 'A pledged district cannot be traded.', give: { district: 3, cash: 0 }, receive: { district: 5, cash: 0 } }), 'A pledged district cannot be traded.');
  assert.equal(proposalBlocker({ ...base, give: { district: 3, cash: 0 }, receive: { district: 5, cash: 125 } }), null, 'legal');
  assert.equal(proposalBlocker({ ...base, hasCounterparty: false, give: none, receive: none }), 'There is no one to trade with');
});

test('S26 layout: the two sides face each other with the proposer on the left — in the form, a received offer and your own offer alike', () => {
  assert.match(fn('TradeColumns'), /<div className="trade-sides">\s*\{left\}\s*<span className="trade-exchange"/);
  assert.match(fn('IncomingOfferCard'), /left=\{<TradeSideView display=\{display\} side=\{offer\.give\} label=\{`\$\{proposerName\} gives`\} party=\{offer\.proposer\} \/>\}/);
  assert.match(fn('TradesSection'), /left=\{<TradeSideView display=\{display\} side=\{mine\.give\} label="You give" party=\{display\.playerId\} \/>\}/);
  const form = fn('ProposeTradeForm');
  assert.ok(form.indexOf('label="You give"') < form.indexOf('label={`${themName} gives`}'), 'you (the proposer) on the left');
  assert.match(fn('TradeSideView'), /style=\{\{ \['--seat-color' as string\]: seatColorHex\(party\) \}\}/, 'each side carries its party\'s seat colour');
  assert.match(read('theme.css'), /\.action-panel > \.trade-form \{\s*flex: 1 1 auto;\s*min-height: 0;\s*\}/, 'the form takes only the height that is left');
  assert.match(read('theme.css'), /\.trade-choices \{[^}]*overflow-y: auto;/, 'its card lists scroll inside it');
});

test('S13c wiring: a live offer is pinned in the activity bar until answered or expired', () => {
  const bar = fn('BottomBar');
  assert.match(bar, /const liveOffers = \(display\.incomingTradeOffers \?\? \[\]\)\.filter\(\(o\) => o\.expiredReason === undefined\);/);
  assert.match(bar, /Trade offer from/);
});

test('S13c layout: trading sits inside the scrolling action panel — the right column keeps its S8/S10 structure', () => {
  assert.match(app, /<div className="right-column">[\s\S]*?<ActionPanel [\s\S]*?<HistoryRail display=\{display\} \/>/);
  const css = read('theme.css');
  assert.match(css, /\n\.app-shell\s*\{[^}]*\n\s*height:\s*100vh;/);
  assert.match(css, /\n\.history-rail\s*\{[^}]*flex:\s*0 0 \d+%;/, 'a fixed share (S15: 28%)');
});
