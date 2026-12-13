// Prepaid credits for the agent API. One x402 payment of 10 ADA buys a pack of
// credits (100 by default), so a data request costs about 0.1 ADA instead of the
// ~1 ADA that every separate Cardano payment needs (the minimum an output must
// hold); a question to the AI takes 50. The agent gets a secret token and sends
// it with later requests; each one takes its credits. Only a hash of the token is stored.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** The header an agent sends its token in. */
export const CREDITS_HEADER = "x-yada-credits";
/** The header Yada answers with: credits left on that token. */
export const CREDITS_LEFT_HEADER = "x-yada-credits-left";

export function packSize(): number {
  const n = Number(process.env.YADA_CREDITS_PER_PACK ?? 100);
  return Number.isInteger(n) && n > 0 ? n : 100;
}

type Entry = { left: number; bought: number; payer?: string; transaction?: string; created: string };

let store: Record<string, Entry> | null = null;
let storePath = "";

const file = () => resolve(process.env.YADA_DATA_DIR ?? "data", "credits.json");
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

function load(): Record<string, Entry> {
  const path = file();
  if (store && storePath === path) return store;
  storePath = path;
  try {
    store = existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as Record<string, Entry>) : {};
  } catch {
    // A damaged file must not take the agent API down; start afresh beside it.
    store = {};
  }
  return store;
}

function save(): void {
  const path = file();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n");
  renameSync(tmp, path);
}

/**
 * Called once a pack's payment has settled: a new token with a full pack.
 * `credits` is less only for a make-good (a paid request that failed after
 * its payment went through gets one free retry).
 */
export function issue(
  payment: { payer?: string; transaction?: string },
  credits = packSize(),
): { token: string; credits: number } {
  const s = load();
  const token = `yada_${randomBytes(24).toString("base64url")}`;
  s[hash(token)] = { left: credits, bought: credits, ...payment, created: new Date().toISOString() };
  save();
  return { token, credits };
}

/** Takes `n` credits (default 1). Returns the credits left after it, or null if the token is unknown or has fewer than `n`. */
export function spend(token: string, n = 1): number | null {
  const e = load()[hash(token)];
  if (!e || e.left < n) return null;
  e.left -= n;
  save();
  return e.left;
}

/** Gives `n` credits back (default 1; the request failed on Yada's side). */
export function refund(token: string, n = 1): number | null {
  const e = load()[hash(token)];
  if (!e) return null;
  e.left = Math.min(e.bought, e.left + n);
  save();
  return e.left;
}

/** Credits left on a token, or null if Yada does not know it. */
export function balance(token: string): number | null {
  return load()[hash(token)]?.left ?? null;
}
