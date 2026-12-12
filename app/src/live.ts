// Live mode: a Yada run locally without an AI key hands its chat and wallet
// requests to the hosted Yada (YADA_LIVE_URL), whose AI key and demo wallet
// then serve them. The browser only ever talks to this local server, so no
// cross-site rules are involved. If the hosted Yada can't be reached, this
// server answers itself (simulated chat). YADA_LIVE=off turns it off.

/** Read on use: .env files load after this module does. */
export const liveUrl = () => (process.env.YADA_LIVE_URL || "https://yada-production-84acdd8a.up.railway.app").replace(/\/+$/, "");

/** Paths the hosted Yada answers in live mode: everything that needs the AI or its wallets. */
export const livePath = (p: string) => p === "/api/chat" || p === "/api/confirm" || p === "/api/me" || p.startsWith("/api/me/");

type LiveStatus = { ai: boolean; demo: boolean; network: string | null };
let live: LiveStatus | null = null;
let checkedAt = 0;
let checking: Promise<LiveStatus | null> | null = null;

/** The hosted Yada's status, re-checked every minute while down, every 10 minutes while up. */
export async function liveStatus(enabled: boolean): Promise<LiveStatus | null> {
  if (!enabled || process.env.YADA_LIVE === "off") return null;
  if (checking) return checking; // a check is under way: wait for its answer
  if (Date.now() - checkedAt < (live ? 600_000 : 60_000)) return live;
  checkedAt = Date.now();
  checking = (async () => {
    try {
      const r = await fetch(`${liveUrl()}/api/status`, { signal: AbortSignal.timeout(8_000) });
      const s = (await r.json()) as Partial<LiveStatus>;
      live = r.ok && s.ai === true ? { ai: true, demo: Boolean(s.demo), network: s.network ?? null } : null;
    } catch {
      live = null;
    }
    checking = null;
    return live;
  })();
  return checking;
}

/** Start checking right away, so the first page load already knows. */
export function warmUp(enabled: boolean) {
  void liveStatus(enabled);
}

/**
 * Hand one request to the hosted Yada and return its answer. `body` is the
 * request body, already read (the caller keeps it, to answer itself if this
 * fails). Returns null (and marks the hosted Yada down) when it can't be
 * reached. The visitor's own address is not forwarded: the hosted Yada sees
 * this machine's public address and applies its per-visitor limits to it.
 */
export async function forward(method: string, path: string, body: string): Promise<Response | null> {
  try {
    const r = await fetch(`${liveUrl()}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: method === "GET" || method === "HEAD" ? undefined : body,
      signal: AbortSignal.timeout(180_000),
    });
    if (r.status >= 502) throw new Error(`hosted Yada answered ${r.status}`);
    return new Response(await r.arrayBuffer(), {
      status: r.status,
      headers: { "content-type": r.headers.get("content-type") ?? "application/json; charset=utf-8" },
    });
  } catch (e) {
    console.error("Live Yada unreachable, answering locally:", e instanceof Error ? e.message : e);
    live = null;
    checkedAt = Date.now();
    return null;
  }
}
