// Data & inference: facts Yada reads from the chain and serves both to people
// (free, in the app) and to other agents (paid per request, see x402.ts).
// Facts, not advice: every figure says where it comes from.

export const KOIOS = {
  preprod: "https://preprod.koios.rest/api/v1",
  preview: "https://preview.koios.rest/api/v1",
  mainnet: "https://api.koios.rest/api/v1",
} as const;

export type Network = keyof typeof KOIOS;

type Cached<T> = { at: number; value: T };
const cache = new Map<string, Cached<unknown>>();

async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key) as Cached<T> | undefined;
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** Optional Koios API key (koios.rest): sent as a Bearer token for higher rate limits. Blank: public tier. */
export function koiosToken(): string | undefined {
  return (process.env.KOIOS_API_KEY ?? "").trim() || undefined;
}

function koiosHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = koiosToken();
  return token ? { ...extra, authorization: `Bearer ${token}` } : extra;
}

async function koios<T>(network: Network, path: string): Promise<T> {
  const res = await fetch(`${KOIOS[network]}/${path}`, { headers: koiosHeaders(), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Koios ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export type StakingPool = {
  poolId: string;
  ticker: string | null;
  /** Pool's cut of rewards, 0–1. */
  margin: number;
  /** Fixed fee per epoch, in ADA. */
  fixedCostAda: number;
  /** How full the pool is; above 100% rewards shrink. */
  saturationPct: number;
  /** Average return on stake over the last epochs, % per year. */
  avgRosPct: number;
  /** Blocks made over those epochs. */
  blocks: number;
  epochs: number;
};

type PoolListRow = {
  pool_id_bech32: string;
  ticker: string | null;
  margin: number | null;
  fixed_cost: string | null;
  active_stake: string | null;
};

type PoolHistoryRow = {
  epoch_no: number;
  saturation_pct: number | null;
  block_cnt: number | null;
  epoch_ros: number | null;
};

/**
 * Staking pools ranked by their recent return on stake (Koios), among
 * registered, active, unsaturated pools among the largest 25. Cached 10 minutes.
 */
export async function bestStakingPools(network: Network, count = 5): Promise<StakingPool[]> {
  return cached(`pools:${network}:${count}`, 10 * 60_000, async () => {
    const list = await koios<PoolListRow[]>(
      network,
      "pool_list?pool_status=eq.registered&select=pool_id_bech32,ticker,margin,fixed_cost,active_stake&active_stake=gt.0&limit=1000",
    );
    // Koios returns active_stake as text, so sort numerically here.
    list.sort((a, b) => (BigInt(b.active_stake ?? 0) > BigInt(a.active_stake ?? 0) ? 1 : -1));
    // The 25 largest pools: they make blocks every epoch, so their return on
    // stake (which already nets out margin and fixed cost) is meaningful.
    const candidates = list.slice(0, 25);
    const rows = await Promise.all(
      candidates.map(async (p) => {
        const history = await koios<PoolHistoryRow[]>(
          network,
          `pool_history?_pool_bech32=${p.pool_id_bech32}&limit=6&order=epoch_no.desc`,
        ).catch(() => [] as PoolHistoryRow[]);
        const done = history.slice(1); // the current epoch is still running
        const ros = done.map((h) => h.epoch_ros ?? 0);
        return {
          poolId: p.pool_id_bech32,
          ticker: p.ticker,
          margin: p.margin ?? 0,
          fixedCostAda: Number(p.fixed_cost ?? 0) / 1e6,
          saturationPct: history[0]?.saturation_pct ?? 0,
          avgRosPct: ros.length ? round(ros.reduce((a, b) => a + b, 0) / ros.length, 2) : 0,
          blocks: done.reduce((a, h) => a + (h.block_cnt ?? 0), 0),
          epochs: done.length,
        } satisfies StakingPool;
      }),
    );
    // Prefer pools that actually made blocks (and so paid rewards) lately.
    const producing = rows.filter((p) => p.blocks > 0);
    return (producing.length >= count ? producing : rows)
      .filter((p) => p.saturationPct < 90)
      .sort((a, b) => b.avgRosPct - a.avgRosPct || a.margin - b.margin)
      .slice(0, count);
  }).then((all) => all.slice(0, count));
}

/** Whether a stake address is registered, and where it delegates. */
export async function stakeStatus(
  network: Network,
  rewardAddress: string,
): Promise<{ registered: boolean; poolId: string | null; rewardsAda: number }> {
  const res = await fetch(`${KOIOS[network]}/account_info`, {
    method: "POST",
    headers: koiosHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({ _stake_addresses: [rewardAddress] }),
    signal: AbortSignal.timeout(20_000),
  });
  const rows = (await res.json()) as { status: string; delegated_pool: string | null; rewards_available: string }[];
  const row = rows[0];
  return {
    registered: row?.status === "registered",
    poolId: row?.delegated_pool ?? null,
    rewardsAda: Number(row?.rewards_available ?? 0) / 1e6,
  };
}

export function round(x: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}
