import { ROUND_COUNT, STARTING_CASH } from './engine.ts';

/** Phase 4 scaffold: proves React boots and the engine resolves in the browser build. No gameplay yet. */
export function App() {
  return (
    <main>
      <h1>Fortune District</h1>
      <p>
        Client scaffold — {ROUND_COUNT} rounds, ₵{STARTING_CASH.toLocaleString('en-US')} to start.
      </p>
    </main>
  );
}
