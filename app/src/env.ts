import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";

// Loads the shared connection vars (the .env seam) before anything reads them.
// Paths are relative to app/, where the server runs. Earlier files win.
for (const path of ["../.env", ".env.local", ".env", "../off-chain/.env.local"]) {
  if (existsSync(/*turbopackIgnore: true*/ path)) loadDotenv({ path, override: false, quiet: true });
}
