/**
 * The minimal shape of a Colyseus room/client the session layer needs
 * (Phase 4 Slice 3), decoupled from the real @colyseus/sdk types so unit
 * tests can supply a plain double instead of a live server. `./colyseus.ts`
 * is the only file that binds the real SDK to these — structural typing does
 * the rest, checked by `npm run typecheck`.
 */

export interface RoomLike {
  readonly roomId: string;
  readonly sessionId: string;
  readonly reconnection: { enabled: boolean };
  send(type: string, payload?: unknown): void;
  onMessage(type: '*', callback: (type: string | number, payload: unknown) => void): unknown;
  onLeave(callback: (code: number, reason?: string) => void): unknown;
  leave(consented?: boolean): Promise<number>;
}

export interface ClientLike {
  joinOrCreate(roomName: string, options?: Record<string, unknown>): Promise<RoomLike>;
  joinById(roomId: string, options?: Record<string, unknown>): Promise<RoomLike>;
  /** S29 (Quick match): always a NEW room, so the caller is its creator. The real SDK has it; test doubles may omit it. */
  create?(roomName: string, options?: Record<string, unknown>): Promise<RoomLike>;
}
