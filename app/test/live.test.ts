import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, describe, expect, it } from "vitest";

// A stand-in for the hosted Yada: it has an AI key and echoes what it gets.
const seen: { path: string; body: string }[] = [];
const hosted: Server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  seen.push({ path: req.url ?? "", body: Buffer.concat(chunks).toString() });
  res.writeHead(200, { "content-type": "application/json" });
  res.end(req.url === "/api/status" ? JSON.stringify({ ai: true, demo: true, network: "preprod" }) : '{"reply":"from the live Yada","proposals":[]}');
});
await new Promise<void>((r) => hosted.listen(0, r));
process.env.YADA_LIVE_URL = `http://localhost:${(hosted.address() as AddressInfo).port}/`;
const live = await import("../src/live");
afterAll(() => hosted.close());

// The local Yada, reduced to its live-mode step: forward, else answer itself with the same body.
const handled: string[] = [];
async function local(path: string, body: unknown) {
  const text = JSON.stringify(body);
  if (live.livePath(path.split("?")[0]) && (await live.liveStatus(true))) {
    const answer = await live.forward("POST", path, text);
    if (answer) return answer.json();
  }
  handled.push(text);
  return { reply: "simulated", proposals: [] };
}

describe("live mode", () => {
  it("sends chat and wallet requests, and only those, to the hosted Yada", () => {
    expect(live.liveUrl().endsWith("/")).toBe(false);
    for (const p of ["/api/chat", "/api/confirm", "/api/me", "/api/me/setup", "/api/me/tx/ab"]) expect(live.livePath(p)).toBe(true);
    for (const p of ["/api/status", "/api/agent/staking", "/api/mex", "/app"]) expect(live.livePath(p)).toBe(false);
  });

  it("is off without the hosted Yada's AI, or when asked", async () => {
    expect(await live.liveStatus(false)).toBeNull();
    process.env.YADA_LIVE = "off";
    expect(await live.liveStatus(true)).toBeNull();
    delete process.env.YADA_LIVE;
  });

  it("hands the request to the hosted Yada and returns its answer", async () => {
    expect(await live.liveStatus(true)).toEqual({ ai: true, demo: true, network: "preprod" });
    const reply = await local("/api/chat", { messages: [{ role: "user", content: "swap 10 ada" }] });
    expect(reply.reply).toBe("from the live Yada");
    expect(seen.at(-1)).toEqual({ path: "/api/chat", body: JSON.stringify({ messages: [{ role: "user", content: "swap 10 ada" }] }) });
  });

  it("answers locally, with the same request, when the hosted Yada is down", async () => {
    await new Promise<void>((r) => hosted.close(() => r()));
    hosted.closeAllConnections?.();
    const body = { messages: [{ role: "user", content: "balance" }] };
    const reply = await local("/api/chat", body);
    expect(reply.reply).toBe("simulated");
    expect(handled.at(-1)).toBe(JSON.stringify(body));
    // Marked down: the next request goes straight to the local answer.
    expect(await live.liveStatus(true)).toBeNull();
  });
});
