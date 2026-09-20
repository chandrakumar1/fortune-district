# @fortune-district/engine-v2

**This is the Fortune District v0.2 rules engine, in development.** It implements the locked slices of the new open-ended, bankruptcy-driven direction (docs/GAME_DESIGN_V0.2.md) shipped so far: Phase A, the minimal locked portion of Phase B, and (Phase C) the foundational rescue state plus development liquidation — the first step of the financial rescue sequence, §25.6.

**`@fortune-district/engine` (v0.1) remains frozen and untouched.** This is a new, independent sibling package — engine-v2 does not import from `packages/engine`, is not imported by it, and shares no code with it. The two engines implement two different games (v0.1's fixed-12-round, capped-payment, no-elimination ruleset vs. v0.2's open-ended, uncapped, bankruptcy-real direction) and are kept fully separate on purpose.

## What is implemented

Against docs/GAME_DESIGN_V0.2.md §25.0–§25.5, exactly:

- The locked 24-tile board: 18 districts across six networks (Living, Technology, Culture, Industry, Energy, Transit — three districts each, one Entry/Growth/Premium per network) and six inert special tiles (District Hub, Exchange, Event, Market, Junction, Pulse).
- Deterministic 2d6 movement with 24-tile wraparound, driven by the same counter-based seeded RNG design as `packages/engine` (rewritten independently — see `src/rng.ts`).
- Cash-only district purchase: buy at the fixed tier price, or decline. Purchase is rejected outright if unaffordable — there is no partial purchase, credit, or pledge.
- The income formula exactly as specified: `floor(BaseIncome × DevelopmentMultiplier × NetworkBonusMultiplier × EventModifier)`, with `EventModifier` fixed at 1 (no economic events exist yet). **No payment cap** — a payment is never reduced, capped, or converted to debt.
- Sequential development, Level 0–3, one development action per turn, immediately available after purchase, hard-capped at Level 3.
- Network completion: owning all three districts of a network simultaneously applies +25% income to each of that network's districts, independent of their development levels. A pledged district (state exists; nothing can pledge yet — see below) breaks both its own income and the whole network's bonus.
- **Foundational rescue state** (Phase C1): `PlayerState.active`/`debt` and `GameState.pledged` exist, always at their inert defaults (`true`/`0`/`false`) — nothing can bankrupt, borrow, or pledge yet.
- **Development liquidation** (Phase C2, §25.6 step 2 — the first actual rescue step): when a landing payment exceeds the payer's cash, cash covers as much as it can (never going negative) and the shortfall opens an `'obligation'` phase. The only way out of it, in this slice, is `LIQUIDATE_DEVELOPMENT` — removing one development level from an owned district for a ~50% refund (`DEVELOPMENT_LIQUIDATION_REFUND_RATIO`), repeatable, in whatever order the player chooses, until the obligation is covered.
- All tunable economic numbers (tier prices/incomes, development costs/multipliers, the network bonus, and now the liquidation refund ratio plus the not-yet-used pledge/emergency-credit ratios) live in one place: `src/constants.ts`. Nothing is scattered.

## What is intentionally NOT implemented (yet)

Explicitly out of scope for this slice — not bugs, not oversights:

- **Auctions.** Declining a district currently just leaves it unowned; there is no sealed-bid auction phase. (Planned: Phase D of the audit.)
- **Pledging, pledge recovery, emergency credit, bankruptcy — the rest of the financial rescue sequence (§25.6 steps 3–5, §25.9).** Only step 2 (development liquidation) exists. If a player has nothing left to liquidate and still owes something, the match deterministically stays in the `'obligation'` phase with no legal command — a known, documented boundary of this slice, not a bug. (Planned: Phase C3–C5.)
- **Trading** (§25.7). (Planned: Phase E.)
- **Special tile effects.** District Hub, Exchange, Event, Market, Junction and Pulse exist and are positioned correctly, but landing on one does nothing — no bonus, no cost, no side effect of any kind. Their effects are not yet designed (OQ-30), so nothing is invented here. v0.1's Hub/Pulse-Relay/Audit/Exchange/Windfall behavior does **not** carry over, even where a name is shared or echoed.
- **Economic events** (§13/§27) — `EventModifier` is a fixed 1 in this slice's income formula.
- **Market Pressure** (§27) — no elapsed-time or activity tracking exists.
- **Any match-ending condition.** There is no `'ended'` phase. v0.2's actual end condition (exactly one financially active player remains) depends on bankruptcy, which isn't built yet — so a v0.2 match, as implemented here, simply never ends. This is intentional, not a bug.
- **Net Worth / wealth computation** (§25.10). Not requested for this slice, and it depends on Debt (the emergency-credit ledger), which doesn't exist yet.
- **Old v0.1 mechanics were not ported**, on purpose: Leverage tokens, the fixed 12-round ending, City Pulse's fixed schedule, the 25% payment cap, ordinary debt + interest, v0.1's 2-level upgrade system, and v0.1's category/set-bonus model. None of these are part of v0.2's direction.

## Architecture

Mirrors `packages/engine`'s proven shape (ADR-0001) wherever it fit this scope: a plain, JSON-serializable `GameState`; a `Draft`/copy-on-write reducer (`toDraft`/`fromDraft`/`emit`); a single `applyCommand(state, command): ApplyResult` entry point; `legalCommands`/`whoseDecision` for hosting; `hashState` for determinism checks. Pure and headless — no I/O, no wall clock, no `Math.random()`.
