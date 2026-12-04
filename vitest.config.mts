import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      // Server modules are tested directly; the RSC guard does not apply here.
      'server-only': path.resolve(import.meta.dirname, 'tests/stubs/server-only.ts'),
      // Use the ESM build (named exports) like the Next.js bundler does.
      'opentype.js': path.resolve(import.meta.dirname, 'node_modules/opentype.js/dist/opentype.mjs'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    // The drawing tests are CPU-bound and run in parallel with the database tests:
    // a test that takes 2 s alone takes 4 s and more in a full run, too close to the 5 s default.
    testTimeout: 30_000,
  },
});
