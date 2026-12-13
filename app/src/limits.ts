import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

// The free plan's daily limits, so the hosted chat can't run up the AI bill
// or the demo wallet. All of them reset at midnight UTC and are kept in
// app/data/usage.json (or YADA_DATA_DIR), so a deploy or restart doesn't
// hand out a fresh day.
//
//   - AI messages per visitor: fewer without a wallet (counted by address),
//     more with one (counted by wallet). A wallet address costs nothing to
//     make up, so every visitor also has one cap for all their wallets.
//   - Transactions per visitor: the ones Yada prepares or signs.
//   - Dollars for the whole server: what the free chat's AI calls cost,
//     worked out from the tokens each reply used. Past it, the chat answers
//     in keyless mode until the next day.

const num = (name: string, fallback: number): number => {
  const v = Number(process.env[name]);
  return process.env[name]?.trim() && Number.isFinite(v) && v >= 0 ? v : fallback;
};

/** Today's limits, read from the environment each time so tests and hosts can change them. */
export function limits() {
  return {
    /** AI messages a day for a visitor without a wallet, by address. */
    guestChats: num("YADA_FREE_CHATS_GUEST", 10),
    /** AI messages a day for a connected wallet. */
    walletChats: num("YADA_FREE_CHATS_WALLET", 30),
    /** AI messages a day from one address, whatever wallets it names. */
    addressChats: num("YADA_FREE_CHATS_PER_ADDRESS", 40),
    /** Transactions a day Yada prepares or signs, per wallet and per address. */
    transactions: num("YADA_FREE_TRANSACTIONS", 10),
    /** Dollars a day the free chat may spend on AI, for the whole server. */
    dailyUsd: num("YADA_AI_DAILY_USD", 1),
  };
}

// --- The store ----------------------------------------------------------------

type Usage = { day: string; usd: number; counts: Record<string, number> };

let usage: Usage | null = null;
let usagePath = "";

const file = () => resolve(process.env.YADA_DATA_DIR ?? "data", "usage.json");
const today = (now: number) => new Date(now).toISOString().slice(0, 10);

function load(now: number): Usage {
  const path = file();
  if (!usage || usagePath !== path) {
    usagePath = path;
    try {
      usage = existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as Usage) : null;
    } catch {
      usage = null; // Unreadable: start the day again rather than fail every request.
    }
  }
  const day = today(now);
  if (!usage || usage.day !== day || typeof usage.usd !== "number" || typeof usage.counts !== "object") {
    usage = { day, usd: 0, counts: {} };
  }
  return usage;
}

function save(): void {
  try {
    const path = file();
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify(usage) + "\n");
    renameSync(tmp, path);
  } catch (e) {
    // The limits still hold in memory; only a restart would reset them.
    console.error("Could not save usage.json:", e);
  }
}

// --- Quotas -------------------------------------------------------------------

/** One counter and its daily limit, e.g. `{ key: "chat:wallet:addr1…", limit: 30 }`. */
export type Quota = { key: string; limit: number };

/**
 * Takes one from every counter, or none if any of them is used up: then it
 * returns false. So a refused request never uses up another counter.
 */
export function take(quotas: Quota[], now = Date.now()): boolean {
  const u = load(now);
  if (quotas.some((q) => (u.counts[q.key] ?? 0) >= q.limit)) return false;
  for (const q of quotas) u.counts[q.key] = (u.counts[q.key] ?? 0) + 1;
  save();
  return true;
}

/** The counters an AI chat message uses: `wallet` is the connected wallet's address, if any. */
export function chatQuotas(ip: string, wallet?: string): Quota[] {
  const l = limits();
  return wallet
    ? [
        { key: `chat:wallet:${wallet}`, limit: l.walletChats },
        { key: `chat:ip:${ip}`, limit: l.addressChats },
      ]
    : [
        { key: `chat:guest:${ip}`, limit: l.guestChats },
        { key: `chat:ip:${ip}`, limit: l.addressChats },
      ];
}

/** The counters a transaction uses. */
export function txQuotas(ip: string, wallet?: string): Quota[] {
  const n = limits().transactions;
  const byIp = { key: `tx:ip:${ip}`, limit: n };
  return wallet ? [{ key: `tx:wallet:${wallet}`, limit: n }, byIp] : [byIp];
}

// --- The dollar cap -----------------------------------------------------------

// Dollars per million tokens: [input, output]. Cache writes are counted at
// 1.25x input and cache reads at 0.1x. A model not listed is counted at a
// high price, so the cap errs on the safe side.
const PRICES: Record<string, [number, number]> = {
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};
const UNKNOWN_PRICE: [number, number] = [10, 50];

export type TokenUsage = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
};

/** What one AI call cost, in dollars. */
export function costOf(model: string, u?: TokenUsage | null): number {
  if (!u) return 0;
  const [inp, out] = PRICES[model] ?? UNKNOWN_PRICE;
  const tokens =
    (u.input_tokens ?? 0) * inp +
    (u.cache_creation_input_tokens ?? 0) * inp * 1.25 +
    (u.cache_read_input_tokens ?? 0) * inp * 0.1 +
    (u.output_tokens ?? 0) * out;
  return tokens / 1_000_000;
}

/** Adds one AI call of the free chat to today's spend. */
export function spend(model: string, u: TokenUsage | null | undefined, now = Date.now()): void {
  const s = load(now);
  s.usd += costOf(model, u);
  save();
}

/** True while today's free-chat spend is under the cap. */
export function budgetLeft(now = Date.now()): boolean {
  return load(now).usd < limits().dailyUsd;
}

/** Today's spend in dollars (for logs and tests). */
export function spentToday(now = Date.now()): number {
  return load(now).usd;
}

/** Forgets the store in memory (tests). */
export function resetForTests(): void {
  usage = null;
  usagePath = "";
}
