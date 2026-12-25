import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each test boots a fresh in-memory Postgres (PGlite, WASM): real SQL, ~1s to start.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: ['test/**/*.test.js'],
  },
});
