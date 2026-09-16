import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Minimal configuration: React plugin only. The engine and protocol resolve
// through the npm workspace links; no aliases are needed.
export default defineConfig({
  plugins: [react()],
});
