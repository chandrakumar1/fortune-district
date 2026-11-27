# FORTUNE DISTRICT — Game Design v0.2

**Status:** Direction document. Establishes the new design target; does **not** yet lock exact numbers, formulas, or a full rules spec. Nothing here is implemented.

**Relationship to v0.1:** [GAME_DESIGN_v0.1.md](GAME_DESIGN_v0.1.md) specified a fixed-12-round, Net-Worth-at-the-end prototype. It was fully implemented (pure engine, headless simulator, Colyseus server, a client session layer) and playtested via simulation. That work is **not discarded**. v0.2 changes the *shape* of the match (trading-capable, district/network ownership, pledging, a richer economy) but **retains three of v0.1's founding pillars as explicit, locked product decisions** — a fixed 12-round match, the 25% payment cap, and no player elimination (see the **v0.2 Core Rule Decisions**, at the head of §25) — while keeping the engineering substrate — the pure deterministic engine, the command/event model, the server/client split, the multiplayer session layer — as the foundation to evolve, not a thing to rewrite from scratch. Earlier sections of this document (§2–§5, §24, §27) were drafted before these pillars were restored and describe an open-ended, bankruptcy-driven alternative that was considered and **not adopted**; they are retained as historical design record and marked accordingly, not as current direction. Where this document is silent, v0.1's mechanics are a reference starting point, not a binding rule. v0.1 stays in the repo as the historical record of what shipped; retiring or re-scoping it is an open question (§28).

This document is deliberately incomplete where a number, formula, or exact list would have to be invented rather than derived from a design decision already made. Those gaps are marked **OPEN** and collected in §28, in the same spirit as [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md) tracked v0.1's gaps — nothing here should be implemented as a guess.

---

## 1. Vision

Fortune District is an original, browser-based, online multiplayer economic board game. The core fantasy:

**Move → discover opportunities → buy → develop → trade → take risks → react to the market → survive.**

It draws on the general genre of city-building/economic board games (the kind of game RichUp, Monopoly, and their relatives all belong to) without copying any specific game's board, rules, UI, terminology, artwork, or other expressive content (§21). The target feel is **social, fast, playful, strategic, and visually polished** — a match that plays out on a compact, reactive board with the depth coming from economic decisions (what to buy, develop, trade, and when to take on risk) rather than from rules overhead.

The previous direction (v0.1) proved the substrate works: a deterministic engine, a real Colyseus server, and a client that can hold a live session. v0.2 is about growing the *game* those systems host — into something with real economic tension (liquidity vs. wealth, meaningful bankruptcy, player-driven trading, a reactive market) and a natural, sub-40-minute multiplayer match rather than a fixed-length prototype.

---

## 2. Design pillars

| Pillar | Direction |
|---|---|
| Match ending | **SUPERSEDED — see the v0.2 Core Rule Decisions (§25).** Fixed 12-round match; the match always ends after round 12. (Originally proposed as open-ended in this row and §3; considered and not adopted.) |
| Target duration | ~20–40 minutes naturally, **to be validated by simulation**, not assumed. |
| Players | 2–4 (carried over from v0.1 as a starting assumption; not re-litigated here). |
| Financial depth | Cash and net worth are different axes (§6). Liquidity risk is a real strategic concern, not just a scoreboard number. |
| Bankruptcy | **SUPERSEDED — see the v0.2 Core Rule Decisions (§25).** No elimination: an unresolved obligation becomes persistent debt (§25.6, §25.9), never a removal from play. (Originally proposed as a real elimination outcome in this row and §5; considered and not adopted.) |
| Ownership | District/sector ownership, development, and networks (§8–§10), not Monopoly's color-group/house-hotel vocabulary. |
| Social flow | No "pass the keyboard," no full-screen turn transitions, no giant modals (§14, §19). Turns hand off automatically; the board stays visible and alive. |
| Information | Players see the market conditions and telegraphed major changes that matter for decisions; movement and some events keep genuine uncertainty (§11). |
| Multiplayer-first | Built for real concurrent online play from the start — reusing the authoritative-server, per-client-projection architecture already in place (§16). |
| Originality | An original game in the genre, not a reskin of any specific existing title (§21). |

---

## 3. Match structure

**Status: SUPERSEDED by the v0.2 Core Rule Decisions (§25).** This section proposed an open-ended match; that proposal was considered and **not adopted** — match length is now locked at a fixed 12 rounds (§25, point 1), restoring v0.1's pillar. The content below is retained as historical design record only.

**Old assumption (superseded):** the match was exactly 12 rounds; every player got exactly 12 turns; the match ended on a fixed schedule regardless of economic state (v0.1 §8, `ROUND_COUNT = 12` enforced directly in the engine's `endRound()`).

**New direction:** the match has no fixed length. It ends when exactly one player remains **financially active** — everyone else has gone bankrupt (§5) and left active economic play. Two structural concepts that v0.1 conflated need to be pulled apart:

- **Turn cycling** — whose turn it is, in what order. This can still be organized into "rounds" (one lap of turns) as a *pacing/scheduling* unit — economic events, interest, and similar periodic effects plausibly still tick on a round cadence — but a round boundary no longer has any power to end the match.
- **Match termination** — now purely a function of player economic state (bankruptcy), not of round count.

**OPEN:** what happens if the match is trending unreasonably long (e.g., a stalemate between two very cautious, cash-hoarding players)? A soft or hard safety valve (maximum round count as a last-resort backstop, escalating pressure/costs over time, or something else) is plausible but **not decided**. This must be informed by simulation once a first playable bankruptcy model exists — the same methodology already used for v0.1 (headless bot simulation before locking numbers) applies directly here.

**OPEN:** exact meaning of "financially active" as a per-turn/per-event check — see §5.

---

## 4. Player lifecycle

**Status: SUPERSEDED by the v0.2 Core Rule Decisions (§25).** This section's "Bankrupt / inactive" state and "match ends when one active player remains" step were considered and **not adopted** — there is no elimination; every player remains active through all 12 rounds (§25, point 2). The content below is retained as historical design record only.

A player's lifecycle now has more states than v0.1's binary "seated, playing through round 12, scored at the end":

```
join lobby → seated → ready → [match starts] → active (playing turns)
    → (optional) financially distressed → (optional) bankrupt / inactive
    → match ends when one active player remains → results
```

- **Active**: a normal seated player, taking turns, able to buy/develop/trade/take risks.
- **Financially distressed**: not a new formal state necessarily, but the *condition* that triggers the bankruptcy waterfall (§5) when an obligation exceeds available cash.
- **Bankrupt / inactive**: removed from active economic play (§5). What exactly this means for the player's continued presence in the match (full removal, spectator, some reduced participation) is **OPEN** — see §5 and §28.
- **Disconnected**: orthogonal to the above — a connectivity state, not an economic one. The existing reconnection infrastructure (§17) already separates "connected" from game state cleanly; that separation is a good fit here and should carry forward unchanged.

**OPEN:** can a bankrupt player rejoin/spectate, or are they fully removed from the session? Not decided.

---

## 5. Bankruptcy and financial survival

**Status: SUPERSEDED by the v0.2 Core Rule Decisions (§25).** This section proposed reintroducing bankruptcy/elimination as an intended outcome; that proposal was considered and **not adopted** — Fortune District's no-elimination founding pillar is restored (§25, point 2). An unresolved obligation now becomes persistent debt (§25.6, §25.9) instead of removing the player. The content below is retained as historical design record only.

Bankruptcy must be a *meaningful*, structured event — not simply "debt counts against you at the end" (v0.1's model, which had **no elimination at all**, Q-17). The new direction is an explicit waterfall, evaluated when a player owes an obligation they cannot immediately cover:

1. **Cash first.** Pay what can be paid from available cash.
2. **Liquidate development.** Where appropriate, sell back development on owned districts for cash.
3. **Pledge assets for liquidity.** Properties/assets can be pledged (mortgaged, in spirit — not in v0.1/Monopoly terminology) for cash, short of an outright sale.
4. **Emergency credit.** A limited, expensive last-resort credit facility — distinct from any regular financing mechanic — available only when the earlier steps still fall short.
5. **Bankruptcy.** If the obligation still cannot be met after all of the above, the player becomes bankrupt: they are removed from active economic play.

This sequence is a direction, not a spec: **no formulas, thresholds, liquidation prices, pledge terms, or emergency-credit cost are decided here** (explicit non-goal for this document). What happens to a bankrupt player's remaining assets (returned to an open market, auctioned, transferred to a creditor, some combination) is deferred to "creditor/market rules" to be defined later — **OPEN**.

This replaces v0.1's Q-17 resolution ("none — nobody gets knocked out") outright; elimination is now a first-class, intended outcome of poor financial management, which is the point of the new direction.

**OPEN:** the exact trigger condition ("owes money" — from what kinds of obligations exactly: yield payments, interest, forced costs, auction settlement?).
**OPEN:** liquidation/pledge formulas and emergency-credit cost.
**OPEN:** what "removed from active economic play" means operationally (§4).

---

## 6. Cash vs. wealth

Cash (liquid, spendable now) and net worth/wealth (a broader measure including asset value) are explicitly different axes:

- **High cash, low assets**: liquid but not built up — safe short-term, weak long-term position.
- **Low cash, high assets**: asset-rich but potentially exposed — a large obligation could trigger the bankruptcy waterfall (§5) despite a strong-looking portfolio.

v0.1 already had the seed of this distinction (cash and debt were separate ledgers, and Net Worth was a derived value distinct from cash — see v0.1 §8's formula, and the existing client-side `netWorthParts` adapter which already decomposes net worth into cash/asset/debt components for presentation). That decomposition is a good foundation to build on. What changes conceptually for v0.2: **asset value likely needs to mean something closer to current/liquidation value**, not just "price historically paid" (v0.1's "prices paid + upgrades paid" convention) — because liquidity pressure (§5) needs a real value to liquidate *at*. Whether that's a fixed valuation rule, a market-driven price, or something else is **OPEN** and explicitly not decided here (no formulas per the instructions for this task).

**OPEN:** the precise wealth/net-worth formula for v0.2. v0.1's formula (`cash + prices paid + upgrades paid − debt − credit line`) is a reference, not a commitment.

---

## 7. Board philosophy

Keep the **hex-based board concept**. This already exists in the codebase as a pure, reusable presentation layer: `apps/hotseat/src/ui/board-geometry.ts` maps tile indices onto a flat-top hex ring (radius 4, 24 cells, specials on the six corners) purely as pixel geometry — it does not change what the engine's board *is*. That's a good separation to preserve: the **visual** board can be a hex-tile futuristic tabletop/district layout without the underlying **topology** needing to be a true hex-grid graph. (The current engine board is a simple 24-tile one-directional loop; whether that stays a loop or becomes something more graph-like is a separate, open question — §28 — not something this document decides.)

Concretely:

- Tiles communicate **district identity, ownership, development level, player location, and status** at a glance — not dense financial text. No tiny cram-everything-into-a-hex text blocks.
- Detailed financial/property information (price, yield, upgrade cost, current owner's investment, etc.) lives in a **dedicated information panel**, not on the tile itself.
- The board should read as a **futuristic tabletop city/district map** — distinct sectors, a sense of place — rather than a Monopoly-style bordered square loop.
- The existing visual/UX groundwork ([docs/design/FORTUNE_DISTRICT_VISUAL_UX_SPEC_V1.md](design/FORTUNE_DISTRICT_VISUAL_UX_SPEC_V1.md)) was written for the v0.1 hot-seat prototype under the old rules; it is a useful visual-language reference (hex geometry, theming approach) but its content assumes the old match structure in places and will need a v0.2 pass — **not done as part of this document**.

---

## 8. District/property model

**Superseded by the locked network list in §25.0.** The list below was the provisional starting point when this document was first written; it has since been replaced by six locked networks (Living, Technology, Culture, Industry, Energy, Transit) with an exact board layout. Left in place as a record of the earlier direction, not as a current source of truth.

Replace Monopoly-style category naming with **districts/sectors**. The prompt's provisional sector list:

- Residential
- Technology
- Entertainment
- Industry
- Energy
- Transport
- Finance
- Research

These are **provisional, not final** (explicitly called out as such). For reference, the current engine already models six categories with different names (`Residential, Tech, Leisure, Industry, Energy, Transit` — `packages/engine/src/constants.ts`); the new list overlaps substantially (Leisure→Entertainment, Transit→Transport) but adds two new sectors (Finance, Research) not present today. Whether the final sector count is six or eight, and whether Finance/Research get distinct mechanical identities or are thematic-only initially, is **OPEN**.

---

## 9. Development system

Districts/properties can be developed through a distinct progression, explicitly not Monopoly's houses/hotels:

- **Level 0** — Raw district
- **Level 1** — Infrastructure
- **Level 2** — Commercial
- **Level 3** — Major development

**Refined by §25.4 on the locked board.** The four-level shape below is unchanged; exact costs are now proposed there.

Development affects income/value, and should eventually have a **visible board representation** (the tile should look different at each level — consistent with §16's "board reacts visually" principle). v0.1 already has a structurally similar concept (upgrade levels 0–2, capped, each adding yield) that can likely evolve into this four-level progression rather than being replaced outright. Exact costs/yields per level are **OPEN** — no numbers invented here.

---

## 10. Network bonuses

**Refined by §25.5 (magnitude/mechanic) on the locked network list in §25.0.** The direction below still holds; the specifics are now in §25.

Related districts can form **networks**; owning a complete network provides a bonus — the same underlying idea as v0.1's "category set bonus" (own all three of a category, yield doubles), but explicitly **not presented or named as Monopoly-style color groups**. "Network" (or an equivalent original term) replaces "color group"/"monopoly" language throughout. Exact bonus magnitude and whether networks map 1:1 onto sectors (§8) or are a distinct grouping are **OPEN**.

---

## 11. Auctions

If a player declines an available district, it may enter an auction — carrying forward v0.1's decline→auction trigger. Auctions should be **quick and multiplayer-friendly**. **Superseded in part by §25.8 (S18b):** this section originally kept v0.1's sealed-bid, short-window design (10 s, simultaneous, revealed at resolution) as the starting shape. The auction is now an **open ascending auction**: every bid is public, each must beat the current high bid, a pass drops a player out, and the high bidder wins when the server's resetting clock runs out (8 s from opening, reset to 5 s by every bid). It still uses the engine's existing `auction` phase and a dedicated auction timer separate from the turn timer. §25.8 is the authoritative rule.

---

## 12. Trading

Player-to-player trading is a **major intended feature**, and a genuinely new system — v0.1 had no trading. Potential trade shapes:

- property ↔ property
- property ↔ cash
- property + cash ↔ property
- multiple assets ↔ multiple assets

The eventual UI should make trades fast and understandable — consistent with the broader "no giant modal" UX direction (§19). Per the instructions, **unrestricted complicated contract systems are explicitly out of scope for now**; a first version should likely support simple, symmetric offers rather than open-ended multi-clause contracts. This is exactly the kind of feature the engine's architecture was built to absorb without a rewrite: [ARCHITECTURE.md §7](ARCHITECTURE.md) already reserves the `Command`/`GameEvent`/`phase` unions as extension points for future features including a "deal-making expansion," and [ADR-0002](adr/0002-command-event-model.md)'s command/event model is designed precisely so new commands and events can be added without touching existing ones. Trading should land as new command/event variants, not a parallel system.

**OPEN:** exact trade proposal/acceptance flow, whether trades need mutual confirmation windows, how hidden information (if any) interacts with trade offers.

---

## 13. Economic events

The city economy can change over time — a generalization of v0.1's **City Pulse** system (which already exists: a scheduled, telegraphed, temporary per-category yield modifier, announced one cycle ahead of when it takes effect). Example event types for the new direction (explicitly **not a final list**):

- Technology Boom
- Energy Shortage
- Construction Surge
- Transit Expansion
- Market Crash

**Status: the scheduling question below is now PARTIALLY SUPERSEDED — see the "City Pulse / Economic Events (LOCKED)" subsection at the head of §25.** This paragraph was drafted before that lock; its claim that events "won't be tied to fixed rounds 4/7/10" no longer holds — v0.2 now locks that exact timing again, deliberately, while still differing from v0.1 in target-selection method and effect scope (see the LOCKED subsection for the full distinction).

Events affect sectors (§8) temporarily. Per §11, **major shifts should be telegraphed** — players get some warning before a major change lands, consistent with City Pulse's existing "announced one round ahead" pattern, which is now the locked v0.2 telegraph timing too (one round ahead of each of rounds 4, 7, and 10). Whether events are schedule-driven is no longer open: **resolved — schedule-driven, fixed at rounds 4/7/10.** The illustrative event-catalogue list above (Technology Boom, etc.) is still **not** adopted or rejected by that lock — only timing, the target-selection requirement, magnitude, and effect scope are locked, not a themed event catalogue.

---

## 14. Turn system

Fully online multiplayer — **no pass-the-keyboard, no "I'm ready" screens between turns, no full-screen "next player" cards.** When a turn ends, the next player becomes active automatically; the board stays visible throughout. Current-player status is compact and unobtrusive — the example given is a small inline indicator like:

> **YOUR TURN · 18s**

This is a genuinely new UI requirement (v0.1's implemented prototype is `apps/hotseat`, a deliberately old-school *local* hot-seat design that explicitly does pass a shared "keyboard" between players on one screen — appropriate for its purpose as a one-computer playtest tool, but not a template for the online client). The Colyseus server and client session layer (§16) were built for genuine concurrent multiplayer from the start and need no rework for this — the per-client VIEW/presence/deadline model already supports "it's automatically someone else's turn now" without any pass-device concept baked in anywhere.

---

## 15. Timer/AFK philosophy

The turn timer should be **small and integrated**, not a giant countdown overlay — directly consistent with v0.1's already-implemented approach: the server tracks a 20 s decision deadline and, on expiry, applies a **safe default action** (the move happens anyway; an undecided buy becomes a decline) rather than surfacing any explanatory modal. That mechanism (`TURN_TIMED_OUT`, expressed as an ordinary host command, per [ADR-0004](adr/0004-time-outside-engine.md)) is a strong, reusable precedent for "no giant explanation modal" — it already behaves exactly that way.

What's new: **repeated inactivity needs an AFK system**, which does not exist today. v0.1's fixed 12-round cap put a hard ceiling on how long an abandoned/AFK-heavy match could run; an open-ended match has no such ceiling, so a real AFK detection/consequence system (beyond "the safe default happens once") becomes necessary rather than optional. **OPEN** — not designed here.

**Migration-gate update:** this section's "safe default" principle is now the governing idea behind the engine-v2 **Timeout Policy (LOCKED)** subsection at the head of §25, which locks the exact default command per decision type (never an automatic buy/accept/credit-draw/pledge/liquidation) — see that subsection for the authoritative, engine-v2-specific policy. This section's match-length framing (open-ended) is otherwise superseded by the v0.2 Core Rule Decisions (fixed 12 rounds).

---

## 16. Multiplayer behavior

This is the area with the **most existing, directly reusable infrastructure**, and none of it needs to change for the new game direction:

- **`MatchSession`** (`apps/server/src/match-session.ts`) owns the authoritative `GameState` and is the sole place commands are applied; **`MatchRoom`** is a thin Colyseus adapter around it. This split is engine-agnostic with respect to match length or bankruptcy rules.
- **Per-client `VIEW` envelopes** (`{ playerView, presence, deadline }`), never a shared broadcast Schema (decision D1, [ADR-0005](adr/0005-server-transport-and-sessions.md)) — hidden information (pending trade offers today, visible only to their counterparty) is redacted per recipient by construction. Auction bids are public since S18b (§25.8), so there is nothing to hide there.
- **`packages/protocol`** as the single shared wire-contract source of truth between server and client (Phase 4 Slice 1).
- **The client session layer** (Phase 4 Slice 3: `apps/client/src/net/*` — `ClientSession`, rejoin-token storage, clock-offset/deadline math, join/rejoin orchestration) is entirely game-rule-agnostic; it only understands the wire envelope shape, not what the rules inside it mean.
- **Pure adapters** (Phase 4 Slice 2: `viewToState`, `eventsSince`, `netWorthParts`) are presentation helpers over the existing protocol/engine types; `netWorthParts`' *shape* (decomposing net worth into parts) is directly relevant to §6 even if the underlying formula changes.

All of this remains valid and should not be rewritten. What changes is the **content** flowing through it (new commands, new events, a revised phase machine per §3–§5, §12–§13) — the transport, redaction, and session layers don't need to know or care.

---

## 17. Reconnection/disconnection principles

Also fully reusable as-is: the server's own rejoin-token system (32-byte token issued once in `WELCOME`, `joinById(roomId, { rejoinToken })` to rebind a reserved seat, native SDK reconnection deliberately disabled — [ADR-0005](adr/0005-server-transport-and-sessions.md) decisions 3–6) and the client's mirroring session logic (Phase 4 Slice 3). The existing principle — a disconnected player's seat stays reserved, timers keep running, the match never pauses for a disconnect — is a good fit for the new direction too.

**OPEN (new, not present in v0.1):** how disconnection interacts with the bankruptcy waterfall (§5) — e.g., can a disconnected player still be forced through emergency credit/bankruptcy while absent, the same way they can still be timed out on a turn today? Almost certainly yes, by analogy with the existing "the match never pauses" principle, but not formally decided here.

---

## 18. Player identity

Players may eventually select a **country flag** as a cosmetic visual identity element — cosmetic only, no gameplay effect. Any flag artwork must come from **independently licensed assets**, never copied from another game's flag set (§21). Display names already exist and are already sanitized at the server boundary (trim, strip control characters, length cap — [SERVER_PROTOCOL.md](SERVER_PROTOCOL.md) §2); that mechanism is unaffected by this change and continues to apply.

---

## 19. Visual/UI principles

- No "pass the keyboard" screens, no "I'm ready" screens once in-match, no full-screen "next player" transitions, no giant turn-transition cards (§14).
- Compact, unobtrusive current-turn status (e.g. `YOUR TURN · 18s`, §14–§15).
- Detailed financial/property data in a dedicated panel, not crammed onto board tiles (§7).
- Communicate through **animation and compact notifications**, not large explanatory modal cards (§16 below, §20).
- Visual language must not copy RichUp's (or any specific existing game's) board, UI, iconography, or layout (§21).

---

## 20. Animation principles

The board should visually react to purchases, upgrades, economic events, payments, bankruptcy, and other major state changes — through animation and compact, unobtrusive notifications rather than large explanatory cards. This lines up naturally with an architectural decision already made: [ARCHITECTURE.md §6](ARCHITECTURE.md) specifies that the client's board renderer is driven by the **event stream** (`GameEvent[]`), not by diffing state snapshots — i.e., animation-from-events was always the intended model, not an afterthought. Player pieces/pawns should be distinct per player and animate when moving (§15 of the numbered rules above), rather than teleporting between tiles.

---

## 21. Originality / IP boundaries

Fortune District must be its own game. Learning from genre mechanics and publicly described game concepts is fine; copying is not. Specifically, do **not** copy, and do not import assets from, RichUp's:

- board
- UI
- graphics
- animations
- terminology
- logos
- characters
- written content
- other proprietary assets

This extends v0.1's existing originality requirement (§10 of the v0.1 doc, which named Monopoly and RichUp as structures/naming/conventions not to copy) — v0.2 makes the RichUp boundary explicit and comprehensive rather than a general "don't copy the structure" statement. The distinguishing systems that make Fortune District its own game shift somewhat under v0.2 (open-ended bankruptcy-driven matches, cash/wealth duality, districts/networks/development with original naming, trading, telegraphed economic events) but the underlying principle is unchanged: implementation and presentation must reinforce originality, not drift back toward a familiar template.

---

## 22. Deferred decisions

Explicitly **not** decided by this document (do not implement a guess for any of these):

- Exact bankruptcy waterfall formulas: liquidation values, pledge terms, emergency-credit cost (§5).
- What happens to a bankrupt player's assets afterward — creditor/market rules (§5).
- Whether/how a bankrupt player remains present in the match (spectator, fully removed) (§4).
- The v0.2 net-worth/wealth formula (§6).
- Final sector list and count — six, eight, or something else (§8).
- Development costs/yields per level (§9).
- Network bonus magnitude and grouping (§10).
- Full trade proposal/acceptance flow (§12).
- Economic event catalogue, magnitudes, and scheduling model (§13).
- Safety valve (if any) for excessively long matches (§3).
- AFK detection/consequence system (§15).
- Board topology: whether the underlying tile graph stays a simple one-directional loop or becomes something else (§7).
- Whether "rounds" survive as a pacing unit for events/interest even though they no longer end the match (§3).
- The future of `docs/GAME_DESIGN_v0.1.md` and the `apps/hotseat` prototype under the new direction (superseded outright, kept as a mechanics reference, or partially retired) — not decided here.

---

## 23. Implementation principles

- **Do not rewrite the reusable substrate.** The pure deterministic engine model (ADR-0001), the command/event reducer shape (ADR-0002), time living outside the engine (ADR-0004), and the monorepo boundaries (ADR-0003) all remain the right foundation. New mechanics (bankruptcy, trading, open-ended termination, economic events) should land as new phases/commands/events within the existing `GameState`/`Command`/`GameEvent` unions, per the extension points [ARCHITECTURE.md §7](ARCHITECTURE.md) already reserved — not as a parallel system or a rewrite.
- **The multiplayer/session layer is game-rule-agnostic and stays.** §16–§17 cover this in detail: `MatchSession`/`MatchRoom`, the protocol package, and the client's session layer (Phase 4 Slice 3) don't encode any rule about round count, bankruptcy, or scoring — they carry whatever the engine produces. No changes needed there for this redirection.
- **Simulate before locking numbers.** v0.1's own process already established this discipline (headless-bot experiments before adopting or rejecting a rule change, e.g. the set-bonus experiment recorded in project history). The same applies here: match-length target (§2), bankruptcy thresholds (§5), development/network numbers (§9–§10), and event magnitudes (§13) should all be validated by simulation before being locked, exactly as the instructions for this task require ("must eventually be validated through simulation/playtesting").
- **Engine purity is non-negotiable.** Bankruptcy resolution, trade validation, and economic events must all be deterministic, pure reducer logic — no wall-clock reads, no unseeded randomness — so the existing simulator/replay/determinism-check tooling continues to work unchanged.

---

## 24. Initial Economy & Turn Specification

**These are INITIAL SIMULATION VALUES, not final balance values.** They give the future headless simulator a concrete first hypothesis to run matches against — a starting point for the "simulate before locking numbers" principle in §23, not a locked ruleset. Every number below is expected to move once real match data exists. None of these values are implemented anywhere in the codebase as part of this document.

**Superseded in part by §25.** Once the board and networks were locked, §25 replaced this section's Property economy, Development, Network bonus, Pledging, and Emergency credit numbers with a concrete 18-district table and a full rule set on that exact board. This section's Match, Trading, Auctions, Dice, Economic events, and Balance Validation content is still current; where a number below conflicts with §25, §25 is the newer proposal.

### Match

| Parameter | Initial value |
|---|---|
| Players | 2–4 |
| Board tiles | 24 |
| Property/district tiles | 18 |
| Starting cash | ₡1,500 |
| Movement | 2d6 |
| Target natural match duration | **SUPERSEDED** — see the v0.2 Core Rule Decisions (§25): fixed 12-round match, ~15-minute target duration (restored from v0.1). Originally proposed here as ~20–40 minutes under the now-unadopted open-ended direction. |
| Normal turn timer | 25 seconds |
| Match termination | **SUPERSEDED** — see the v0.2 Core Rule Decisions (§25): fixed at round 12. |
| Winner | **SUPERSEDED** — see the v0.2 Core Rule Decisions (§25): highest net worth at the end of round 12. |

### Property economy

| Tier | Purchase price | Base income |
|---|---|---|
| Entry districts | ~₡100–₡150 | ~₡15–₡25 |
| Growth districts | ~₡200–₡275 | ~₡30–₡45 |
| Premium districts | ~₡325–₡400 | ~₡50–₡70 |

The full 18-property table (exact tile-by-tile assignment, per-sector distribution, precise price/income within each range) is **not** defined here — see OQ-21.

### Development

Three development levels above the base district, with initial cost ranges and income multipliers:

| Level | Name | Cost | Income multiplier |
|---|---|---|---|
| 0 | District | — | 1.0× |
| 1 | Infrastructure | ~₡75–₡100 | 1.5× |
| 2 | Commercial | ~₡150–₡200 | 2.0× |
| 3 | Major Development | ~₡275–₡350 | 3.0× |

### Network bonus

Completing a related district network gives **+25% income** on that network's districts. Not presented or named as a Monopoly-style color group (per §10). Exact network composition (which districts form which network) is **not** finalized — see OQ-12.

### Landing payment

**Status: PARTIALLY SUPERSEDED — see the v0.2 Core Rule Decisions (§25).** The payment formula below is unchanged, but the "no cap" claim was considered and **not adopted**: the 25% payment cap is retained (§25.3). This subsection is kept for the formula composition only; its cap-removal reasoning is historical.

**Initial proposal:** payment for landing on another player's district equals that property's current calculated income (base income × development multiplier × network bonus, and presumably any active economic-event modifier — the exact composition/order of these factors is not yet defined, see OQ-22). **Not adopted: this section originally proposed that payment be uncapped, replacing v0.1's 25% payment cap. The cap is retained instead — see §25.3.** Whatever remains above the cap after a payment opens an obligation, which proceeds through the rescue sequence (below) and now ends in persistent debt rather than bankruptcy (§25, point 4).

### Financial rescue sequence

**Status: step 5 SUPERSEDED — see the v0.2 Core Rule Decisions (§25, point 4).** When a player cannot satisfy an obligation:

1. **Available cash.**
2. **Liquidate development.**
3. **Pledge assets.**
4. **Emergency credit**, if available.
5. **Persistent debt** is recorded for whatever remains unsatisfied — not bankruptcy, never a removal from play. (Originally proposed as bankruptcy in this section and §5; considered and not adopted.)

Steps 1–4 are unchanged from the original proposal; only step 5's outcome differs from what was first drafted here and in §5.

### Bankruptcy

**Status: SUPERSEDED — see the v0.2 Core Rule Decisions (§25, points 2 and 4).** Bankruptcy/elimination was considered and **not adopted**. What was drafted here as "bankruptcy" is now persistent debt: reaching ₡0 cash alone still does not trigger anything (a player can be at ₡0 cash and fine if nothing is currently owed), and an obligation that survives the full rescue sequence is recorded as debt rather than removing the player from play. There is no asset transfer and no removal — every player keeps everything they own and keeps taking turns. See §25.9 for the current rule.

### Pledging

**Initial proposal:**
- A property may be pledged for approximately **50% of its current base value**.
- A pledged property does **not** generate normal income while pledged.
- Exact recovery fee/mechanics (how and at what cost a player un-pledges a property) remain deferred — see OQ-24.

### Emergency credit

**Initial proposal:**
- Maximum emergency credit: **₡500**.
- Repayment obligation: **₡550** (a ~10% cost of borrowing).
- Treated as a limited safety valve, not unlimited borrowing.
- **Usage limit: once per player, per match** (not once per crisis/obligation) — decided and implemented in engine-v2 following a simulation investigation (see §25.6 and OQ-1/OQ-25): under a once-per-crisis reset, a player could redraw the full facility on every separate obligation, and since a single landing payment is always below the credit cap under current constants, this made bankruptcy unreachable in ordinary (non-passive) simulated play.

### Trading

The initial version should support **simple, immediate** trades only:

- property ↔ cash
- property ↔ property
- property + cash ↔ property
- multiple assets ↔ multiple assets

Future/delayed contracts (offers that resolve later, conditional terms, etc.) are explicitly **not** part of this initial version — consistent with §12's "no unrestricted complicated contract systems" boundary.

### Auctions

- Declining to purchase an unowned property may trigger an immediate auction, per §11.
- **Active** players may participate (i.e., bankrupt/inactive players do not bid — a new consideration §11 didn't need to address before bankruptcy existed as a real state).
- Exact bidding rules (opening bid, ascending bidding, eligibility of the decliner, closing) are now defined in §25.8, which supersedes this bullet's earlier "remain deferred" wording (OQ-27). An ascending auction cannot tie, so no tie-break is needed.

### Dice

- Use **2d6** initially, consistent with §2/§3.
- Doubles should **not** automatically grant unlimited extra turns (avoiding Monopoly's classic runaway-turn mechanic).
- **Initial proposal:** doubles grant a small bonus instead of an extra turn. The exact bonus is **not** defined here — see OQ-26.

### Economic events

**Status: PARTIALLY SUPERSEDED — see the "City Pulse / Economic Events (LOCKED)" subsection at the head of §25.** This subsection originally proposed removing v0.1's fixed-round schedule entirely in favor of a dynamic/condition-based model; that proposal was considered and **not adopted** for timing — v0.2 now locks a fixed-round cadence again (rounds 4, 7, 10), deliberately, while still differing from v0.1 in target-selection method (seed-derived, not hardcoded) and effect scope (landing income only, via the existing `EventModifier` slot). The content below is retained for its illustrative event-catalogue discussion only; it is not current guidance on timing.

Example event types (same illustrative, non-final list as §13) — **not adopted or rejected by the LOCKED decision**; this remains a separate, still-open question about thematic variety, not about scheduling:

- Technology Boom
- Energy Shortage
- Construction Surge
- Transit Expansion
- Market Crash

Major events must be **telegraphed** before taking effect (per §11, §13) — now locked as exactly one round ahead of each of rounds 4, 7, and 10. Event magnitudes are now locked too (×1.5 boost / ×0.6 suppress). See the LOCKED subsection for the full specification; what remains open here is only the thematic event catalogue above and any expansion beyond the locked landing-income scope (OQ-15, revised).

### Wealth model

The old v0.1 conceptual net-worth formula ("purchase price + upgrade cost," §6/§22) is replaced by this initial conceptual model:

```
Net Worth = Cash + Current Asset Value + Development Value − Debt
```

This is an **initial conceptual model requiring simulation/design refinement**, not a locked formula. In particular, what "Current Asset Value" means operationally (paid price, a market-driven current price, a depreciation/appreciation rule, or something else) is still open — see OQ-8 and OQ-28.

### Balance validation

The numbers above are **hypotheses, not conclusions.** None of them should be treated as correct until measured. Once a simulator exists for the v0.2 rules (not built as part of this document), it should measure at least:

- average match duration
- bankruptcy timing (how early/late in a match bankruptcies typically occur)
- cash distribution across players over time
- property ownership distribution
- income distribution
- trade frequency
- auction frequency
- emergency-credit usage
- runaway-leader frequency (one player pulling irrecoverably ahead too early)
- comeback potential (can a financially distressed player recover?)
- games ending too quickly
- games lasting too long

Concrete definitions/thresholds for several of these (what counts as "runaway," "too quick," "too long," "comeback") are not yet defined — see OQ-29.

**Scope note (restated from the task instructions):** this section is a numeric hypothesis for future simulation only. It does not change `packages/engine/src/constants.ts` or any other gameplay code, does not rename the engine's existing categories, and does not remove or modify v0.1 or its implementation. No simulator changes are implemented as part of this document.

---

## 25. Property Ownership & Development Rules (Canonical)

**Status:** this section is the canonical, detailed rule set for property ownership, income, development, network completion, pledging/liquidation, trading, auctions, and bankruptcy, written against the **locked** v0.2 board and network layout below. It supersedes §8–§10 and the property/development/network/pledging/credit entries of §24 wherever this section is more specific; those earlier sections remain valid for the broader direction they describe. Every rule below is tagged **LOCKED** (a structural/mechanical decision made now) or **PROPOSED** (a concrete simulation-candidate number, expected to move once a simulator exists for these rules — none exists yet). Nothing in this section is implemented.

### v0.2 Core Rule Decisions (LOCKED — Founding Pillars Restored)

**Status: LOCKED product decisions**, made after reviewing the open-ended/bankruptcy-driven direction originally proposed in §2–§5, §24, and the Market-Pressure safety valve in §27. These decisions **restore three of Fortune District's original founding pillars** rather than introducing new implementation details — they are stated explicitly here so no reader mistakes them for an accidental reversion. They supersede every conflicting statement elsewhere in this document; conflicting sections are marked "Status: SUPERSEDED" (or "MOOT") and retained only as historical design record.

1. **Match length: fixed 12 rounds.** The match always ends after round 12, regardless of any player's financial state. This restores v0.1's match-length pillar and the ~15-minute target duration. Supersedes §2's "Match ending" pillar, §3 in full, and §24's Match table ("Target natural match duration," "Match termination," "Winner" rows).
2. **No player elimination.** A player is never removed from the match, never becomes a spectator, and is never skipped in turn rotation, regardless of financial state. Every seated player plays all 12 rounds. This restores the "no player elimination" and "no downtime" founding pillars. Supersedes §2's "Bankruptcy" pillar, §4's "Bankrupt / inactive" lifecycle state, §5 in full, and the original §25.9 (rewritten below).
3. **Payment cap: 25% of current cash, retained.** A landing payment is capped at 25% of the payer's current cash; the remainder opens an obligation handled by the existing rescue sequence (§25.6). This restores v0.1's payment cap. Supersedes §24's "Landing payment" section and §25.3's original "No cap" paragraph (rewritten below).
4. **Persistent debt replaces bankruptcy as the rescue sequence's final step.** If an obligation still cannot be satisfied after cash, development liquidation, pledging, and emergency credit (§25.6 steps 1–4) are all exhausted, the unpaid remainder is recorded as persistent debt on the player and play continues — never a removal, never a terminal state. Debt is never discharged by this mechanism; it is a standing liability for the rest of the match. Supersedes §25.6 step 5 and the original §25.9 (rewritten below).
5. **Debt does not compound.** Persistent debt (point 4) is flat, non-interest-bearing. v0.1's 10%-per-round compounding debt interest is **not** reintroduced at this time — the persistent-debt model is being balanced on its own first, before adding a compounding variable. This is a deliberate sequencing decision, not a final ruling on whether debt should ever compound.
6. **Final net-worth scoring occurs at the end of round 12.** When round 12 ends, every player's net worth is computed using the existing §25.10 formula (unchanged by this decision — Current Asset Value, Development Value, and Debt all still apply, with Debt now meaning the full persistent-debt balance from point 4, not only an emergency-credit balance). The player with the highest net worth wins; ties resolve deterministically. This replaces the "last financially active player remaining" win condition described in §2–§4, §24, and the original §25.9.

**What is not decided here:** City Pulse / Economic Events' timing, target-selection requirement, effect scope, and magnitudes, Leverage's full mechanics, Passive Network Yield's basis/timing, and server-side Timeout Policy are now locked separately, immediately below (**City Pulse / Economic Events (LOCKED)**, **Leverage (LOCKED)**, **Passive Network Yield (LOCKED)**, **Timeout Policy (LOCKED)**); City Pulse's Pulse-tile behavior, Pulse Relay, and any scope beyond landing income remain open, and Leverage's interaction with a possible Pulse Relay remains open too — see each subsection's own "what remains unresolved" notes and §28. The exact round-progression pacing mechanics (whether "rounds" host periodic effects, OQ-2) are also unaffected and remain open.

**Migration-gate update (engine-v2 cutover product decisions):** City Pulse and Leverage are **retained product features — neither is removed**. City Pulse is to be **ported directly to engine-v2** (its absence from engine-v2 today is an incomplete migration, not a design change — see the City Pulse / Economic Events (LOCKED) subsection's status line below). Leverage ships as **v1.1, required before public launch** — a sequencing decision, not a removal (see the Leverage (LOCKED) subsection's status line below). The bounded-trade cash tiers and district list prices below are now LOCKED, not PROPOSED (§25.1, §25.7, §25.12, §25.13) — the price *numbers* (₡125/₡250/₡375) are unchanged from the prior proposal, while the bounded-trade cash tiers are revised to ₡0/₡125/₡250/₡400 (§25.7).

---

### City Pulse / Economic Events (LOCKED)

**Status: LOCKED product decisions**, made after a dedicated City Pulse / Economic Events design-options review. This subsection is the canonical v0.2 specification for City Pulse / Economic Events, superseding conflicting statements in §13 and §24's "Economic events" subsection (both marked "Status: SUPERSEDED/PARTIALLY SUPERSEDED" where they conflict) and resolving part of OQ-15. **Implemented in engine-v2 (S27b).** See "Implementation (S27b)" at the end of this subsection for how each point is realised; the points themselves are unchanged except point 3's stale wording (corrected below).

**RETAINED AND PORTED TO ENGINE-V2 — migration-gate decision.** City Pulse is **not legacy UI and is not removed from the product.** Its current absence from `packages/engine-v2` reflects an incomplete migration, not a design decision to drop it. This entire subsection (points 1–12 below, and the "what remains explicitly unresolved" list) is the authoritative design to port — unchanged, not a new variant — when City Pulse is implemented in engine-v2.

**Important distinction — this is not a restoration of v0.1 City Pulse.** v0.2 reintroduces a *fixed timing cadence* (rounds 4, 7, 10 — the same round numbers v0.1 used), but the system differs from v0.1 in every other respect: event targets are seed-derived rather than hand-authored/hardcoded; the effect scope is explicitly confined to landing income through the existing `EventModifier` slot, not woven through a separate yield formula; Pulse Relay is not restored; the "Pulse" special tile's behavior is not restored or newly defined; and no other v0.1 City Pulse mechanic carries over merely because the round numbers match. Future readers should not treat this subsection as "copy City Pulse from v0.1" — only the timing cadence is a deliberate callback; everything else here is a new, narrower v0.2 design.

1. **Event count / timing — LOCKED.** Exactly 3 economic events occur during a 12-round match, activating at round 4, round 7, and round 10. Timing is deterministic and fixed — not condition-based, not probabilistic.
2. **Telegraphing — LOCKED.** Each upcoming event is revealed exactly one round before it activates: the round-4 event is revealed at round 3, the round-7 event at round 6, the round-10 event at round 9. No additional information rule (partial reveals, magnitude-only or target-only disclosure, etc.) is defined beyond this.
3. **Event target selection — LOCKED (revised S27b).** Each event targets **two different networks: one boosted and one suppressed** (point 5's magnitudes). *Corrects* this point's earlier "each event targets one category/network", which was stale wording, not the design. **Selection rule (owner decision, S27b):** a network may not appear, in either role, in the event immediately following one it appeared in; repeats across a wider gap are allowed (boosted at round 4 and suppressed at round 10 is a deliberate arc). Target selection is deterministic and seed-derived, using the engine's existing server-authoritative seeded RNG — the same discipline already used for dice rolls and seat shuffling. No client-side randomness, no `Math.random()`, and no second randomness system are permitted.
4. **Effect scope — LOCKED.** City Pulse modifies **landing income only**, through the existing `EventModifier` slot in §25.3's income formula. It does **not** modify: purchase prices, auction bids, auction eligibility, development costs, trades, pledge values, emergency credit, debt directly, or the final net-worth formula directly.
5. **Event magnitudes — LOCKED as the initial v0.2 values.** Boosted category/network: ×1.5 income. Suppressed category/network: ×0.6 income — the same magnitudes v0.1 used. No additional modifier levels and no randomized magnitudes are defined.
6. **Active event model — LOCKED.** Exactly one City Pulse event is active at a time; events do not stack. Each new scheduled event replaces the previous one: the round-4 event replaces nothing (the match's first event); the round-7 event replaces the round-4 event; the round-10 event replaces the round-7 event and remains active for the rest of the match (through round 12) unless the match ends first.
7. **Event duration — LOCKED.** An event remains active until the next scheduled event replaces it, or the match ends. No condition-based expiration exists.
8. **Payment cap interaction — LOCKED.** City Pulse does not bypass, alter, or duplicate the existing 25% payment cap (§25.3; v0.2 Core Rule Decisions point 3, above). The flow is: raw landing income → `EventModifier` → resulting income amount → the existing 25% cap → the existing rescue/liquidation/pledge/emergency-credit flow → persistent debt if still unresolved. City Pulse introduces no second payment-cap rule.
9. **Rescue / debt interaction — LOCKED (none).** City Pulse has no special rescue or debt rules. A boosted landing that produces a larger obligation, or a suppressed landing that produces a smaller one, both follow the normal v0.2 payment/rescue/debt system unchanged. City Pulse does not forgive debt, create debt directly, or modify emergency credit, liquidation, pledging, debt interest (there is none — point 5 of the v0.2 Core Rule Decisions), or debt persistence.
10. **Pledged districts — LOCKED (no exception needed).** No special Pulse exception exists for pledged districts. A pledged district already produces zero landing income (§25.6) regardless of development or network status; `EventModifier` does not create income where the base income is already zero.
11. **Final scoring — LOCKED (indirect only).** City Pulse does not directly modify the final net-worth formula (§25.10) — no `EventModifier` term is added to `netWorthFor`. Its effect on final net worth is indirect only: City Pulse changes landing income during the match → which changes accumulated cash/property outcomes → which the normal round-12 net-worth calculation (v0.2 Core Rule Decisions point 6) then reflects, the same way it already reflects any other income.
12. **Determinism — LOCKED.** City Pulse must remain compatible with the engine's deterministic, server-authoritative architecture (ADR-0001). Any randomized event-target selection must use the existing seeded RNG; the same initial match seed and command sequence must always produce the same City Pulse sequence. No nondeterministic behavior is introduced.

**Implementation (S27b, engine-v2).**
- **State:** `GameState.cityPulse = { active, next }` — the active event and the telegraphed next one (each `{ round, boosted, suppressed }`). It never holds an event before it is telegraphed.
- **Events:** `CITY_PULSE_TELEGRAPHED` (at the boundary into rounds 3, 6, 9) and `CITY_PULSE_ACTIVATED` (into rounds 4, 7, 10, naming the event it replaces).
- **Timing:** the round boundary's documented City Pulse step (`endRound`, after passive yield).
- **Drawn at telegraph time,** never at match start, so no future event is ever in state or in a player view — nothing to redact.
- **RNG:** the match's own seeded generator, drawing from a reserved counter range far above anything the dice and the seat shuffle use. The main counter is never advanced by a Pulse draw, so every dice sequence is byte-identical to the engine before City Pulse (verified over 900 matches).
- **Income:** `EventModifier` in `incomeFor` (×3/2, ×3/5 or ×1 as exact fractions), joining the formula's single round-down. `resolveLanding` then applies the 25% cap and the rescue sequence to that amount (points 8–9). Passive network yield, net worth, purchases, auctions, development costs and trades do not read it (points 4 and 11).
- **The Pulse tile stays inert** in gameplay: no reroll and no new rule (see the unresolved list below).

**What remains explicitly unresolved — do not treat any of the following as decided by this subsection:**

- The exact mechanical behavior of the "Pulse" special tile (board position 18) — it may remain inert; see OQ-30, unchanged by this lock.
- Whether a Pulse Relay / reroll mechanic returns in any form.
- Leverage's full mechanics are now locked separately — see the **Leverage (LOCKED)** subsection immediately below; this City Pulse lock itself still does not touch or decide Leverage.
- Any future interaction between Leverage and a possible Pulse Relay — still unresolved even after the Leverage lock below, since that lock deliberately does not address Pulse Relay.
- Any future expansion of Economic Events beyond the landing-income-only scope locked in point 4 above — the illustrative "Technology Boom"/"Market Crash"-style event catalogue (§13, §24) is neither adopted nor rejected by this lock; only the timing/target/magnitude/scope mechanics above are locked, not a themed event catalogue.

---

### Leverage (LOCKED)

**Status: LOCKED product decisions**, made after a dedicated Leverage design-options review (building on a read-only audit of v0.1's Leverage system and four candidate v0.2 models it produced). This subsection is the canonical v0.2 specification for Leverage, resolving the "Leverage tokens remain... an open follow-up design question" statement previously in the v0.2 Core Rule Decisions above and in OQ-40. It does **not** implement anything — `packages/engine-v2` has no Leverage code today (no token field, no spend command, no Force-Auction origin, no Direct-Claim command); this is a design lock, not a code change.

**RETAINED AS A COMMITTED PRODUCT FEATURE — V1.1, REQUIRED BEFORE PUBLIC LAUNCH.** Leverage is **not removed.** This subsection (Model B, points 1–12 below) is the authoritative, locked design. It ships in **v1.1**, and v1.1 **must ship before public launch** — this is a sequencing decision only, not a product-scope removal. Do not redesign Leverage and do not implement it as part of the current engine-v2 migration pass; implement it as its own v1.1 slice, against this exact specification.

**Purpose.** Leverage is a catch-up mechanic for players currently behind in net worth. It provides a persistent strategic resource — a spendable token — rather than free money. It does not create cash, does not alter the existing unified debt system, and does not interact with the existing emergency-credit/rescue system.

1. **Grant timing — LOCKED.** Leverage grants occur at the round-start boundary for rounds 2 through 12. Round 1 grants nothing. At the applicable round boundary, the order is: (0) Passive Network Yield (see the Passive Network Yield (LOCKED) subsection below — paid at `ROUND_ENDED`, i.e. immediately before this same boundary's round-start processing begins) — (1) interest accrual — v0.2 has no compounding interest (v0.2 Core Rule Decisions, point 5), so this step is a placeholder matching v0.1's structural position, not a reintroduction of interest — (2) Leverage eligibility/grants, (3) City Pulse telegraphing/application, per the City Pulse / Economic Events (LOCKED) specification above. This ordering is explicit and locked; it does not alter any City Pulse rule, and it matches the ordering already implemented in `turn.ts`'s `endRound` for the one piece (Passive Network Yield) that exists in code today.
2. **Eligibility — LOCKED.** Every player tied for the lowest net worth at that round-start boundary receives one Leverage token. This is **not** limited to a single lowest-net-worth player — if multiple players are tied for lowest, all of them qualify. No tie-breaker is introduced.
3. **Token cap — LOCKED.** Each player may hold at most 3 Leverage tokens. A qualifying player already holding 3 receives no additional token for that grant — silently, no error, no special event beyond the absence of a grant. Tokens persist until spent or until the match ends.
4. **Two uses, no more — LOCKED.** A player may spend one Leverage token for exactly one of two powers: Force Auction, or Direct Claim. No third option exists.
5. **Force Auction — LOCKED.** The player may force an unowned property into auction. The property must be unowned; the token is consumed when the power is legally invoked; the existing auction machinery (§25.8 — ascending since S18b) is reused — this is an alternative trigger for that same auction, not a new auction type. No new bid rules, reserve rules, auction timing, or settlement rules are introduced here beyond what §25.8 already specifies.
6. **Direct Claim — LOCKED.** The player may spend one Leverage token to claim one unowned property at its listed tier price, without needing to be positioned on that property. The property must be unowned; the player must be able to pay the listed price under the normal purchase/payment rules (§25.2); the price is paid from available cash; the property becomes owned by that player at Level 0, exactly as an ordinary purchase; the token is consumed. Direct Claim does **not** create free money, debt, emergency credit, or any payment-cap bypass; it does not allow claiming an already-owned property; it does not require the player to be on that tile. It is a deliberate cash-for-position tradeoff — converting a scarce token and the player's own cash into board position.
7. **No Leverage credit line — LOCKED.** v0.1's ₵200 interest-free Credit Line is **not** carried into v0.2. There is no separate Leverage credit ledger and no second debt-like resource. Leverage does not create cash and does not alter the existing unified `debt` system (§25.6, §25.9, §25.10).
8. **Payment-cap interaction — LOCKED (none).** Leverage does not bypass the locked 25% payment cap (§25.3; v0.2 Core Rule Decisions, point 3). Direct Claim is a normal property purchase at list price, subject to the player's available cash and the normal purchase rules — it is never a landing payment, so the cap's trigger condition never applies to it in the first place. No special Leverage payment mechanism exists.
9. **Emergency-credit interaction — LOCKED (none).** Leverage has no special interaction with emergency credit. Holding or spending a Leverage token does not reset `emergencyCreditUsedThisMatch`, grant an additional emergency-credit draw, modify emergency-credit limits or costs, or change rescue ordering (§25.6). The existing v2 emergency-credit rules remain fully authoritative and untouched.
10. **Round-12 behavior — LOCKED.** Round 12 follows the same eligibility rule as any other round 2–12: a qualifying player may receive a token at the round-12 grant point, subject to the 3-token cap. Held tokens remain usable for the remainder of the match, including during round 12 itself, subject to normal legality (e.g., still within the player's own `'actions'` step). No new Leverage grants occur after the round-12 grant point, because the match ends at the end of round 12 (v0.2 Core Rule Decisions, point 1). Unused tokens have no direct value in final scoring.
11. **Determinism — LOCKED.** Leverage grants and eligibility are fully deterministic, computed from existing state (net worth) alone. No `Math.random()`, no nondeterministic selection, and no random tie-break among tied lowest-net-worth players — every tied qualifying player receives the grant (point 2).
12. **Final scoring — LOCKED (indirect only).** Leverage tokens themselves have zero direct value in final scoring. The locked final net-worth formula (§25.10, v0.2 Core Rule Decisions point 6) is unchanged by Leverage: `Cash + Current Asset Value + Development Value − Debt`. Any effect Leverage has on final net worth is indirect, through the ordinary cash/property/development/debt consequences of however a player chose to spend (or not spend) their tokens.

**Scope — what this lock does NOT do:** Leverage remains a catch-up mechanic only. This lock does not add, and explicitly leaves unresolved (unless already specified elsewhere in this document): any Pulse Relay interaction or Leverage × Pulse Relay rules (OQ-39, OQ-40 remain open on this point specifically — only the general "Leverage is unresolved" framing is closed by this lock, not Pulse Relay's own fate or its interaction with Leverage); special Leverage income modifiers; special Leverage development rules; special Leverage debt rules beyond what point 7 above already forecloses; special Leverage scoring beyond point 12; and any additional Leverage powers beyond Force Auction and Direct Claim.

---

### Passive Network Yield (LOCKED)

**Status: LOCKED, RETAINED.** Already implemented in `packages/engine-v2` (`src/passive.ts`, `PASSIVE_NETWORK_YIELD_MULTIPLIER` in `src/constants.ts`); this subsection records that implementation as the canonical design, closing a documentation gap — this mechanic was built but never written into this document until now. Nothing here changes the implemented behavior.

1. **Eligibility — LOCKED.** A player qualifies for a network's passive yield only while they own all three of that network's districts simultaneously (§25.5) **and** none of the three is currently pledged (§25.6). Losing full ownership or having any member pledged suspends the yield for that network, exactly as it suspends the +25% landing-income network bonus.
2. **Basis — LOCKED.** The yield is 25% of the network's **combined base income** — the sum of the three member districts' `TIER_BASE_INCOME` values (§25.1: ₡20 + ₡40 + ₡65 = ₡125 for every network, by the same by-construction symmetry noted in §25.1), floored. It is **not** based on list price, current/developed income, or the +25% network bonus. Under the current locked §25.1 values, this is floor(₡125 × 0.25) = **₡31** per qualifying network, per round.
3. **Independent of development — LOCKED.** The yield amount does not change if a network's members are developed — it is computed from base income only, never from a developed district's actual current income.
4. **Timing — LOCKED.** Paid at `ROUND_ENDED`, once per qualifying network per round, before any round-start processing of the next round — immediately before the ordering described in the Leverage (LOCKED) subsection's point 1 above (i.e., Passive Network Yield → interest-accrual placeholder → Leverage grants → City Pulse telegraph/apply).
5. **Payment mechanics — LOCKED.** Paid directly as income with no payer — it never engages the 25% payment cap (§25.3), never opens an obligation, and never triggers the rescue sequence or emergency credit.
6. **Not a new mechanic — LOCKED.** No new income category, modifier slot, or interaction with City Pulse's `EventModifier` is introduced; Passive Network Yield and landing income are two separate, independently-computed income sources that happen to share the same network-completion eligibility test (§25.5).

---

### Timeout Policy (LOCKED)

**Status: LOCKED product decision.** Resolves how a server hosting engine-v2 must behave when a player does not act within their decision window. This is a **behavioral policy**, locked now; the exact v2 command-dispatch mechanics (how the server detects expiry and which internal function submits the resulting command) are an implementation detail to be chosen later, not decided by this subsection.

**Governing principle — LOCKED.** A timeout may cost the player an opportunity (a missed purchase, a missed bid, a missed trade), but must **never** force the player into an economically binding choice they did not affirmatively make.

On expiry, the server must submit exactly the following default, and no other:

| Decision pending at timeout | Default submitted |
|---|---|
| Unowned-district buy/decline decision | `DECLINE_DISTRICT` (routes to the normal auction, §25.8) |
| Auction bid decision | Nothing is submitted for the player: a player who doesn't act simply doesn't raise. When the auction clock runs out, the server closes the auction with the host-only `CLOSE_AUCTION`, and the high bidder wins at the bid they placed themselves (§25.8, S18b). This revises the earlier `PASS_BID` default: an ascending auction has no per-player response to default, and the only bid that binds anyone is one they affirmatively placed. |
| Active turn, no other pending decision | `END_TURN` |
| A pending trade offer received (this player is the counterparty) | Decline/cancel the offer — **never** accept it |

**Never-automatic list — LOCKED.** A timeout must never, under any circumstance, result in the server submitting: `BUY_DISTRICT`, `ACCEPT_TRADE`, `DRAW_EMERGENCY_CREDIT`, `PLEDGE_DISTRICT`, or `LIQUIDATE_DEVELOPMENT` on the player's behalf, and must never cause an obligation/debt-rescue decision to be made for the player. Every one of these is an affirmative, economically consequential choice that only the player themselves may make; a timeout is never read as consent to any of them.

**Scope note:** this subsection locks *policy*, not code. `apps/server`'s current `MatchSession` timer mechanism (`TURN_TIMED_OUT`/`CLOSE_AUCTION` as host commands, per [ADR-0004](adr/0004-time-outside-engine.md)) is a v0.1-specific implementation of an older, different default policy (v0.1: an undecided buy becomes a decline, consistent with this lock's unowned-district row, but v0.1 has no trading/pledging/emergency-credit concepts for the rest of this table to apply to) and is not itself what this subsection locks — see §15 for that existing mechanism's description. engine-v2 has no `TURN_TIMED_OUT` command; a server hosting engine-v2 must instead choose, at timeout, whichever of the defaults above applies and submit that specific legal command directly. Since S18b, engine-v2 does have a host-only `CLOSE_AUCTION`, which the server's auction clock submits (§25.8); it is not a default made on any player's behalf.

---

### 25.0 Locked board and networks

**LOCKED.**

```
 0 District Hub (special)      12 Skyline   (Living, Growth)
 1 Haven     (Living, Entry)   13 Studio    (Culture, Growth)
 2 Data      (Technology, Entry) 14 Works   (Industry, Growth)
 3 Arcade    (Culture, Entry)  15 Junction (special)
 4 Exchange (special)          16 Grid      (Energy, Growth)
 5 Foundry   (Industry, Entry) 17 Terminal  (Transit, Growth)
 6 Robotics  (Technology, Growth) 18 Pulse  (special)
 7 Event (special)             19 Arena     (Culture, Premium)
 8 Solar     (Energy, Entry)   20 Logistics (Industry, Premium)
 9 Metro     (Transit, Entry)  21 Reactor   (Energy, Premium)
10 Cloud     (Technology, Premium) 22 Express (Transit, Premium)
11 Market (special)            23 Riverside (Living, Premium)
```

Six networks, three districts each: **Living** (Haven, Skyline, Riverside), **Technology** (Data, Robotics, Cloud), **Culture** (Arcade, Studio, Arena), **Industry** (Foundry, Works, Logistics), **Energy** (Solar, Grid, Reactor), **Transit** (Metro, Terminal, Express). This list is now **locked** and supersedes the provisional 8-sector list in §8 and the illustrative grouping referenced in §10 — those sections' *direction* (districts/networks, not Monopoly color groups) still holds; their specific example lists are superseded by this one. The six special tiles (District Hub, Exchange, Event, Market, Junction, Pulse) are locked by name and position; **their individual effects are not defined by this section** — see OQ-30.

### 25.1 Property value structure

**LOCKED mechanic, LOCKED numbers — migration gate.** The price/income numbers below were PROPOSED when this section was first written and are now **LOCKED as the authoritative v1/v2 district list prices**, confirmed unchanged by the engine-v2 migration-gate decision pass (they match `packages/engine-v2/src/constants.ts`'s already-implemented `TIER_PRICE`/`TIER_BASE_INCOME` exactly). This is the only price ladder; the historical v0.1 ladder (₵100/₵180/₵260, `packages/engine/src/constants.ts`, [GAME_DESIGN_v0.1.md](GAME_DESIGN_v0.1.md) §4.2) is **not** authoritative for v2 and is retained only as v0.1's own historical record.

Each network contains **exactly one Entry, one Growth, and one Premium district** — assigned by sorting each network's three districts in board order and taking the first as Entry, the second as Growth, the third as Premium (mechanical, not hand-picked — see the table above; every network happens to satisfy this cleanly under the locked layout). The result:

| Tier | Purchase price | Base income | Price : income |
|---|---|---|---|
| Entry | ₡125 | ₡20 | ~16.0% |
| Growth | ₡250 | ₡40 | ~16.0% |
| Premium | ₡375 | ₡65 | ~17.3% |

**Why this distribution:** every network's total purchase cost (₡125+₡250+₡375 = **₡750**) and total base income (₡20+₡40+₡65 = **₡125**) are **identical across all six networks by construction**. No network is cheaper, richer, or a stronger completion target than any other purely from its price tier — the only way one network can end up "better" is through board position (which player reaches it, and when) or play, not through baked-in economics. Six networks × ₡750 = **₡4,500** total board investment against ₡1,500 starting cash per player: unreachable by one player alone, under-subscribed relative to a 2-player cash pool (₡3,000), roughly matched at 3 players (₡4,500), and fully competed-for at 4 players (₡6,000) — the map stays contested and only partially owned in smaller games, which is the intended feel (not everything gets snapped up), and becomes a genuine race in full 4-player games.

**Known asymmetry (not fixed by price):** Technology's three districts (Data 2, Robotics 6, Cloud 10) fall close together early on the board, so a player who completes one full lap can realistically own and complete Technology sooner than any other network. Since price/income are symmetric, this is a *timing* advantage, not a *value* advantage — but timing matters in an open-ended match (income received over more turns compounds). This is flagged for simulation rather than "fixed" by breaking the price symmetry — see OQ-31.

### 25.2 Purchase rule

**LOCKED.**

- Landing on an **unowned** district offers an immediate buy/decline decision, at the district's fixed tier price (no negotiation, no bidding at this stage) — before any other action that turn (consistent with the existing ROLL→MOVE→LAND→DECISION turn shape, §17 above).
- A player may purchase only if their current cash ≥ the price. (Purchasing is never done on credit, pledge, or partial payment — keeps the purchase step simple and keeps "how much can I actually afford right now" a real, visible decision.)
- **Decline** (explicit, or because the player cannot afford it) sends the district to an immediate auction (§25.8). This applies equally whether the player *chooses* not to buy or *cannot* buy — there is no separate "can't afford it" outcome; both funnel into the same auction path.

### 25.3 Income / payment rule

**LOCKED formula shape; PROPOSED constants inside it.**

When a player lands on another player's district, the owner receives:

```
Payment = floor( BaseIncome × DevelopmentMultiplier × NetworkBonusMultiplier × EventModifier )
```

- `BaseIncome` — the district's tier income (§25.1 table).
- `DevelopmentMultiplier` — 1.0 / 1.5× / 2.0× / 3.0× for Level 0–3 (§25.4). **PROPOSED.**
- `NetworkBonusMultiplier` — 1.25× if the owner currently holds the district's whole network intact (§25.5), else 1.0×. **PROPOSED magnitude, LOCKED mechanic.**
- `EventModifier` — City Pulse's effect on that district's network: 1.0× when no event is active, 1.5× when boosted, 0.6× when suppressed. **LOCKED** — see the "City Pulse / Economic Events (LOCKED)" subsection at the head of §25 for the full timing/target/duration specification; this term's magnitude and activation timing are no longer open (OQ-15, revised), though the exact seed-derived target-selection algorithm and any thematic event catalogue remain unspecified.
- All amounts round down to the nearest whole ₡ (carried forward from v0.1's global rounding convention — simple, avoids fractional currency). **LOCKED.**

**25% payment cap, retained.** **LOCKED — restored founding pillar; see the v0.2 Core Rule Decisions above.** The payment computed above is capped at 25% of the payer's current cash: `paid = min(Payment, floor(payerCash × 0.25))`. Any amount above the cap opens an obligation, handled by the financial rescue sequence (§25.6), which now ends in persistent debt rather than bankruptcy (§25 Core Rule Decisions, point 4) if every rescue step is exhausted. This supersedes the cap-removal proposal originally drafted in this section and in §24's "Landing payment" — that proposal was considered and not adopted.

### 25.4 Development system

**LOCKED structure; PROPOSED costs.**

| Level | Name | Cost (cumulative step) | Income multiplier |
|---|---|---|---|
| 0 | District | — | 1.0× |
| 1 | Infrastructure | ₡90 | 1.5× |
| 2 | Commercial | ₡175 | 2.0× |
| 3 | Major Development | ₡300 | 3.0× |

- **Sequential. LOCKED.** A district must pass through Level 1 → 2 → 3 in order; a level cannot be skipped or bought out of order.
- **Immediate development. LOCKED.** A player may develop a district the instant they own it — no cooldown or waiting period — subject to the one-development-action-per-turn limit below.
- **One development action per turn. LOCKED.** A player may raise exactly one district they own by exactly one level per turn (any owned district, their choice) — carried forward from v0.1's "one upgrade per turn" shape. This keeps a turn boundable within the 25 s timer and is the primary rate-limit on how fast any one player's economy can compound.
- **Network completion does not require equal development. LOCKED.** The +25% network bonus (§25.5) depends only on owning all three districts of a network, not on their development levels. Development and the network bonus are independent, both multiplicative in the income formula (§25.3) — this keeps the rule simple (no bookkeeping of "matching" development levels) rather than adding a requirement purely because traditional games have one.
- **Development can be liquidated. LOCKED mechanic, PROPOSED rate.** See §25.6 — liquidating a level returns ~50% of that level's cost as cash and drops the district one level.
- **Anti-runaway design (LOCKED, by construction, not a separate rule):**
  1. **Hard cap at Level 3** — no unlimited stacking on any one district.
  2. **One development action per turn** — rate-limits how fast a single player's whole portfolio can compound, regardless of cash on hand.
  3. **The network bonus is local, not global.** Completing all six networks gives six independent +25% bonuses, each applying only to its own three districts' income — never a portfolio-wide multiplier. There is no reward for owning everything beyond the sum of its parts.
  4. **The rescue sequence claws back over-leveraged development first** (§25.6) — a player who develops aggressively without keeping cash reserves is the first to have that development stripped back under pressure, which is a natural brake on reckless overbuilding rather than an arbitrary rule against it.

### 25.5 Network completion

**LOCKED mechanic; PROPOSED magnitude.**

- **Requirement:** own all three districts of a network **at the same time**. **LOCKED.**
- **Bonus:** +25% income (×1.25) on each of that network's three districts, per §25.3. **PROPOSED.**
- **Pledged districts break completion. LOCKED.** If any one district in an otherwise-complete network is currently pledged (§25.6), the network bonus is suspended for all three — not just the pledged one — until it is recovered. Ownership alone isn't enough once the market has a claim on part of the network; this also closes an obvious abuse (pledge your weakest network member for cash while still collecting the completion bonus on the other two).
- **No other strategic benefit beyond income, at this time.** LOCKED as "not adding more" rather than left ambiguous — resisting the urge to stack on a second bonus type purely because it would be possible. Whether a completed network should ever do something beyond boost its own income is an open question, not a locked "no forever" — see OQ-32.

### 25.6 Pledging / liquidation (financial rescue sequence)

**LOCKED order (restated from §5/§24); PROPOSED rates.**

The order is fixed: **cash → liquidate development → pledge assets → emergency credit → persistent debt.** **(Restored founding pillar — see the v0.2 Core Rule Decisions above; this final step was originally "bankruptcy" in this section's first draft.)** It resolves **atomically**, in full, at the moment an obligation is created — never spread across turns — which is what keeps a rescue (or a debt recording) from becoming a long, awkward, multi-turn spectacle. **LOCKED.**

1. **Cash.** Pay as much of the obligation as current cash covers.
2. **Liquidate development.** The player chooses which of their own developed districts to liquidate from, and in what order — a real decision, not an automatic algorithm. Each liquidation step removes exactly the district's *top* level (Major → Commercial → Infrastructure → District) and returns **~50% of that level's cost** as cash. **PROPOSED rate.** Repeats across the player's holdings, in whatever order they choose, until the obligation is covered or all development everywhere is gone.
3. **Pledge assets.** If development liquidation alone isn't enough, the player pledges whole districts (their choice, which ones) for **~50% of the district's fixed tier price** (§25.1) — *not* a fluctuating "current value," to keep this deterministic and non-exploitable (§25.10). **PROPOSED rate.** Pledging a district that still holds development auto-liquidates that development first, at the same rate, so no district is ever pledged while still "developed" — this avoids an ambiguous half-state. A pledged district produces **no income** (LOCKED, restated from §24) and breaks its network's completion bonus (§25.5).
4. **Emergency credit.** If pledging everything still isn't enough, a limited facility: **max ₡500 drawn, ₡550 owed** (a ~10% cost of liquidity). **PROPOSED**, restated from §24. **Usage limit: once per player, per match, not once per crisis/obligation** — decided following a simulation investigation (OQ-1) and implemented in engine-v2 (`PlayerState.emergencyCreditUsedThisMatch`, seeded into each new obligation's own `emergencyCreditUsed`): a once-per-crisis reset allowed the facility to be redrawn on every separate obligation, and because the maximum possible single landing payment is always below the credit cap under current constants, this made bankruptcy unreachable in ordinary (non-passive) simulated play — see OQ-25.
5. **Persistent debt.** If the obligation still isn't covered after all four steps, the remainder is recorded as debt on the player (§25.9) — never bankruptcy, never a removal from play.

**Recovering a pledge:** during the player's own action window, with sufficient cash, a player may recover a pledged district by paying back **110% of the amount they received when pledging it** (mirroring the ~10% liquidity-cost theme already set by emergency credit). **PROPOSED.** A recovered district returns at Level 0 (its development was already liquidated when it was pledged) and immediately resumes normal income and network eligibility.

### 25.7 Trading

**LOCKED shapes and restrictions — revised, migration gate.** This section's earlier draft (property ↔ cash, property ↔ property, property + cash ↔ property, multiple assets ↔ multiple assets, with no fixed cash amounts) is **superseded** by the bounded design below, which matches what is already implemented in `packages/engine-v2` (`validateTradeOffer`, `src/trade.ts`) except for the cash-tier amounts, which this pass revises — see the cash-tier bullet below.

- **Trade shapes — LOCKED, revised (S13b).** Each side of a trade is **at most one district, optionally with a fixed cash tier alongside it**, or a fixed cash tier alone; every trade involves at least one district (never cash ↔ cash). So: one district ↔ one district; one district ↔ one district plus a cash tier (on either side — the balanced swap); one district ↔ a cash tier; a cash tier ↔ one district. A district plus a cash tier on *both* sides is also valid (owner decision, S13b). **No bundles** (never more than one district per side) and **no arbitrary cash amount** — any cash in a trade, alone or beside a district, must be exactly one of the fixed tiers below. *Supersedes* this bullet's earlier "exactly three shapes … no mixed district+cash on one side" wording: that restriction made a balanced swap of unequal districts impossible, and the owner's locked intent is one district each side with an optional cash tier on one side. This also supersedes the old "multiple assets ↔ multiple assets" shape above, which is not adopted.
- **Cash tiers — LOCKED, revised.** The fixed cash tiers a trade's cash side may use are exactly **₡0, ₡125, ₡250, ₡400**. This supersedes the prior ladder (which reused the district list prices ₡125/₡250/₡375 verbatim, still the value of `TRADE_CASH_TIERS` in the currently-shipped `packages/engine-v2/src/constants.ts` as of this writing). **₡400 is the top cash tier and is not a district price** — do not reinterpret it as, or reconcile it against, §25.1/§25.12's ₡375 Premium list price; the two numbers are deliberately different and serve different purposes. (Implementation note, not decided here: a ₡0 cash tier is new relative to the shipped engine's current validation, which treats a zero-cash side as "no cash, one district" rather than as a selectable tier; reconciling that distinction is an implementation detail for whoever builds this, not a design question.)
- **Developed districts are tradeable** and carry their current development level (and development spend) to the new owner, unchanged — trading never resets development. **LOCKED** — this keeps trades strategically meaningful (you're trading real invested value, not just a bare tile). Matches the currently-shipped engine-v2 behavior.
- **Pledged districts are not tradeable** while pledged — they must be recovered first (§25.6). **LOCKED** — trading a district the market has a claim on would be ambiguous and easy to abuse. Matches the currently-shipped engine-v2 behavior.
- **At most one pending offer per proposer, mutual confirmation required.** **LOCKED.** A proposer may have at most one pending offer outstanding at a time (proposing again replaces it); only the counterparty's explicit acceptance resolves it — nothing more elaborate. Existing pending-trade visibility (recipient-only), expiry (survives the proposing turn, expires at the end of the proposer's next turn, void at round 12), and re-validation-at-acceptance rules, as already implemented, remain authoritative and are unchanged by this pass.
- **When a trade may be proposed — LOCKED, revised (S19, owner decision).**
  - **What changed:** any player may propose a trade at any time during a turn: on their own turn or another player's, at any step (before the roll, at buy-or-decline, or in the action step).
    - Before S19, only the active player could propose, and only in their own action step, after that turn's landing payment.
    - Accepting and declining were already allowed at any time during a turn. They are unchanged.
  - **The guard that is kept:** no one may propose while a landing payment is still being settled (the obligation phase, §25.6), nor during an auction (§25.8). The payer cannot propose, and no one can propose to the payer either.
    - **Why:** otherwise a player facing a ₡300 payment could sell a district to an ally for almost nothing just before the rescue sequence reaches it, and dodge the payment. Trades only ever happen once no payment is unresolved.
    - Accepting is also impossible during an obligation or an auction, as before, so an offer made earlier cannot be used to the same end.
    - Persistent debt (§25.9) is a recorded balance, not a payment being settled, and does not block trading.
  - **Unchanged:**
    - one pending outgoing offer per proposer (a new proposal replaces it);
    - the bounded trade shapes and cash tiers above;
    - re-validation at acceptance;
    - expiry: an offer expires at the end of the proposer's next turn. An offer made during another player's turn therefore lasts until the end of the proposer's upcoming turn.
  - **Bot pacing:** each bot proposes at most once per round, keeping the S16 negotiation and no-repeat rules, so several bots can never flood a human with offers.
- **Not addressed here:** collusive "trades" used purely to funnel cash between allied players (e.g., a token property for a wildly inflated cash sum). No restriction is proposed — flagged as an open question rather than over-engineered now — see OQ-33.

### 25.8 Auctions

**LOCKED mechanic, revised (S18b, owner decision): an open ascending auction. PROPOSED timing (set by the owner in S18b) and opening-bid number (S18c).**

**Supersedes the sealed-bid rule.** This section's earlier text specified an *immediate sealed-bid auction* — simultaneous hidden bids, revealed together at resolution, a 10-second window, minimum bid = half list price — inherited from v0.1. That rule is **superseded** by the ascending auction below. **Why:** a sealed auction gives players nothing to react to. Nobody sees a price, a rival or a clock moving, so most auctions passed with no bids at all (around 70% in the owner's play; 45% in a 1,000-match simulation of four strong bots) and resolved without anyone noticing. In an open ascending auction everyone sees the current bid and who holds it, the clock resets with every bid, and each player decides in the moment whether to raise or drop out. Auctions are meant to feel tense, and the price is discovered in the open instead of guessed blind.

- **Trigger.** Declining an available district (§25.2) triggers an **immediate auction** for it, reusing the engine's `auction` phase (§11). **LOCKED**, unchanged.
- **Ascending, open bidding.** **LOCKED, revised (S18b).**
  - The **first bid must be at least the opening bid**. Every later bid must **beat the current high bid**, by at least ₡1.
  - Players may **bid again** as the price climbs.
  - **Every bid is public:** all players see the current high bid, who holds it, and every player's latest bid. There is no longer any hidden bid information to redact.
  - The player holding the high bid cannot raise their own bid. They wait to be outbid or to win.
  - Because every bid must beat the last, **two bids can never tie**. The sealed auction's tie-break no longer arises.
- **Dropping out.** A player may **pass**, which drops them out of this auction for good: they cannot bid in it again. **LOCKED (S18b).**
- **Closing.** **LOCKED (S18b).** The auction closes when its clock runs out with no new bid, or as soon as nobody except the high bidder can still act (everyone else has dropped out). The **high bidder wins** at their bid.
  - The engine never closes an auction by itself. The server's clock closes it with the host-only `CLOSE_AUCTION` command, which keeps wall-clock time outside the engine, as with every other timer.
- **Who can bid:** any currently **active** player, **including the player who declined**. **LOCKED**, unchanged.
- **Bid ceiling: a bid can never exceed the bidder's current cash.** **LOCKED**, unchanged. This is still the full answer to how auctions interact with bankruptcy: they don't, by construction. Winning a self-capped bid can never create an obligation the winner can't already cover, so an auction win never triggers the rescue sequence.
- **The winner pays immediately**, in full, to the bank, when the auction closes. **LOCKED**, unchanged.
- **Clock and opening bid.** **PROPOSED (S18b clock, S18c opening).** Each is a simulation-candidate starting point and may move.
  - The clock is **8 seconds from the auction opening**, **reset to 5 seconds by every new bid**.
  - The opening bid is **50% of the district's list price**: ₡62 / ₡125 / ₡187 for the ₡125 / ₡250 / ₡375 tiers, rounded down.
  - *Revised in S18c:* S18b raised the opening to 75%. Measured over 1,000 simulated matches of four strong bots, 50% beat 75% on every measure: zero-bid auctions 39.2% vs 59.0%, districts unowned at match end 3.94 vs 5.21, networks completed per match 2.50 vs 1.95. A high opening prices bidders out before bidding starts. The open, ascending bidding still lets the price climb towards a district's value.
- **No bids:** the district remains unowned. **LOCKED**, unchanged.

### 25.9 Persistent debt (no elimination)

**LOCKED — restored founding pillar; see the v0.2 Core Rule Decisions above.** This section originally specified a bankruptcy/elimination outcome (reflected in earlier drafts of §2–§5 and §24); that proposal was considered and **not adopted**. The rule below is the current direction.

- **Exact condition:** a player incurs persistent debt when a real financial obligation (a capped landing payment, per §25.3 — auctions can't create one, per §25.8) remains unsatisfied after the full rescue sequence (§25.6) has been exhausted: cash, then development liquidation, then pledging, then emergency credit, all applied and still insufficient. Reaching ₡0 cash on its own is not this condition — it only matters if an actual obligation is still outstanding once every rescue step has run. **LOCKED.**
- **Properties and developments:** entirely unaffected. The player keeps every district they own, outright or pledged, exactly as they stood before the obligation. Nothing is seized, auctioned, or transferred as a consequence of unresolved debt. **LOCKED.**
- **Cash and debt:** the unsatisfied remainder is added to the player's debt balance (§25.10). Debt is never discharged by this mechanism — it persists for the rest of the match and is subtracted from the player's net worth (§25.10) at the end. Per the v0.2 Core Rule Decisions (point 5), this debt is **flat and non-compounding** — v0.1's 10%-per-round interest is not reintroduced at this time. **LOCKED.**
- **The player keeps playing normally.** No observer state, no removal from active economic play, no change to turn rotation or seat status — a player with outstanding debt rolls, moves, buys, develops, and trades exactly like any other player for the rest of the match. **LOCKED.**
- **Downtime is bounded by design:** the rescue sequence resolves atomically, in full, at the moment the obligation is created — never spread across turns — so there is no slow-motion resolution and no multi-turn limbo, exactly as originally intended, just without the bankruptcy outcome at the end of it. **LOCKED.**
- **Match end:** the match ends after round 12 (§25 Core Rule Decisions, point 1), not when any player's debt reaches a threshold. Final net worth (§25.10), including each player's full accumulated debt, is calculated for every player at that point (§25 Core Rule Decisions, point 6).

### 25.10 Wealth / net worth

**LOCKED definition of each term; the formula's numeric behavior is verified below, not proposed as a new number.**

```
Net Worth = Cash + Current Asset Value + Development Value − Debt
```

- **Cash** — unchanged, the player's liquid ₡ on hand.
- **Current Asset Value** — the sum, over every district the player owns **outright** (not pledged), of that district's **fixed tier list price** (§25.1) — never the price actually paid to acquire it. **LOCKED.** Using the fixed tier price instead of "price paid" closes the most obvious exploit: two players trading (or auctioning) a district back and forth at an inflated price to inflate net worth accomplishes nothing, because valuation ignores acquisition price entirely. A **pledged** district contributes only its **pledge value** (~50% of tier price, §25.6) instead of the full price, reflecting the market's claim on it.
- **Development Value** — the sum of the cumulative ₡ actually invested and still standing on each district (i.e., for a Level 2 district, the Level 1 + Level 2 costs) — directly analogous to v0.1's "upgrades paid," carried forward. **LOCKED.**
- **Debt** — the player's full persistent-debt balance (§25.9): the sum of every unresolved obligation remainder recorded over the match, including both capped-payment shortfalls and any emergency-credit cost. **LOCKED simplification, revised:** v0.2 has **one** debt-like ledger, not two — v0.1's separate "ordinary interest-bearing debt" concept does not survive into v0.2 (debt here is flat and non-compounding, per the v0.2 Core Rule Decisions, point 5). This supersedes an earlier draft of this bullet, which described debt as only the emergency-credit balance — that was accurate before the payment cap (§25.3) and persistent-debt rule (§25.9) were restored; debt can now also originate directly from a capped landing payment, not only from an emergency-credit draw.

**Non-exploitability check (worked, not proposed):** pledging a district for cash is **net-worth-neutral at the moment it happens** — cash rises by ~50% of the district's price while Current Asset Value falls from 100% to the same ~50% pledge value, a wash. Recovering it later costs a little net worth (paying back 110% of the pledge while asset value only rises back to 100%, a net loss of ~12.5% of the pledge amount) — which is exactly the intended "recovery has a real cost" behavior, not a bug. This arithmetic is what makes the 50%-pledge / 110%-recovery pairing more than an arbitrary pair of numbers — see §25.6.

### 25.11 Balance / simulation targets

**All PROPOSED — illustrative target bands for a simulator that does not exist yet, not commitments.** None of these are measured; nothing here is implemented.

| Metric | Proposed target (to validate, not enforce) |
|---|---|
| Average property acquisition | Each active player owns roughly 3–5 districts by the match's rough midpoint in a 4-player game. |
| Property ownership distribution | No single player holds the majority of the 18 districts for an extended stretch before differentiation is earned through play, not just turn order. |
| Development frequency | Most active players attempt at least one development action within their first 5–8 turns. |
| Income distribution | The gap between the highest- and lowest-earning active player stays bounded through roughly the first third of a match — a rough early-game floor against snowballing. |
| Trade frequency | At least some trades occur in a typical 3–4 player match (confirms the feature gets used); no upper bound proposed beyond "not degenerate trade-spam." |
| Auction frequency | Roughly 15–30% of the 18 districts go to auction rather than direct purchase, on average. |
| Debt-onset timing | **Revised — no elimination (§25.9).** First instance of a player incurring persistent debt typically not before roughly the first quarter of the 12-round match — avoids an immediate, decision-less financial crisis. |
| Comeback potential | A player at the bottom of net worth at the match's rough one-third mark still finishes 1st or 2nd at a non-trivial rate (illustrative: >10–15%). |
| Runaway-leader frequency | The player leading at the match's halfway point does not win at a near-certain rate (illustrative ceiling: ~60–70%). |
| Emergency-credit usage | A meaningful minority of players (illustrative: 20–40%) draw on it at least once per match — signals it's a real safety valve, neither unused nor overused. |
| Excessively short matches | Illustrative guardrail: well under 5% of matches finish before ~15 minutes. |
| Excessively long matches | Illustrative guardrail: well under 10% of matches run past ~60 minutes. |

### 25.12 The 18-property economic table

**LOCKED numbers on a LOCKED board/network layout** — confirmed unchanged by the engine-v2 migration-gate decision pass (§25.1).

| # | District | Network | Tier | Price | Base income |
|---|---|---|---|---|---|
| 1 | Haven | Living | Entry | ₡125 | ₡20 |
| 2 | Data | Technology | Entry | ₡125 | ₡20 |
| 3 | Arcade | Culture | Entry | ₡125 | ₡20 |
| 5 | Foundry | Industry | Entry | ₡125 | ₡20 |
| 6 | Robotics | Technology | Growth | ₡250 | ₡40 |
| 8 | Solar | Energy | Entry | ₡125 | ₡20 |
| 9 | Metro | Transit | Entry | ₡125 | ₡20 |
| 10 | Cloud | Technology | Premium | ₡375 | ₡65 |
| 12 | Skyline | Living | Growth | ₡250 | ₡40 |
| 13 | Studio | Culture | Growth | ₡250 | ₡40 |
| 14 | Works | Industry | Growth | ₡250 | ₡40 |
| 16 | Grid | Energy | Growth | ₡250 | ₡40 |
| 17 | Terminal | Transit | Growth | ₡250 | ₡40 |
| 19 | Arena | Culture | Premium | ₡375 | ₡65 |
| 20 | Logistics | Industry | Premium | ₡375 | ₡65 |
| 21 | Reactor | Energy | Premium | ₡375 | ₡65 |
| 22 | Express | Transit | Premium | ₡375 | ₡65 |
| 23 | Riverside | Living | Premium | ₡375 | ₡65 |

Tiles 0, 4, 7, 11, 15, 18 are the six specials (District Hub, Exchange, Event, Market, Junction, Pulse) — not districts, no price/income, effects not defined here (OQ-30).

### 25.13 Locked vs. proposed — summary

| Locked now (mechanic/structure) | Proposed (simulation-candidate numbers) |
|---|---|
| Board order, network membership, tier-by-index assignment, **exact tier prices/incomes: ₡125/₡20, ₡250/₡40, ₡375/₡65** (§25.0–25.1, §25.12 — migration-gate: moved from Proposed to Locked) | — |
| Purchase is cash-only, decline → auction (§25.2) | — |
| Income formula shape; 25% payment cap retained (§25.3, restored founding pillar) | Development multipliers 1.5×/2.0×/3.0×; network bonus 1.25×; event modifier (magnitude TBD) |
| 4 sequential development levels; immediate development; one action/turn; network bonus independent of development level; anti-runaway design (§25.4) | Development costs ₡90/₡175/₡300 |
| Network completion requires full simultaneous ownership; pledging breaks it; no other benefit for now (§25.5) | +25% bonus magnitude |
| Rescue-sequence order; atomic resolution; player chooses liquidation order; pledge breaks income/network; auto-liquidate development on pledge (§25.6) | ~50% development-liquidation rate; ~50% pledge value; 110% recovery cost; ₡500/₡550 emergency credit |
| Bounded trade shapes — at most one district per side, optionally with a cash tier beside it (S13b; no bundles, no arbitrary cash); **cash tiers ₡0/₡125/₡250/₡400**; developed districts tradeable; pledged districts not tradeable; one pending offer per proposer, mutual confirmation (§25.7 — migration-gate: cash tiers revised and locked) | — |
| Open ascending auction (S18b): public bids, each beats the high bid, a pass drops out, the high bidder wins when the clock runs out; decliner may bid; bid ≤ cash; winner pays immediately; no bids → unowned (§25.8) | 8 s clock, reset to 5 s by each bid; opening bid = half list price (S18c) |
| No elimination; unresolved obligations become persistent, non-compounding debt; player keeps all assets and keeps playing; atomic resolution (§25.9, restored founding pillar) | — |
| Net-worth term definitions (Cash / Current Asset Value / Development Value / Debt), fixed-tier-price valuation, pledge devaluation (§25.10) | — (verified non-exploitable by construction, not a number to tune) |
| City Pulse / Economic Events: timing, telegraph, two targets per event (boosted + suppressed) with no immediate repeat, effect scope, magnitudes (head of §25) — **implemented in engine-v2 (S27b)** | Thematic event catalogue; target-selection algorithm |
| Leverage: Model B, grant/eligibility/cap rules, Force Auction, Direct Claim, no credit line, no payment-cap bypass (head of §25) — **RETAINED, ships as v1.1, required before public launch** | — |
| Passive Network Yield: eligibility, basis (25% of combined base income), timing at `ROUND_ENDED` (head of §25) — **RETAINED, already implemented** | — |
| Timeout Policy: safe-default command per decision type, never-automatic list (head of §25) | Exact server-side expiry-detection mechanics |
| — | All §25.11 balance targets |

---

## 26. Balance / Simulation Findings

**Status:** analytical, not tool-observed. No v0.2 simulator exists — the repository's `packages/simulator` and `packages/engine` are entirely v0.1-specific (12-round match, 25% cap, old Net Worth formula) and were not modified or used to produce numbers here. Everything below is a hand-worked analysis: real math where the locked rules/known probabilities allow it (2d6 movement, the exact §25 formulas), explicitly labeled assumptions where they don't, and explicit **[UNKNOWN]** flags where nothing short of real playtesting or a real simulator would answer the question honestly. **This section records findings only — it changes no LOCKED rule and re-proposes no §25 number as final.** All §25 values remain PROPOSED.

**Note (added with the v0.2 Core Rule Decisions, §25):** this analysis predates the restoration of the 25% payment cap, the fixed 12-round match, and no-elimination/persistent-debt. Findings that depend specifically on the no-cap or bankruptcy-driven model (e.g. references to "bankruptcy," the OQ-23 risk analysis, the open-ended match-length discussion) describe a direction that was considered and **not adopted**, and should be read as historical analysis, not current guidance. Findings about development ROI, network/development mechanics, and auction incentives (items 1–3 and 6 below) do not depend on those three decisions and remain relevant. This section has not been re-run against the locked model.

**Executive conclusion: NEEDS MINOR TUNING** (describes the economic model only, not the game as a whole). The structural design holds up under analysis — no mechanic was found to produce an obviously broken or degenerate outcome — but most numbers are still unverified beyond "plausible," one concrete curve-shape issue was found in development costs, and several metrics (trade frequency, comeback rate, runaway-leader rate, bankruptcy timing, match length) cannot be confirmed without real data.

**Method note:** movement uses two independent fair d6 (mean 7, range 2–12). Because the step set {2..12} contains consecutive integers, a random walk with these steps on the 24-tile loop is aperiodic and irreducible, so landing probability converges to ≈1/24 per tile over many turns — but the *first* lap is distinctly non-uniform (e.g., a turn-1 landing on tile 7 has a 6/36≈16.7% chance; tiles 13–23 are unreachable turn 1). This asymmetry, not just Technology's board clustering (OQ-31), is what gives an early player a realistic shot at completing Technology before any other network's third piece even exists — a genuine early-game *timing* advantage despite full price/income symmetry across networks.

### Key findings

1. **Pledging and development spend are both net-worth-neutral at the moment of the transaction.** Spending ₡ on development converts Cash into Development Value 1:1 (no net-worth change) exactly like pledging (§25.6, §25.10) already does. The real cost of over-investing in either is a *liquidity* risk (only ~50% recoverable if force-liquidated under pressure), not a net-worth risk — this is the cash-vs-wealth tension (§6) working as intended, confirmed by direct arithmetic rather than assumed.
2. **Development Level 2 (Commercial) has the worst marginal ROI of the three steps.** Worked the exact ₡-cost-per-multiplier-point on both Entry and Growth tiers using the §25.4/§25.1 numbers: L1 is the most efficient step, L2 the least, L3 in between. This produces an oddly-shaped incentive curve rather than clean diminishing returns — a genuine, reproducible finding, not a hunch. See the recommended tuning range below.
3. **No mechanism was found that produces runaway snowballing.** Three independent brakes identified: the L1<L3<L2 ROI ordering above naturally discourages blind over-investment, the network completion bonus applies only to that network's own three districts (never portfolio-wide, §25.4), and the one-development-action-per-turn cap rate-limits how fast any single player's income can compound.
4. **The rescue sequence has real "give" for any player who owns even a couple of modest assets.** Worked a worst-case single landing payment (a fully-developed, network-complete Premium district: ₡65 × 3.0 × 1.25 = ₡243, floored) against a cash-poor player (₡50 on hand): liquidating one Level-1 district plus pledging one Growth district covers most or all of the shortfall without reaching emergency credit. A single bad landing does not look pathologically fatal for an engaged player.
5. **The most fragile player pattern is the one who never buys any property at all** — they have nothing to liquidate and nothing to pledge, so they go straight from cash to emergency credit to bankruptcy on the first serious hit. This is a sharper, more specific version of the concern behind OQ-23 (payment-cap removal / bankruptcy chains) than "no cap in general" — the risk is concentrated in the no-property player, not in ownership generally.
6. **Auctions have a rational trigger beyond pure unaffordability.** Because the opening bid is half list price (§25.8; inherited from v0.1, restored in S18c) and the ceiling is the bidder's own cash, a player who *can* afford full price may still rationally decline and try to win their own auction cheaper — supporting "meaningful auctions" (§25.11) structurally, not just by assertion.
7. **Match-length plausibility (20–40 min) cannot be validated from the economy numbers alone.** It depends almost entirely on real per-turn interaction speed (a UX/pacing question, not an economic one) and on whether a hard safety valve for excessively long matches ever gets defined (OQ-1, still open and, per this analysis, the single most consequential unresolved gap for guaranteeing the target at the long tail).

### Scenario and metric detail

The full scenario-by-scenario (2/3/4-player, early-lead, poor-luck, heavy-development, heavy-trading, heavy-auction, financial-distress, bankruptcy, comeback, runaway-leader) and metric-by-metric (all 15 requested metrics) analysis, with ranges and confidence levels, is preserved in this task's conversation record rather than reproduced in full here, to keep this section a findings summary rather than a duplicate of the working notes. The headline numbers: board investment is fixed at ₡4,500 across all six networks (₡750 each); a 2-player game structurally leaves roughly a third of the board unbought even at full spend, a 3-player game roughly matches the starting-cash pool, and only a 4-player game makes full board ownership cash-feasible — a real texture difference between player counts, not a flaw.

### Recommended tuning range (not applied)

**CURRENT:** Level 2 (Commercial) development cost ≈ ₡150–₡200, proposed exact value ₡175 (§25.4)
**→ PROPOSED RANGE:** ≈ ₡130–₡160
**→ REASON:** finding #2 above — L1→L2 has the worst ₡-cost-per-multiplier-point of the three development steps on every tier checked, producing an incentive dip rather than clean diminishing returns. **Not applied.** This is a simulation candidate, consistent with the instruction not to change a number just because a different one looks theoretically better — §25.4's ₡175 remains the current proposed value until tested.

### What this analysis does NOT change

No value in §25 is altered or re-marked. The Locked-vs-Proposed table in §25.13 is unchanged; every PROPOSED number in it remains PROPOSED, including the ones this analysis found no issue with. Nothing here should be read as validating those numbers either — only as not having found a problem with them through this particular pass.

---

## 27. Match-Length Safety Valve

**Status: MOOT — see the v0.2 Core Rule Decisions (§25, point 1).** This section addressed the risk of an open-ended match stalling indefinitely. Match length is now locked at a fixed 12 rounds, which already guarantees termination without any safety-valve mechanism — the problem this section solves no longer exists under the locked direction. The analysis below is retained as historical design record only; Market Pressure is not implemented and should not be, unless match length is revisited in the future.

**Status:** design analysis and a **PROPOSED** mechanism — not locked. Resolves OQ-1. This section does not touch §24's or §25's property/development/trading/auction/bankruptcy rules; it adds one new, self-contained system on top of them.

### 27.0 Problem

Fortune District is deliberately open-ended: the match ends when one financially active player remains (§2–§3), not on a fixed round count. Nothing in §25 *guarantees* that process terminates in a reasonable time. Two players who both hold substantial, income-producing assets and are unwilling or unable to take on enough risk to force each other into the financial rescue sequence (§25.6) could in principle hold a stable equilibrium indefinitely — trading stalls, development stalls, neither reaches bankruptcy. This was tracked as **OQ-1** since §3.

### 27.1 Design goals

Restated from the task brief, as the criteria every candidate below is judged against: preserve open-ended play; no fixed round-count ending; no arbitrary net-worth-at-a-timer winner; no timer-triggered elimination; preserve player agency; interact sensibly with ownership/development/networks/trading/auctions/pledging/credit/bankruptcy; create *increasing* pressure, not an instant cutoff; must not make the game unwinnable for a trailing player; must not hand the leader an automatic win; understandable to players; implementable without a different architecture; works at 2/3/4 players; no unnecessary new resources.

### 27.2 Candidate concepts

Four distinct concepts were designed and evaluated, one from each family suggested in the brief plus a state-based variant:

- **C1 — Escalating Holding Cost ("Market Pressure").** *Economic Pressure family.* A new, small, periodic obligation on owned districts that grows in stages the longer the match runs.
- **C2 — Volatile Late Market.** *Market Acceleration family.* Economic events (§13/§24, already planned as dynamic/condition-based) become more frequent and larger in magnitude the longer the match runs.
- **C3 — Frontier Bonus.** *Escalating Opportunity family.* A growing reward attached to the next player who completes a network, wins an auction, or reaches some other milestone.
- **C4 — Endgame Compression.** *Endgame Pressure family, state-based rather than purely time-based.* Once only two players remain active, the financial rescue sequence's own terms (pledge value, recovery cost, emergency-credit terms) tighten for whoever is left.

None of these is assumed correct going in — evaluated in full below, including against each other.

### 27.3 Analysis

Every candidate shares two design axes worth separating: **when it activates** (a largely independent question — any of the activation ideas below could pair with any mechanism) and **what it does once active**. C1/C2/C3 all use the same dual activation gate described in §27.5; C4's defining feature is specifically *state*-based activation (remaining player count), which is why it's kept distinct here even though its activation idea gets reused below.

| Aspect | C1 Escalating Holding Cost | C2 Volatile Late Market | C3 Frontier Bonus | C4 Endgame Compression |
|---|---|---|---|---|
| Activates | Elapsed time beyond the target window, **or** sustained low economic activity (§27.5) | Same dual gate | Same dual gate | Active-player count ≤ 2, additionally gated by elapsed time so a fast, decisive 2-player finish isn't punished |
| Intensifies via | Continued time/stalling advances stages; faster once ≤ 2 active players | Stage advance shortens the gap between economic events and raises their magnitude | Stage advance grows the prize | Stage advance further tightens rescue-sequence terms |
| Changes mechanically | A new periodic holding-cost obligation, scaled by development level (and network completeness), resolved through the existing rescue sequence (§25.6) — not a new pathway | Frequency/magnitude inputs to the existing `EventModifier` term already in the income formula (§25.3) | A new escalating bonus payout tied to a triggering action (e.g., the next network completed) | Pledge value %, recovery cost %, and/or emergency-credit terms shrink for the remaining players |
| Players learn via | A compact market-status indicator, reusing the Economic Events telegraph pattern (§13) | The same telegraph, simply firing more often | A visible, growing-prize indicator | The same telegraph pattern |
| Effect on rich players | Pay more in absolute ₡ — they own more; pressure is guaranteed and proportional | Noisier outcomes; can gain or lose from any given event | Little incentive to engage if already comfortable | A stronger cash position blunts the tightened terms |
| Effect on poor players | Pay less in absolute ₡ — they own less | Noisier outcomes; the classic "the underdog wants variance" effect | Strong incentive to chase the growing prize | Directly worse off — they're the one most likely to need the now-tightened rescue sequence |
| Comeback potential | Neutral-to-positive — erodes a hoarded lead over time without singling out the trailing player | Plausibly improved (variance favors whoever has less to lose) | Directly improved, but only if the trailing player is the one who acts | Plausibly **reduced** — a real structural weakness |
| Bankruptcy | Flows through the existing waterfall as an ordinary obligation | Indirectly raises risk economy-wide via unpredictable swings | Not directly touched — a pure carrot doesn't force anyone toward the waterfall | Directly accelerates it for the weaker of the two remaining players |
| Trading | New incentive to trade away idle, low-income holdings before cost erodes their value | Incentive to diversify against event risk | Stimulates trading toward the prize-eligible action | Could **reduce** trading — less reason to help an opponent under tightened terms |
| Auctions | Indirect — cost pressure can eventually push a stalled district back onto the market via bankruptcy | Indirect | Can stimulate auction activity if winning one is prize-eligible | Little effect — few unowned districts typically remain this late |
| Development | Idle, undeveloped-but-owned districts become a real liability — incentivizes developing or divesting | Developing into a soon-to-be-suppressed sector becomes riskier | Stimulated if development is prize-eligible | Not directly touched |
| Network completion | Completed (idle, high-value) networks pay the most — directly targets "sit on a finished network and do nothing" | A suppression event on a completed network stings more (multiplies the same boosted base) | Can trigger a completion race, but only if someone is already close | Not directly touched |
| Risk of runaway leadership | Low — cost is proportional to holdings, not rank | Unpredictable — could just as easily entrench a lucky leader | Real — a comfortable leader grabbing the prize too compounds their lead | **High** — amplifies whichever remaining player already has better liquidity, often the leader |
| Risk of punishing the leader | Real — the leader typically owns the most, so pays the most (reads as "punished for winning") | Low, mostly random | Low (leader has little reason to chase a carrot) | Low |
| Risk of punishing the trailing player | Low — cost is proportional to what's owned, and a trailing player usually owns less | Real — a large random loss can feel like it came from nowhere | Low (a carrot, not a cost) | **Real — this is the concept's central fairness weakness** |
| Risk of feeling unfair | Moderate — "the market got expensive" reads as impersonal/earned if well-telegraphed | Elevated — "I lost to a random event" feels worse than a legible, gradual cost | Low–moderate — carrots feel good, except when the leader is the one who grabs it | Elevated — "the rules got harder because I'm behind" is one of the worse ways this could feel |
| Tuning levers | Stage thresholds; cost per development level; whether network-complete districts pay a premium | Event frequency/magnitude curve | Prize growth curve; whether to restrict eligibility | Rescue-term reduction curve; gating logic |
| Implementation complexity | Moderate — one new obligation type; reuses the existing waterfall and telegraph pattern | Low — parameter changes to an already-designed system | Moderate — a new reward-tracking mechanism | Low — parameter changes to existing rescue-sequence numbers |
| Preserves open-ended identity | Yes — still ends via the same bankruptcy pathway, never a parallel win condition | Yes, but doesn't *guarantee* a stalemate resolves — variance might simply never bite | Yes in spirit, but as a standalone mechanism it doesn't guarantee resolution if no one is motivated to chase the prize | Technically yes, but its equity profile is the weakest of the four |

### 27.4 Selected proposed mechanism

**PROPOSED: Concept 1, Escalating Holding Cost ("Market Pressure"), using Concept 4's state-awareness for *timing only* (not for its rescue-tightening mechanic, which is not adopted).**

**Why it fits Fortune District:**

- It is the only candidate that *guarantees* eventually-increasing pressure rather than relying on variance (C2) or voluntary engagement (C3) — a genuine safety valve has to reliably resolve the pathological case, not just make it less likely.
- It targets the described stalemate directly: cost scales with development level and network completeness, so a large, idle, fully-built portfolio — exactly what two stalemated players are likely holding — is exactly what it taxes.
- It adds **zero new architecture**: the new obligation resolves through the *existing* rescue sequence (§25.6), and is communicated through the *existing* Economic Events telegraph pattern (§13) — no new win condition, no new UI concept, no new elimination pathway.
- Cost is proportional to holdings, not to net-worth rank — it doesn't need a "who is the leader" rule to decide who it targets, which sidesteps C4's and (partly) C3's worst fairness risks.
- The match still ends the *same way* every other match ends — bankruptcy down to one active player — so it never becomes a second, competing win condition.

**Biggest downside:** because cost is proportional to what a player owns, whichever of the two stalemated players also happens to have the deeper cash reserve can simply outlast the other under identical pressure — the mechanism could end up mechanically assisting whoever was already financially stronger, rather than genuinely resolving the stalemate through play. This is acknowledged, not solved, by this design pass.

**What must be tested before this goes further:** the actual stage thresholds and cost magnitudes (no numbers are proposed as final here — see §27.6); whether "sustained low economic activity" can be measured without misfiring on a legitimately slow but meaningful late-game; and whether the leader-outlasts-trailing-player dynamic above is mild (an acceptable, minor bias) or severe (effectively picking a winner) in practice. None of this is answerable analytically — it needs either a real v0.2 simulator or actual playtesting, neither of which exists yet.

### 27.5 Activation conditions

**PROPOSED / REQUIRES PLAYTESTING.**

Market Pressure arms (enters Stage 1) when **either**:

- **(a) Elapsed-time gate** — real match time has run meaningfully beyond the upper end of the ~20–40 minute target window (§2/§24); or
- **(b) Activity gate** — recent economic activity (purchases + developments + trades + auctions, in some trailing window) has stayed below a low threshold for a sustained period — this lets a genuinely dead-quiet match arm the valve even if it happens sooner than the time gate, and doubles as an early-warning signal distinct from a pure countdown.

No exact minute count, activity threshold, or window length is fixed here — deliberately, per the task's instruction not to hard-code "40 minutes = game over." These are simulation/playtesting candidates, not rules.

Once armed, further escalation (§27.6) is time-based, and its **rate** (not its fairness target — see §27.4's acknowledged downside) is faster once the number of active players has dropped to 2, since that is the structurally most stalemate-prone configuration named in the brief.

If the match concludes naturally (one active player remains) before Market Pressure ever arms — the expected outcome for the large majority of matches — it never activates at all. It is dormant by default, not a countdown every match races against.

### 27.6 Escalation stages

**PROPOSED / REQUIRES PLAYTESTING.** Illustrative shape, not final numbers — consistent with §25's "no false precision" convention.

| Stage | Name | Effect |
|---|---|---|
| 0 | Normal | No effect. The default; almost every match stays here for its entire length. |
| 1 | Tightening | A small holding cost begins accruing periodically on owned districts, scaled by development level. Telegraphed one stage ahead of arming, the same pattern as an economic event. |
| 2 | Pressure | Holding cost increases further. |
| 3 | Crisis | Holding cost reaches its highest proposed tier. Framed as "the market has become extremely expensive to sit still in" — not as a game-ending event in itself. |

There is deliberately **no Stage 4 "instant end."** The design has no forced-conclusion rule; Stage 3's pressure is meant to be calibrated, through playtesting, to make an indefinite stalemate implausible — not to make it impossible by fiat. This is the concrete answer to the brief's framing: the game should never feel like "Stage 3 arrived, therefore the game ends" — Stage 3 only raises an ordinary obligation, and the match still ends only through the existing bankruptcy pathway.

### 27.7 Interaction with existing systems

- **Rescue sequence (§25.6):** a holding-cost obligation is resolved exactly like any other — cash, then liquidate development, then pledge, then emergency credit, then bankruptcy. No new pathway.
- **Pledged districts:** exempt from holding cost (they already produce no income and are already the "under financial pressure" case — charging them further would double-punish the same asset).
- **Development (§25.4):** cost scaling by level means an *undeveloped but owned* district is cheap to hold even under pressure, while a maxed Major Development becomes the most expensive thing to sit on — this is intentional: it targets exactly the "built up and now idle" pattern the brief describes, without taxing early-game ownership that isn't part of any stalemate.
- **Network completion (§25.5):** a completed network's districts are proposed to pay a premium over an equivalent unconnected district (exact multiplier undecided) — reinforcing that "own a finished network and do nothing further" is the specific behavior this mechanism exists to discourage.
- **Trading (§25.7) / Auctions (§25.8):** untouched directly; the new incentive to divest an idle asset before cost erodes it is expected to *increase* trade and (via eventual forced bankruptcy) auction activity, but no rule in either section changes.
- **Economic events (§13/§24):** the telegraph *mechanism* is reused; Market Pressure is a separate system from economic events, not a new kind of event — it doesn't consume or interact with the `EventModifier` term in §25.3's formula.
- **Wealth/net worth (§25.10):** an unpaid holding-cost obligation is just another obligation flowing through the same waterfall — it does not require a new Net Worth term.

### 27.8 Fairness considerations

- Cost is proportional to **holdings**, not to net-worth rank — there is no "if you are leading, pay more" rule, which was the central fairness failure mode found in C4 and partly in C3.
- The acknowledged, unresolved risk (§27.4): a player with a deeper cash reserve can simply absorb the same proportional pressure longer than an opponent with thinner cash but similar assets — this could, in the worst case, let Market Pressure functionally hand a win to whoever was already financially stronger, rather than resolving the stalemate through play. Flagged, not solved.
- Because cost scales with development and network completeness rather than raw ownership count, a player who deliberately stays lean (few, undeveloped districts) is nearly unaffected even once the valve arms — meaning Market Pressure should not, by itself, make the game unwinnable for a trailing player who simply owns less (satisfying requirement 8), but it also does very little *for* that player — it is a pressure on stalling, not a comeback mechanic.
- No leader-exclusion or trailing-player-bonus rule is proposed. Adding one was considered (mirroring C3's discussion) and rejected for now as unnecessary complexity (requirement 13) without evidence the plain proportional version needs it.

### 27.9 Risks

- **Outlasting risk** (§27.4, §27.8) — the central unresolved fairness question.
- **Misfire risk** — the activity-gate (§27.5b) could in principle arm during a legitimately slow but meaningful stretch of play (e.g., players carefully negotiating a large trade) rather than a genuine stall; the exact activity threshold/window needs real data to avoid false positives.
- **Legibility risk** — a periodic, silently-accruing cost is a new concept for players to learn, even reusing the existing telegraph pattern; if poorly presented it could feel arbitrary rather than earned.
- **Interaction with C2-style events** (not adopted, but a future addition could combine both) — not analyzed here; if economic events are ever also made time-escalating, the two systems' combined pressure would need separate tuning, not just adding the two in isolation.

### 27.10 What this section does NOT do

It does not lock Market Pressure. It does not change any §25 number. It does not modify §13's economic events, §25.6's rescue-sequence numbers, or any other existing rule — Market Pressure is additive: a new, separate obligation source, off by default (Stage 0) for the entire normal length of virtually every match.

---

## 28. Open questions

Collected from §3–§20, §24, §25, §26 and §27 above, using a fresh numbering track (`OQ-n`) distinct from v0.1's `Q-nn` register, since these are new-direction questions rather than continuations of the old ones.

| ID | Area | Question |
|---|---|---|
| OQ-1 | Match structure | Is there a safety valve for excessively long matches, and if so what form does it take? — **A mechanism is now PROPOSED**: Escalating Holding Cost ("Market Pressure", §27), a periodic obligation on owned districts that arms only after prolonged/stalled play and resolves through the existing rescue sequence. **Not locked** — the "outlasting" fairness risk (§27.4, §27.8) and the exact activation/escalation numbers (§27.5–§27.6) require playtesting before this can close. **A separate, narrower finding, simulation-verified:** under a once-per-crisis emergency-credit rule (§25.6 step 4), a player could redraw the full ₡500 facility on every new obligation, and because the maximum possible single landing payment is always below that cap under current constants, this made bankruptcy — and therefore match conclusion — unreachable in ordinary non-passive simulated play. Limiting emergency credit to once per player per match (see §25.6, OQ-25) closes that specific route and is now implemented in engine-v2. **This does not close OQ-1:** Market Pressure remains unimplemented and unlocked, and a separate stalemate mode — players who repeatedly decline/pass and never acquire any property, so no obligation is ever created — is unaffected by the emergency-credit change and remains unresolved. **Update, following the v0.2 Core Rule Decisions (§25):** this question is now closed by point 1 — match length is locked at a fixed 12 rounds, which already guarantees termination. Market Pressure (§27) is moot and not implemented. |
| OQ-2 | Match structure | Do "rounds" survive as a pacing unit (for interest/events) even without ending the match? |
| OQ-3 | Player lifecycle | What does "removed from active economic play" mean operationally — full removal, spectator, something else? |
| OQ-4 | Player lifecycle | Can a bankrupt player rejoin or spectate? |
| OQ-5 | Bankruptcy | Exact trigger condition(s) — which obligations can push a player into the waterfall? |
| OQ-6 | Bankruptcy | Liquidation, pledge, and emergency-credit formulas. |
| OQ-7 | Bankruptcy | Disposition of a bankrupt player's remaining assets (creditor/market rules). |
| OQ-8 | Wealth | The v0.2 net-worth/wealth formula, and what "asset value" means (paid price vs. current/liquidation value). |
| OQ-9 | Board | Does the tile topology stay a simple loop, or evolve into something more graph-like? |
| OQ-10 | Districts | ~~Final sector list~~ — **Closed.** Six networks locked: Living, Technology, Culture, Industry, Energy, Transit, three districts each (§25.0). Supersedes the provisional 8-sector list in §8. |
| OQ-11 | Development | Costs/yields per development level (0–3). — **Proposed values now given** (₡90/₡175/₡300; 1.5×/2.0×/3.0×, §25.4) pending simulation; still open until validated. §26's analysis found Level 2's marginal ROI is the weakest of the three steps — see OQ-34. |
| OQ-12 | Networks | Bonus magnitude and how networks are grouped relative to sectors. — **Grouping closed** (§25.0); **magnitude still open** (+25% proposed, §25.5, pending simulation). |
| OQ-13 | Auctions | Any changes beyond terminology/renaming, once bankruptcy and trading interact with auctions? |
| OQ-14 | Trading | Proposal/acceptance flow; confirmation windows; interaction with hidden information. |
| OQ-15 | Economic events | **Partially closed.** Scheduling (rounds 4/7/10), telegraph timing (one round ahead), magnitude (×1.5/×0.6), the active-event model, and effect scope (landing income only) are now **LOCKED** — see the "City Pulse / Economic Events (LOCKED)" subsection at the head of §25. **Still open:** the full thematic event catalogue (Technology Boom, etc. remains illustrative/non-final), the exact seed-derived target-selection algorithm, and any future expansion beyond landing-income scope. |
| OQ-16 | AFK | Detection and consequence system for repeated inactivity in an open-ended match. |
| OQ-17 | Reconnection | How disconnection interacts with the bankruptcy waterfall while a player is absent. |
| OQ-18 | Identity | Source/licensing for flag assets. |
| OQ-19 | Documentation | Disposition of `GAME_DESIGN_v0.1.md` and `apps/hotseat` once v0.2 mechanics are implemented. |
| OQ-20 | Economy | Currency symbol: this proposal uses ₡, while v0.1 and `packages/engine/src/constants.ts` use ₵. Which is canonical going forward, or is a new symbol intentional? |
| OQ-21 | Districts | The full 18-property table — **Closed.** Prices/incomes are now LOCKED (§25.1, §25.12 — migration-gate decision pass), on the already-locked board. |
| OQ-22 | Landing payment | Exact composition/order of the landing-payment formula — **defined** in §25.3 (BaseIncome × DevelopmentMultiplier × NetworkBonusMultiplier × EventModifier, floor-rounded); the event modifier's own magnitude and timing are now **locked** too — see OQ-15 (revised) and the City Pulse / Economic Events (LOCKED) subsection at the head of §25. |
| OQ-23 | Landing payment | Whether removing the old 25% payment cap makes payments too punishing (bankruptcy too frequent/early) or is the intended pacing — a simulation question (§24, §25.3). Still open — this is exactly what §25.11's bankruptcy-timing target is for. **§26's analysis refines this: a single bad landing does not look pathologically fatal for a player who owns any assets; the concentrated risk is specifically the player who never acquires any property at all**, who has no liquidation/pledge buffer. Still unconfirmed without real data. **Update following the OQ-1 investigation:** under a once-per-crisis emergency-credit rule, this concentrated risk did not actually materialize in simulation — a propertyless player survived indefinitely via repeated credit draws, since a single landing payment never exceeds the credit cap. Under the now-implemented once-per-player-per-match limit (OQ-25), a propertyless player's *first* serious hit is still absorbed by credit, but any *subsequent* one is not — sharpening §26 finding #5's original concern rather than confirming it as originally stated. This narrows, but does not resolve, OQ-23: whether this severity is appropriately paced still requires real simulation/playtesting data on full-match bankruptcy-timing distributions, which this investigation did not measure. **Update, following the v0.2 Core Rule Decisions (§25):** this question is now moot — point 3 retains the 25% payment cap, so the no-cap model this question was about is no longer the locked design. |
| OQ-24 | Pledging | Recovery fee/mechanics for un-pledging a property. — **Proposed value now given**: pay back 110% of the pledged amount (§25.6), pending simulation. |
| OQ-25 | Emergency credit | Usage limits — once per match, per approach to bankruptcy, a cooldown, or unlimited-but-expensive (§24, §25.6). — **Decided and implemented in engine-v2: once per player, per match** (`PlayerState.emergencyCreditUsedThisMatch`), not once per crisis/obligation. Chosen following the OQ-1 simulation investigation (see OQ-1's own entry) — a once-per-crisis reset made bankruptcy unreachable in ordinary non-passive simulated play. Not re-marked LOCKED — this is a simulation-informed implementation choice for a previously open usage-limit question, the same status every other PROPOSED §25.6 number already carries. |
| OQ-26 | Dice | The exact "small bonus" doubles grant, in place of an extra turn (§24). Still open — not addressed by §25. |
| OQ-27 | Auctions | Bidding rules once only active players may participate. — **Bid ceiling (≤ cash) and decliner eligibility now locked** (§25.8); **tie-break rule for equal bids not yet restated for v0.2** (v0.1 used furthest-from-Hub-then-seat; whether that carries forward unchanged is still open). |
| OQ-28 | Wealth | Whether "Current Asset Value" and "Development Value" are genuinely distinct terms in the new Net Worth formula. — **Closed.** They are deliberately distinct (§25.10): Current Asset Value is the fixed tier list price of owned districts (or pledge value if pledged); Development Value is cumulative ₡ invested and still standing. Verified net-worth-neutral under pledging by construction. |
| OQ-29 | Balance validation | Concrete definitions/thresholds for "runaway leader," "comeback potential," "too quick," and "too long" before simulation can measure them. — **Illustrative target bands now proposed** in §25.11, pending an actual simulator. |
| OQ-30 | Special tiles | District Hub, Exchange, Event, Market, Junction, and Pulse are locked by name/position (§25.0), but none of their individual effects are defined — v0.1's Hub/Pulse-Relay/Audit/Exchange/Windfall effects do not automatically carry over to tiles that merely share or echo a name. **Still open even after the City Pulse / Economic Events timing lock (§25 head):** the "Pulse" tile's own mechanical behavior is explicitly not defined or restored by that lock — it may remain inert. |
| OQ-31 | Districts | Technology's three districts (Data, Robotics, Cloud) sit close together early on the board (§25.1) — does this give Technology a real completion-timing advantage over the other five networks despite symmetric pricing? A simulation question, not fixed by adjusting price. |
| OQ-32 | Networks | Whether a completed network should ever provide a strategic benefit beyond its own +25% income (§25.5) — deliberately left as "not for now," not "never." |
| OQ-33 | Trading | Whether any restriction is needed against collusive trades used purely to funnel cash between allied players (e.g., a token district for an inflated cash sum) — not addressed by §25.7. |
| OQ-34 | Development | §26's analysis found Level 2 (Commercial)'s marginal ROI (₡-cost per multiplier-point gained) is the weakest of the three development steps on every tier checked, producing an incentive dip rather than clean diminishing returns. A recommended tuning range (≈₡130–₡160, down from the proposed ₡175) is recorded in §26 but **not applied** — pending simulation. |
| OQ-35 | Match structure | Market Pressure's "outlasting" risk (§27.4, §27.8): a player with a deeper cash reserve can absorb the same proportional holding-cost pressure longer than an opponent with similar assets but thinner cash — could this let the mechanism functionally hand a win to whoever was already financially stronger, rather than resolving the stalemate through play? Needs playtesting or a real simulator, not analysis. |
| OQ-36 | Match structure | Market Pressure's activation thresholds (§27.5): the exact elapsed-time gate, the "sustained low activity" measure and its window, and whether the activity gate can misfire during legitimately slow-but-meaningful play (e.g., a large trade negotiation). |
| OQ-37 | Match structure | Market Pressure's escalation numbers (§27.6): exact holding-cost magnitude per stage per development level, and whether/how much of a premium a network-complete district should pay over an equivalent unconnected one. |
| OQ-38 | Match structure | Market Pressure's name and presentation must stay clear of v0.1's Audit tile ("pay 8% of cash") and any Monopoly/RichUp-style "tax" framing (§21) — a distinct name and telegraph presentation are needed once this moves toward implementation. |
| OQ-39 | Economic events | Whether a Pulse Relay / reroll mechanic (v0.1 precedent) returns in any form for v0.2 — explicitly not decided by the City Pulse / Economic Events (LOCKED) subsection at the head of §25. |
| OQ-40 | Economic events / Leverage | Any future interaction between a possible Pulse Relay and Leverage. **Leverage itself is now locked** (see the Leverage (LOCKED) subsection at the head of §25), but this specific interaction remains not decided, and is deliberately not connected by either the City Pulse lock or the Leverage lock. |
| OQ-41 | Economic events | Whether Economic Events' scope ever expands beyond the locked landing-income-only effect (e.g., to purchase prices, auctions, development costs) — not decided; the current lock is explicitly confined to landing income. |

---

*This document establishes direction only. No gameplay code changes accompany it. Implementation begins only after review and explicit approval of the priorities above.*
