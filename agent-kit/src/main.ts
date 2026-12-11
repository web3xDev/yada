import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** True when this module is the program being run (also through an npm bin link). */
export function isMain(moduleUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(realpathSync(entry)).href === moduleUrl;
  } catch {
    return false;
  }
}
