// Vite config for the client console web app (ADR 0007). It builds to
// console/web/dist, which only console/firebase.json serves.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { buildVersion } from 'shared/buildVersion';

export default defineConfig({
  plugins: [react(), buildVersion(process.env.VITE_BUILD_ID)],
  resolve: {
    alias: { '@screenshot-ui': fileURLToPath(new URL('../../packages/shared/src/screenshot-ui', import.meta.url)) },
  },
  // The dev server serves the CommonJS shared package without interop unless
  // it is prebundled. src/optimizeDeps.test.js keeps this list complete.
  optimizeDeps: { include: ['shared/consoleRequest', 'shared/email', 'shared/pasteLimit', 'shared/recentMessages', 'shared/requestIntent'] },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Keep the lazy Setup route within its per-chunk budget.
            {
              name: 'setup-steps',
              test: /[\\/](setup[\\/]StepList|pages[\\/]setup[\\/]ReviewStep)\.jsx$/,
              includeDependenciesRecursively: false,
            },
          ],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.js'],
    css: false,
    // Longer than the wait for a page in src/test/setup.js, so a missing page names itself.
    testTimeout: 20000,
  },
});
