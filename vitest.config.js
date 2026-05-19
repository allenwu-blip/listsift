import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.js"],
    // Hard guarantee: the suite runs with NO network and NO API key.
    // `test/no-network.test.js` asserts ANTHROPIC_API_KEY is unset and that
    // the deterministic core performs zero network I/O.
    env: {},
  },
});
