// the evals run only through this config (npm run evals), never through `npm test`: they call the real model.
// the alias and the server-only stub are the repo's own vitest.config.mts, with paths from this folder
import { defineConfig } from 'vitest/config';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const HOURS = 60 * 60_000;

export default defineConfig({
  root: ROOT,
  resolve: {
    alias: {
      '@': path.resolve(ROOT, 'src'),
      // Server modules are run directly; the RSC guard does not apply here.
      'server-only': path.resolve(ROOT, 'tests/stubs/server-only.ts'),
      // Use the ESM build (named exports) like the Next.js bundler does.
      'opentype.js': path.resolve(ROOT, 'node_modules/opentype.js/dist/opentype.mjs'),
    },
  },
  // one file, one test: the whole run. its own timeout is in run.ts; these are the ceilings around it
  // the default reporter by name: the one vitest picks by itself under an AI agent hides the printed summary
  // EVALS_FILE picks another file of this folder (evals/drift.ts); the default is the run
  test: { include: [process.env.EVALS_FILE ?? 'evals/run.ts'], reporters: ['default'], testTimeout: 4 * HOURS, hookTimeout: 4 * HOURS },
});
