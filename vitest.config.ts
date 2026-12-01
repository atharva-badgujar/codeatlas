import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/test/**/*.test.ts'],
    // Several suites start child processes (git, python, an MCP server) and scan whole fixtures.
    testTimeout: 30_000,
    server: { deps: { inline: [/d3-hierarchy/] } },
    exclude: ['**/node_modules/**', 'fixtures/**'],
  },
});
