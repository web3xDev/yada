import "./env";

import { chat, chatAvailable, type ChatTurn } from "./agent";
import { listAgents, openAgentTx, stopAgent } from "./agents";
import { type Chain, execute, getChain, getProposal, proposalTx, type Session } from "./chain";
import { publicError, UserError } from "./errors";
import { simpleChat } from "./fallback";
import { budgetLeft, chatQuotas, take, txQuotas } from "./limits";
import { forward, livePath, liveStatus, liveUrl, warmUp } from "./live";
import { depositTx, identify, isConfirmed, setupTx, status, submitSigned, withdrawTx } from "./user";
import { agentApi } from "./x402";

// Yada's API, written against the standard web Request/Response so it doesn't
// depend on the web framework. Next.js (src/app/api/[...path]/route.ts) hands
// every /api/* request here:
//   /api/status, /api/chat, /api/confirm  the app's chat API (free)
//   /api/me/*                             wallet mode: the server prepares, the person's wallet signs
//   /api/me/agents*                       "Connect an agent": give an AI agent a budget (agents.ts)
//   /api/agent/*                          the agent API other AI agents pay for per request (x402)

function send(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

// Request bodies are read once, up front, so a request handed to the live
// Yada (see live.ts) can still be answered here if that fails. A body over
// MAX_BODY is refused before it is read (by its content-length) or as soon as
// the stream passes the limit, so a huge upload is never held in memory.
export const MAX_BODY = 64_000;
const TOO_LARGE = () => new UserError("Request too large.", 413);
const bodies = new WeakMap<Request, string>();

export async function readBody(req: Request): Promise<string> {
  const kept = bodies.get(req);
  if (kept !== undefined) return kept;
  const declared = Number(req.headers.get("content-length"));
  if (declared > MAX_BODY) throw TOO_LARGE();
  let text = "";
  if (req.body) {
    const reader = req.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel().catch(() => {});
        throw TOO_LARGE();
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  }
  bodies.set(req, text);
  return text;
}

async function readJson(req: Request): Promise<any> {
  const text = await readBody(req);
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new UserError("The request isn't valid JSON.");
  }
}

// A small per-IP budget on the chat API, so a public demo can't burn the key.
// Expired entries are swept as new ones arrive, so the map can't grow forever.
const HOUR = 3_600_000;
const hits = new Map<string, { n: number; since: number }>();
let swept = 0;
export function allowed(ip: string, perHour = 40, now = Date.now()): boolean {
  if (now - swept > 60_000 || hits.size > 50_000) {
    for (const [k, h] of hits) if (now - h.since > HOUR) hits.delete(k);
    swept = now;
  }
  const h = hits.get(ip);
  if (!h || now - h.since > HOUR) {
    hits.set(ip, { n: 1, since: now });
    return true;
  }
  h.n += 1;
  return h.n <= perHour;
}

/** How many entries the rate limiter holds (for tests). */
export const rateLimitEntries = () => hits.size;

// What a person sees when their free messages or transactions for today are used up (always English).
const LIMIT_REPLIES = {
  guest:
    "That's all the free messages for today without a wallet. Connect your wallet (top right) for more, or come back tomorrow.",
  wallet: "That's all the free messages for today. Come back tomorrow and I'll be here.",
  tx: "That's all the free transactions for today. Try again tomorrow.",
};

const TX_PATHS = new Set(["/api/me/setup", "/api/me/deposit", "/api/me/withdraw", "/api/me/confirm"]);

async function walletApi(c: Chain, req: Request, url: URL, ip: string): Promise<Response> {
  const tx = url.pathname.match(/^\/api\/me\/tx\/([0-9a-f]{64})$/);
  if (tx && req.method === "GET") return send(200, { confirmed: await isConfirmed(c, tx[1]) });
  if (req.method !== "POST") return send(404, { error: "Not found" });
  const body = await readJson(req);
  if (url.pathname === "/api/me/submit") return send(200, await submitSigned(c, body.tx, body.witness));
  const user = identify(c, body.wallet);
  if (typeof user === "string") return send(400, { error: user });
  const s: Session = { ...c, user };
  // Each transaction Yada prepares counts toward the day's free transactions.
  if (TX_PATHS.has(url.pathname) && !take(txQuotas(ip, user.owner))) return send(429, { error: LIMIT_REPLIES.tx });
  switch (url.pathname) {
    case "/api/me":
      return send(200, await status(s, body.record));
    case "/api/me/setup":
      return send(200, await setupTx(s));
    case "/api/me/deposit":
      return send(200, { tx: await depositTx(s, body.ada) });
    case "/api/me/withdraw":
      return send(200, { tx: await withdrawTx(s, body.ada) });
    case "/api/me/confirm":
      return send(200, { tx: await proposalTx(s, String(body.id ?? "")) });
    case "/api/me/agents":
      return send(200, await listAgents(s));
    case "/api/me/agents/open":
      return send(200, await openAgentTx(s, body.agentKey, body.ada));
    case "/api/me/agents/stop":
      return send(200, await stopAgent(s, body.channel, body.signed));
    default:
      return send(404, { error: "Not found" });
  }
}

/** Answers one /api/* request. `ip` is the caller's address, for the rate limits. */
export async function handle(req: Request, ip = "?"): Promise<Response> {
  const url = new URL(req.url);
  try {
    if (url.pathname === "/api/status" && req.method === "GET") {
      const pending = getChain();
      const c = pending ? await pending : null;
      const viaLive = await liveStatus(!chatAvailable());
      return send(200, {
        ai: chatAvailable() || Boolean(viaLive),
        chain: Boolean(c),
        demo: viaLive ? viaLive.demo : Boolean(c?.demo),
        network: c?.env.network ?? null,
        live: viaLive ? liveUrl() : null,
      });
    }

    // No AI key here: the hosted Yada answers the chat and wallet requests.
    if (livePath(url.pathname) && (await liveStatus(!chatAvailable()))) {
      const answer = await forward(req.method, url.pathname + url.search, await readBody(req));
      if (answer) return answer;
    }

    if (url.pathname === "/api/chat" && req.method === "POST") {
      if (!allowed(ip)) return send(429, { error: "Too many messages. Try again later." });
      const body = await readJson(req);
      const history: ChatTurn[] = Array.isArray(body.messages)
        ? body.messages
            .filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
            .map((m: any) => ({ role: m.role, content: m.content }))
        : [];
      if (history.length === 0 || history.at(-1)!.role !== "user") {
        return send(400, { error: "Send the conversation, ending with your message." });
      }
      // With a connected wallet, Yada acts for that wallet; without, for the demo.
      let session: Session | null = null;
      const c = await getChain();
      if (c && body.wallet) {
        const user = identify(c, body.wallet);
        if (typeof user === "string") return send(400, { error: user });
        session = { ...c, user };
      } else if (c?.demo) {
        session = { ...c, user: c.demo.user };
      }
      if (chatAvailable() && budgetLeft()) {
        const wallet = body.wallet && session?.user.kind === "wallet" ? session.user.owner : undefined;
        if (!take(chatQuotas(ip, wallet))) {
          return send(200, { reply: LIMIT_REPLIES[wallet ? "wallet" : "guest"], proposals: [] });
        }
        try {
          return send(200, await chat(history, session?.user));
        } catch (e) {
          // The AI is out of budget or unreachable: answer in keyless mode instead.
          console.error("AI chat failed, falling back to keyless mode:", e);
          if (!session) throw e;
        }
      }
      if (!session) return send(200, { reply: "Connect your wallet (top right) and I'll help you with your ADA.", proposals: [] });
      return send(200, await simpleChat(session, history));
    }

    // Demo mode: the server signs for the shared demo wallet.
    if (url.pathname === "/api/confirm" && req.method === "POST") {
      if (!allowed(`${ip}:confirm`, 20)) return send(429, { error: "Too many transactions. Try again later." });
      const body = await readJson(req);
      const pending = getChain();
      const c = pending ? await pending : null;
      if (!c?.demo) return send(503, { error: "No demo wallet here. Connect your own wallet." });
      if (!getProposal(String(body.id ?? ""))) return send(404, { error: "This offer expired. Ask again." });
      if (!take(txQuotas(ip))) return send(429, { error: LIMIT_REPLIES.tx });
      return send(200, await execute(c, String(body.id)));
    }

    // Wallet mode: the server prepares, the person's own wallet signs.
    if (url.pathname === "/api/me" || url.pathname.startsWith("/api/me/")) {
      if (!allowed(`${ip}:me`, 240)) return send(429, { error: "Too many requests. Try again later." });
      const pending = getChain();
      if (!pending) return send(503, { error: "This server can't reach Cardano right now." });
      return await walletApi(await pending, req, url, ip);
    }

    if (url.pathname === "/api/agent" || url.pathname.startsWith("/api/agent/")) return await agentApi(req, url);

    return send(404, { error: "Not found" });
  } catch (e) {
    const { status, message } = publicError(e);
    return send(status, { error: message });
  }
}

/**
 * The caller's address, for the rate limits. The host's proxy (Railway's
 * edge) appends the address it saw to x-forwarded-for, after anything the
 * caller sent in that header themselves, so only the entries it added are
 * trusted: YADA_PROXY_HOPS of them (default 1), counted from the right.
 */
export function clientIp(req: Request): string {
  const hops = Math.max(1, Math.floor(Number(process.env.YADA_PROXY_HOPS)) || 1);
  const chain = (req.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (chain.length > 0) return chain[Math.max(0, chain.length - hops)];
  return req.headers.get("x-real-ip")?.trim() || "?";
}

// Find out early whether the live Yada is up, so the first page load already
// knows (not while Next.js builds, which also loads this module).
if (process.env.NEXT_PHASE !== "phase-production-build") warmUp(!chatAvailable());
