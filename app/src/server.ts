import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";

import { chat, chatAvailable, type ChatTurn } from "./agent.js";
import { execute, getChain, getProposal } from "./chain.js";
import { simpleChat } from "./fallback.js";
import { agentApi } from "./x402.js";

// Yada's web server: the landing page (/), the app (/app), the chat API used
// by the app (free), and the agent API other AI agents pay for per request
// (/api/agent/*, x402).

for (const path of ["../.env", ".env.local", ".env", "../off-chain/.env.local"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const here = fileURLToPath(new URL(".", import.meta.url));
const publicDir = resolve(here, "..", "public");
const PORT = Number(process.env.PORT ?? 5173);

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
};

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  const json = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(json);
}

async function readJson(req: IncomingMessage): Promise<any> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64_000) throw new Error("Request too large");
    chunks.push(chunk as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf-8")) : {};
}

function serveStatic(res: ServerResponse, urlPath: string): boolean {
  const routes: Record<string, string> = { "/": "index.html", "/app": "app.html" };
  const rel = routes[urlPath] ?? urlPath.replace(/^\/+/, "");
  const file = normalize(join(publicDir, rel));
  if (!file.startsWith(publicDir) || !existsSync(file) || !statSync(file).isFile()) return false;
  res.writeHead(200, {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    "cache-control": extname(file) === ".html" ? "no-cache" : "public, max-age=3600",
  });
  res.end(readFileSync(file));
  return true;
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

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.socket.remoteAddress || "?";
  try {
    if (url.pathname === "/api/status" && req.method === "GET") {
      const pending = getChain();
      return send(res, 200, {
        ai: chatAvailable(),
        wallet: Boolean(pending),
        network: pending ? (await pending).env.network : null,
      });
    }

    if (url.pathname === "/api/chat" && req.method === "POST") {
      if (!allowed(ip)) return send(res, 429, { error: "Too many messages. Try again later." });
      const body = await readJson(req);
      const history: ChatTurn[] = Array.isArray(body.messages)
        ? body.messages
            .filter((m: any) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string")
            .map((m: any) => ({ role: m.role, content: m.content }))
        : [];
      if (history.length === 0 || history.at(-1)!.role !== "user") {
        return send(res, 400, { error: "Send the conversation, ending with your message." });
      }
      if (chatAvailable()) return send(res, 200, await chat(history));
      const pending = getChain();
      if (!pending) return send(res, 200, { reply: "Yada's wallet isn't set up on this server yet.", proposals: [] });
      return send(res, 200, await simpleChat(await pending, history));
    }

    if (url.pathname === "/api/confirm" && req.method === "POST") {
      if (!allowed(`${ip}:confirm`, 20)) return send(res, 429, { error: "Too many transactions. Try again later." });
      const body = await readJson(req);
      const pending = getChain();
      if (!pending) return send(res, 503, { error: "No wallet configured." });
      if (!getProposal(String(body.id ?? ""))) return send(res, 404, { error: "This offer expired. Ask again." });
      return send(res, 200, await execute(await pending, String(body.id)));
    }

    if (url.pathname === "/api/agent" || url.pathname.startsWith("/api/agent/")) return await agentApi(req, res, url);

    if (req.method === "GET" && serveStatic(res, url.pathname)) return;
    send(res, 404, { error: "Not found" });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e instanceof Error ? e.message : "Something went wrong" });
  }
});

server.listen(PORT, () => {
  console.log(`Yada is up: http://localhost:${PORT}  (app: /app, agent API: /api/agent)`);
  console.log(chatAvailable() ? "AI: Claude" : "AI: no ANTHROPIC_API_KEY, using simple keyless mode");
});
