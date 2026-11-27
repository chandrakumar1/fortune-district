import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import './theme.css';
import { App } from './App.tsx';
import { installAudioUnlock } from './game/audio.ts';
import { initTheme } from './ui/theme.ts';

// S25: apply the stored theme (Light / Dark / System) before the first render, so nothing flashes in the wrong one.
initTheme();

// S18: sound starts on the first click or key press anywhere (the lobby's buttons included), not on the first roll.
installAudioUnlock();

const root = document.getElementById('root');
if (!root) throw new Error('#root missing from index.html');
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
