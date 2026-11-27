/**
 * audio — a minimal, asset-free feedback-tone controller (Phase B1.5, PART L;
 * revised B1.6 PART 15 for safe AudioContext handling).
 *
 * No sound files: every tone is a short synthesized Web Audio oscillator
 * blip, avoiding any downloaded/licensed asset. Deliberately outside
 * Phaser's own Sound Manager (which expects loaded audio assets) — this is
 * simpler and works with zero loader configuration.
 *
 * B1.5's version created (and never resumed) an AudioContext from *any*
 * `play*` call, including ones fired purely by an incoming VIEW message
 * (e.g. an opponent's purchase) — on a client that had never interacted
 * with the page at all, this could create a context that never left the
 * browser's default `'suspended'` state, which is the class of situation
 * that produces autoplay-policy console errors.
 *
 * Fix: the AudioContext is now only ever created/resumed inside `unlock()`,
 * which callers must invoke from an actual user gesture (BoardScene calls it
 * from the Roll Dice click and from tile selection). `#context()` never
 * creates anything — it simply returns the existing context if this session
 * has been unlocked and that context is actually `'running'`, or `null`
 * otherwise. Every `play*` method is therefore best-effort: a client that
 * has never interacted, or whose context hasn't finished resuming yet,
 * silently produces no sound and no error.
 */

/**
 * S18: ONE shared AudioContext for the page, created and resumed on the FIRST user gesture anywhere — the lobby's
 * Ready / Start clicks included — not only on the board's Roll Dice / tile clicks. The board's own unlock ran from a
 * React effect after the click (outside the gesture), and sounds for opponents' moves were skipped until the viewer's
 * own first roll — so on a late seat nothing played until the first round was over. Browsers only allow a context
 * to start inside a gesture, so every pointer/key gesture (re)tries until it is running.
 */
let sharedContext: AudioContext | null = null;

export function primeAudio(win: (Window & typeof globalThis) | undefined = typeof window !== 'undefined' ? window : undefined): AudioContext | null {
  if (!win) return null;
  if (!sharedContext) {
    const Ctor = win.AudioContext ?? (win as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      sharedContext = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedContext.state === 'suspended') void sharedContext.resume().catch(() => {});
  return sharedContext;
}

/** Install once at startup (main.tsx): every gesture primes the shared context until it runs. */
export function installAudioUnlock(target: Pick<EventTarget, 'addEventListener'> | undefined = typeof window !== 'undefined' ? window : undefined): void {
  if (!target) return;
  const prime = (): void => {
    primeAudio();
  };
  for (const type of ['pointerdown', 'keydown', 'touchstart']) target.addEventListener(type, prime, { capture: true, passive: true });
}

/** Test seam: forget the shared context. */
export function resetSharedAudioForTests(): void {
  sharedContext = null;
}

export class AudioController {
  muted = false;
  volume = 0.22;

  /**
   * Call from a real user gesture (Roll Dice click, tile selection, etc.) — S18: primes the shared context (the global
   * gesture listener normally already has). Safe to call repeatedly.
   */
  unlock(): void {
    if (this.muted) return;
    primeAudio();
  }

  /** Never creates a context — only returns the shared one once a user gesture has started it and it is actually running. Sounds silently skip otherwise. */
  #context(): AudioContext | null {
    if (this.muted || !sharedContext) return null;
    return sharedContext.state === 'running' ? sharedContext : null;
  }

  #tone(freq: number, durationMs: number, type: OscillatorType = 'sine', startOffsetMs = 0, gainScale = 1): void {
    const ctx = this.#context();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t0 = ctx.currentTime + startOffsetMs / 1000;
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(this.volume * gainScale, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durationMs / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + durationMs / 1000);
  }

  /** S17: a short note sequence scheduled on the audio clock (no setTimeout), so muting mid-way never leaves stray timers. */
  #sequence(notes: readonly (readonly [freq: number, startMs: number, durationMs: number, type?: OscillatorType, gain?: number])[]): void {
    for (const [freq, start, duration, type, gain] of notes) this.#tone(freq, duration, type ?? 'sine', start, gain ?? 1);
  }

  playDiceSettle(): void {
    this.#tone(420, 90, 'triangle');
  }

  playPurchase(): void {
    this.#tone(660, 90, 'sine');
    setTimeout(() => this.#tone(880, 120, 'sine'), 90);
  }

  playUpgrade(): void {
    this.#tone(520, 70, 'square');
    setTimeout(() => this.#tone(720, 90, 'square'), 70);
  }

  /** One short tick per traversed tile during movement (B1.6, PART 14) — procedural only, no audio files. Restrained: quieter mid-path, a touch stronger on the final landing tile. */
  playStep(kind: 'first' | 'middle' | 'final'): void {
    if (kind === 'final') this.#tone(560, 100, 'triangle');
    else if (kind === 'first') this.#tone(760, 35, 'sine');
    else this.#tone(640, 28, 'sine');
  }

  /** S17: rent paid — two bright, coin-like blips. */
  playRent(): void {
    this.#sequence([
      [1318.5, 0, 70, 'triangle', 0.8],
      [1760, 70, 140, 'triangle', 0.8],
    ]);
  }

  /** S17: a network completes — a rising major arpeggio that lands and rings (~0.7 s). */
  playNetworkComplete(): void {
    this.#sequence([
      [523.25, 0, 160, 'triangle'],
      [659.25, 110, 160, 'triangle'],
      [783.99, 220, 160, 'triangle'],
      [1046.5, 330, 420, 'sine'],
      [1318.5, 330, 420, 'sine', 0.45],
    ]);
  }

  /** S17: the winner is revealed — a short fanfare (~1 s). */
  playVictory(): void {
    this.#sequence([
      [392, 0, 140, 'square', 0.55],
      [523.25, 140, 140, 'square', 0.55],
      [659.25, 280, 140, 'square', 0.55],
      [783.99, 420, 520, 'triangle'],
      [1046.5, 420, 620, 'sine', 0.6],
      [523.25, 420, 620, 'sine', 0.4],
    ]);
  }

  /** S17: mute from the UI (persisted by the app). Muting stops new sounds; an in-flight blip simply finishes. */
  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  /** Called from BoardScene's shutdown. S18: the AudioContext is shared for the page, so there is nothing to release. */
  dispose(): void {
    // S18: the context is shared across board mounts (a rematch reuses it) — nothing to close here.
  }
}
