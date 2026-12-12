import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { NextConfig } from "next";

// The repo root: app/ uses ../off-chain as a local package, so Next must see it.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Yada on Next.js. The pages stay plain HTML in public/ and are served at their
// old addresses; the API lives in src/app/api/[...path]/route.ts.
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
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/", destination: "/index.html" },
        { source: "/app", destination: "/app.html" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    return [
      { source: "/:file*.html", headers: [{ key: "cache-control", value: "no-cache" }] },
      { source: "/", headers: [{ key: "cache-control", value: "no-cache" }] },
      { source: "/app", headers: [{ key: "cache-control", value: "no-cache" }] },
    ];
  },
};

export default config;
