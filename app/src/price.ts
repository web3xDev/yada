// What one ADA is worth in dollars, so channel prices can be set in dollars.
//
// Agents paying through a channel pay in ADA, but Yada's prices are in
// dollars (an AI answer costs Yada dollars). So the ADA price of a request is
// its dollar price at the current ADA rate, refreshed at most once an hour.
//
// Safe by default:
// - A rate outside 0.01..100 dollars is ignored as wrong.
// - If no source answers, the last good rate is kept; with none yet, the
//   fallback rate (YADA_ADA_USD_FALLBACK, default 0.16).
// - YADA_ADA_USD fixes the rate and turns the lookup off.
// - An agent may have read the price a while ago, so Yada accepts the lowest
//   ADA price it asked for in the last day (the rate from the last day that
//   was highest). It never accepts less than that.

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const MIN_RATE = 0.01;
const MAX_RATE = 100;

type Source = { name: string; url: string; read: (body: unknown) => unknown };

const SOURCES: Source[] = [
  {
    name: "coingecko",
    url: "https://api.coingecko.com/api/v3/simple/price?ids=cardano&vs_currencies=usd",
    read: (b) => (b as { cardano?: { usd?: unknown } }).cardano?.usd,
  },
  {
    name: "kraken",
    url: "https://api.kraken.com/0/public/Ticker?pair=ADAUSD",
    // Kraken's last trade price: result.<pair>.c[0], a string.
    read: (b) => Object.values((b as { result?: Record<string, { c?: unknown[] }> }).result ?? {})[0]?.c?.[0],
  },
];

const valid = (r: number) => Number.isFinite(r) && r >= MIN_RATE && r <= MAX_RATE;

function envRate(name: string): number | null {
  const v = Number(process.env[name]);
  return process.env[name] && valid(v) ? v : null;
}

/** Rates seen in the last day, newest last. */
let history: { at: number; rate: number }[] = [];
let checkedAt = -Infinity; // never checked yet
let pending: Promise<void> | null = null;

async function fetchRate(fetcher: typeof fetch): Promise<number | null> {
  for (const s of SOURCES) {
    try {
      const res = await fetcher(s.url, { signal: AbortSignal.timeout(5_000), headers: { accept: "application/json" } });
      if (!res.ok) continue;
      const r = Number(s.read(await res.json()));
      if (valid(r)) return r;
    } catch {
      // Try the next source.
    }
  }
  return null;
}

async function refresh(now: number, fetcher: typeof fetch): Promise<void> {
  checkedAt = now;
  const r = await fetchRate(fetcher);
  if (r === null) {
    console.warn("[price] no ADA/USD rate source answered; keeping the last rate");
    return;
  }
  history.push({ at: now, rate: r });
  history = history.filter((h) => now - h.at <= DAY);
}

/** The current ADA rate in dollars, and the highest rate of the last day. */
export async function adaUsd(now = Date.now(), fetcher: typeof fetch = fetch): Promise<{ rate: number; highest: number }> {
  const fixed = envRate("YADA_ADA_USD");
  if (fixed !== null) return { rate: fixed, highest: fixed };
  if (now - checkedAt >= HOUR) {
    pending ??= refresh(now, fetcher).finally(() => (pending = null));
    await pending;
  }
  const recent = history.filter((h) => now - h.at <= DAY);
  const rate = recent.at(-1)?.rate ?? envRate("YADA_ADA_USD_FALLBACK") ?? 0.16;
  return { rate, highest: Math.max(rate, ...recent.map((h) => h.rate)) };
}

/** Dollars to lovelace at `rate`, rounded up to 0.001 ADA. */
export function toLovelace(usd: number, rate: number): bigint {
  // The small margin keeps float noise (0.016 / 0.16 = 0.10000000000000002) from rounding up.
  return BigInt(Math.ceil((usd / rate) * 1000 - 1e-6)) * 1000n;
}

/** For tests: forget every rate seen. */
export function resetPrices(): void {
  history = [];
  checkedAt = -Infinity;
  pending = null;
}
