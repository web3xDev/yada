import { describe, expect, it, vi } from "vitest";

// The chain fails with an internal error that must not reach the caller.
vi.mock("../src/chain", async (orig) => ({
  ...(await orig<typeof import("../src/chain")>()),
  getChain: () => Promise.reject(new Error("ECONNREFUSED /srv/secret/ogmios.sock")),
}));
vi.mock("../src/live", () => ({
  livePath: () => false,
  liveStatus: async () => null,
  liveUrl: () => "",
  forward: async () => null,
  warmUp: () => {},
}));

const api = await import("../src/api");
const { UserError, publicError, GENERIC_ERROR } = await import("../src/errors");

const req = (headers: Record<string, string>) => new Request("http://localhost/api/chat", { headers });

describe("client address for the rate limits", () => {
  it("uses the address the proxy appended, not one the caller wrote", () => {
    // The caller sent "1.2.3.4"; Railway's edge appended the real address.
    expect(api.clientIp(req({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" }))).toBe("203.0.113.9");
    expect(api.clientIp(req({ "x-forwarded-for": "203.0.113.9" }))).toBe("203.0.113.9");
  });

  it("counts YADA_PROXY_HOPS proxies from the right", () => {
    process.env.YADA_PROXY_HOPS = "2";
    try {
      expect(api.clientIp(req({ "x-forwarded-for": "1.2.3.4, 203.0.113.9, 10.0.0.1" }))).toBe("203.0.113.9");
      expect(api.clientIp(req({ "x-forwarded-for": "203.0.113.9" }))).toBe("203.0.113.9");
    } finally {
      delete process.env.YADA_PROXY_HOPS;
    }
  });

  it("falls back to x-real-ip, then unknown", () => {
    expect(api.clientIp(req({ "x-real-ip": "198.51.100.7" }))).toBe("198.51.100.7");
    expect(api.clientIp(req({}))).toBe("?");
  });

  it("a spoofed first value can't buy a fresh budget", () => {
    const real = "192.0.2.50";
    let ok = 0;
    for (let i = 0; i < 60; i++) {
      const ip = api.clientIp(req({ "x-forwarded-for": `10.9.${i}.1, ${real}` }));
      if (api.allowed(`${ip}:spoof-test`, 40)) ok++;
    }
    expect(ok).toBe(40);
  });

  it("forgets budgets an hour old", () => {
    const t0 = Date.now() + 10 * 3_600_000;
    for (let i = 0; i < 100; i++) api.allowed(`sweep-${i}`, 40, t0);
    const before = api.rateLimitEntries();
    api.allowed("sweep-late", 40, t0 + 3_600_001 + 60_001);
    expect(api.rateLimitEntries()).toBeLessThanOrEqual(before - 100 + 1);
  });
});

describe("request size", () => {
  it("refuses a large content-length before reading the body", async () => {
    const body = new ReadableStream({
      pull() {
        throw new Error("the body must not be read");
      },
    });
    const r = new Request("http://localhost/api/chat", {
      method: "POST",
      body,
      headers: { "content-length": String(api.MAX_BODY + 1) },
      duplex: "half",
    } as RequestInit);
    await expect(api.readBody(r)).rejects.toMatchObject({ status: 413 });
  });

  it("stops reading a stream once it passes the limit", async () => {
    let sent = 0;
    const chunk = new Uint8Array(16_000).fill(97);
    const body = new ReadableStream<Uint8Array>({
      pull(ctl) {
        sent += chunk.byteLength;
        ctl.enqueue(chunk);
        if (sent > 10_000_000) ctl.close();
      },
    });
    const r = new Request("http://localhost/api/chat", { method: "POST", body, duplex: "half" } as RequestInit);
    await expect(api.readBody(r)).rejects.toMatchObject({ status: 413 });
    expect(sent).toBeLessThan(api.MAX_BODY + 3 * chunk.byteLength);
  });

  it("answers 413 through the API, and reads a normal body", async () => {
    const big = await api.handle(
      new Request("http://localhost/api/chat", { method: "POST", body: "x".repeat(api.MAX_BODY + 1) }),
      "203.0.113.1",
    );
    expect(big.status).toBe(413);
    const ok = new Request("http://localhost/api/x", { method: "POST", body: '{"a":"ü"}' });
    expect(await api.readBody(ok)).toBe('{"a":"ü"}');
    expect(await api.readBody(ok)).toBe('{"a":"ü"}'); // kept for a second read
  });
});

describe("error messages", () => {
  it("shows a UserError, hides anything else", () => {
    expect(publicError(new UserError("Enter an amount of ADA."))).toEqual({ status: 400, message: "Enter an amount of ADA." });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(publicError(new Error("ECONNREFUSED /srv/secret"))).toEqual({ status: 500, message: GENERIC_ERROR });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("never sends an internal error's text to the caller", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await api.handle(new Request("http://localhost/api/status"), "203.0.113.2");
    spy.mockRestore();
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("secret");
    expect(JSON.parse(text).error).toBe(GENERIC_ERROR);
  });

  it("answers bad JSON with 400", async () => {
    const res = await api.handle(new Request("http://localhost/api/chat", { method: "POST", body: "{nope" }), "203.0.113.3");
    expect(res.status).toBe(400);
  });
});
