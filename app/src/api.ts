import "./env";

import { chat, chatAvailable, type ChatTurn } from "./agent";
import { type Chain, execute, getChain, getProposal, proposalTx, type Session } from "./chain";
import { simpleChat } from "./fallback";
import { depositTx, identify, isConfirmed, setupTx, status, submitSigned, withdrawTx } from "./user";
import { agentApi } from "./x402";

// Yada's API, written against the standard web Request/Response so it doesn't
// depend on the web framework. Next.js (src/app/api/[...path]/route.ts) hands
// every /api/* request here:
//   /api/status, /api/chat, /api/confirm  the app's chat API (free)
//   /api/me/*                             wallet mode: the server prepares, the person's wallet signs
//   /api/agent/*                          the agent API other AI agents pay for per request (x402)

function send(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

async function readJson(req: Request): Promise<any> {
  const text = await req.text();
  if (text.length > 64_000) throw new Error("Request too large");
  return text ? JSON.parse(text) : {};
}

// A small per-IP budget on the chat API, so a public demo can't burn the key.
const hits = new Map<string, { n: number; since: number }>();
function allowed(ip: string, perHour = 40): boolean {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.since > 3_600_000) {
    hits.set(ip, { n: 1, since: now });
    return true;
  }
  h.n += 1;
  return h.n <= perHour;
}

async function walletApi(c: Chain, req: Request, url: URL): Promise<Response> {
  const tx = url.pathname.match(/^\/api\/me\/tx\/([0-9a-f]{64})$/);
  if (tx && req.method === "GET") return send(200, { confirmed: await isConfirmed(c, tx[1]) });
  if (req.method !== "POST") return send(404, { error: "Not found" });
  const body = await readJson(req);
  if (url.pathname === "/api/me/submit") return send(200, await submitSigned(c, body.tx, body.witness));
  const user = identify(c, body.wallet);
  if (typeof user === "string") return send(400, { error: user });
  const s: Session = { ...c, user };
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
      return send(200, {
        ai: chatAvailable(),
        chain: Boolean(c),
        demo: Boolean(c?.demo),
        network: c?.env.network ?? null,
      });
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
      if (chatAvailable()) return send(200, await chat(history, session?.user));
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
      return send(200, await execute(c, String(body.id)));
    }

    // Wallet mode: the server prepares, the person's own wallet signs.
    if (url.pathname === "/api/me" || url.pathname.startsWith("/api/me/")) {
      if (!allowed(`${ip}:me`, 240)) return send(429, { error: "Too many requests. Try again later." });
      const pending = getChain();
      if (!pending) return send(503, { error: "This server can't reach Cardano right now." });
      return await walletApi(await pending, req, url);
    }

    if (url.pathname === "/api/agent" || url.pathname.startsWith("/api/agent/")) return await agentApi(req, url);

    return send(404, { error: "Not found" });
  } catch (e) {
    console.error(e);
    return send(500, { error: e instanceof Error ? e.message : "Something went wrong" });
  }
}

/** The caller's address: the first x-forwarded-for hop (set by the host's proxy), else unknown. */
export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "?";
}
