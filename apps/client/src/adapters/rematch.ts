/**
 * S30 — the rematch, as the results screen shows it: who is coming, who is still deciding, and whose seat a bot will
 * take. Pure (no React); presence is the server's (`Presence.rematch`, packages/protocol).
 */
import type { PlayerId } from '../engine.ts';
import type { SessionDisplay } from './sessionDisplay.ts';

export type RematchSeatStatus = 'coming' | 'deciding' | 'replaced';

export interface RematchSeat {
  readonly playerId: PlayerId;
  readonly name: string;
  readonly bot: boolean;
  readonly self: boolean;
  readonly status: RematchSeatStatus;
  /** Plain words for the status: "coming", "deciding…", "bot", "left — a bot will play", "a bot will play". */
  readonly note: string;
}

export interface RematchView {
  /** Someone has asked; the window is open (or the rematch is starting). */
  readonly open: boolean;
  readonly starting: boolean;
  /** This player has said yes. */
  readonly accepted: boolean;
  /** Milliseconds left in the window when the presence was built (server clock), or null. */
  readonly msLeftAtReceipt: number | null;
  readonly seats: readonly RematchSeat[];
  /** The first human who asked, for "Maya wants to play again". */
  readonly askedBy: string | null;
}

export function rematchView(display: SessionDisplay): RematchView {
  const r = display.rematch ?? null;
  const players = display.players ?? {};
  const accepted = new Set(r?.accepted ?? []);
  const seats: RematchSeat[] = Object.entries(players)
    .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([playerId, p]) => {
      const bot = p.bot === true;
      const self = playerId === display.playerId;
      let status: RematchSeatStatus;
      let note: string;
      if (bot) {
        status = 'coming';
        note = 'bot';
      } else if (accepted.has(playerId)) {
        status = 'coming';
        note = 'coming';
      } else if (!p.connected) {
        status = 'replaced';
        note = 'left — a bot will play';
      } else if (r?.starting) {
        status = 'replaced';
        note = 'a bot will play';
      } else {
        status = 'deciding';
        note = 'deciding…';
      }
      return { playerId, name: self ? 'You' : p.displayName, bot, self, status, note };
    });
  const firstAsked = r?.accepted[0];
  return {
    open: r !== null,
    starting: r?.starting === true,
    accepted: display.playerId !== null && accepted.has(display.playerId),
    msLeftAtReceipt: r ? Math.max(0, r.endsAt - r.serverNow) : null,
    seats,
    askedBy: firstAsked !== undefined && firstAsked !== display.playerId ? (players[firstAsked]?.displayName ?? null) : null,
  };
}
