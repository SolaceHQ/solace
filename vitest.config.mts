import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./test-support/server-only.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "test-support/**/*.test.ts"],
    // Recording against the live RPC can be slow and rate limited.
    testTimeout: process.env.SOLACE_RECORD === "1" ? 300_000 : 20_000,
    fileParallelism: false,
  },
});
