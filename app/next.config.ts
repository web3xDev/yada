import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { NextConfig } from "next";

// The repo root: app/ uses ../off-chain as a local package, so Next must see it.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Yada on Next.js. Pages: src/app/(home) (/) and src/app/(chat)/app (/app),
// with their styles and scripts in public/. API: src/app/api/[...path]/route.ts.
const config: NextConfig = {
  turbopack: { root },
  outputFileTracingRoot: root,
  // Cardano, x402 and Claude libraries run as normal Node packages, not bundled.
  serverExternalPackages: [
    "@meshsdk/core",
    "@meshsdk/core-cst",
    "@contracts-library/meshjs",
    "@x402/cardano",
    "@x402/core",
    "@anthropic-ai/sdk",
    "yada-off-chain",
  ],
  // The agent API answers at /api/agent and /api/agent/ alike.
  skipTrailingSlashRedirect: true,
};

export default config;
