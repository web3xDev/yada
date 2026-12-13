// Runs before `npm publish` (prepublishOnly). A build without
// ../blueprint/plutus.json bundles no channel validator, so the published
// package would never open a payment channel. Stop the publish in that case.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const built = readFileSync(resolve(here, "..", "dist", "channel-code.generated.js"), "utf-8");
if (/channelCode\s*=\s*null/.test(built)) {
  console.error("No yada_channel validator in dist/: run `just build` at the repo root first (it writes blueprint/plutus.json), then publish again.");
  process.exit(1);
}
console.log("dist/ bundles the yada_channel validator: ready to publish.");
