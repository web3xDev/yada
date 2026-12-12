import { defineConfig } from "vitest/config";

// Run test files one at a time. The devnet integration tests share one Yaci
// faucet: run side by side, their top-ups spend the same faucet UTxO and fail.
export default defineConfig({
  test: { fileParallelism: false },
});
