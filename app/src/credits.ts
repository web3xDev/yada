// Prepaid credits for the agent API. One x402 payment of 1 ADA buys a pack of
// requests (10 by default), so a request costs about 0.1 ADA (about 1 cent) instead of the
// ~1 ADA that every separate Cardano payment needs (the minimum an output must
// hold). The agent gets a secret token and sends it with later requests; each
// one takes a credit. Only a hash of the token is stored.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** The header an agent sends its token in. */
export const CREDITS_HEADER = "x-yada-credits";
/** The header Yada answers with: credits left on that token. */
export const CREDITS_LEFT_HEADER = "x-yada-credits-left";

export function packSize(): number {
  const n = Number(process.env.YADA_CREDITS_PER_PACK ?? 10);
  return Number.isInteger(n) && n > 0 ? n : 10;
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

/** Takes one credit. Returns the credits left after it, or null if the token is unknown or empty. */
export function spend(token: string): number | null {
  const e = load()[hash(token)];
  if (!e || e.left <= 0) return null;
  e.left -= 1;
  save();
  return e.left;
}

/** Gives a credit back (the request failed on Yada's side). */
export function refund(token: string): number | null {
  const e = load()[hash(token)];
  if (!e) return null;
  e.left = Math.min(e.bought, e.left + 1);
  save();
  return e.left;
}

/** Credits left on a token, or null if Yada does not know it. */
export function balance(token: string): number | null {
  return load()[hash(token)]?.left ?? null;
}
