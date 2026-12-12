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
  // Pictures: browsers keep them for a day and, for a week after, show the kept
  // copy at once while quietly checking for a newer one. Without this, every
  // visit asks the server again for each picture before showing it.
  async headers() {
    return [
      {
        source: "/img/:file*",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }],
      },
    ];
  },
};

export default config;
