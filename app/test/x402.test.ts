import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

vi.mock("../src/chain", () => ({ getChain: () => null }));
const bestStakingPools = vi.fn(async (_net: string, _count: number): Promise<unknown[]> => []);
vi.mock("../src/data", () => ({
  KOIOS: { preprod: "https://preprod.koios.rest/api/v1" },
  koiosToken: () => undefined,
  bestStakingPools: (net: string, count: number) => bestStakingPools(net, count),
}));

const TREASURY =
  "addr_test1qqxk6e7cnpk773hdqlnw84ar4wtwqzldwyace9p2kjgqldc0rshzumdu6hnt8t7r0x2algw6vdrhqaq7e4wgkdu95ndqepy83t";
process.env.YADA_TREASURY = TREASURY;
process.env.YADA_DATA_DIR = mkdtempSync(join(tmpdir(), "yada-credits-"));
process.env.YADA_CREDITS_PER_PACK = "3";
const { agentApi } = await import("../src/x402");
const credits = await import("../src/credits");

// Calls the handler directly with a web Request, as the Next.js route does.
const base = "http://localhost";
const fetch = (url: string, init?: RequestInit) => agentApi(new Request(url, init));

describe("agent API (x402)", () => {
  it("lists its paid routes for free", async () => {
    const res = await fetch(`${base}/api/agent`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body.routes)).toContain("GET /api/agent/staking");
    expect(Object.keys(body.routes)).toContain("GET /api/agent/ask");
  });

  it("asks for payment to the treasury before answering", async () => {
    const res = await fetch(`${base}/api/agent/staking`);
    expect(res.status).toBe(402);
    const header = res.headers.get("payment-required");
    expect(header).toBeTruthy();
    const required = JSON.parse(Buffer.from(header!, "base64").toString("utf-8"));
    expect(required.accepts.length).toBe(2);
    for (const a of required.accepts) {
      expect(a.network).toBe("cardano:preprod");
      expect(a.payTo).toBe(TREASURY);
      expect(a.extra.confirmationPolicy.l1Confirmations).toBe(0);
    }
    expect(required.accepts.map((a: { asset: string }) => a.asset)).toContain("lovelace");
  });

  it("rejects a forged payment", async () => {
    const fake = Buffer.from(JSON.stringify({ x402Version: 2, payload: {}, accepted: {} })).toString("base64");
    const res = await fetch(`${base}/api/agent/staking`, { headers: { "payment-signature": fake } });
    expect(res.status).not.toBe(200);
  });

  it("checks the question before asking for payment", async () => {
    expect((await fetch(`${base}/api/agent/ask`)).status).toBe(400);
    expect((await fetch(`${base}/api/agent/ask?q=${"x".repeat(1001)}`)).status).toBe(400);
    delete process.env.ANTHROPIC_API_KEY;
    expect((await fetch(`${base}/api/agent/ask?q=hi`)).status).toBe(503);
    process.env.ANTHROPIC_API_KEY = "test";
    expect((await fetch(`${base}/api/agent/ask?q=hi`)).status).toBe(402);
    expect((await fetch(`${base}/api/agent/quote?ada=-1`)).status).toBe(400);
  });

  it("404s unknown routes", async () => {
    expect((await fetch(`${base}/api/agent/nope`)).status).toBe(404);
  });
});

describe("prepaid credits", () => {
  const withToken = (token: string) => ({ headers: { "x-yada-credits": token } });

  it("sells a pack for 10 ADA through x402", async () => {
    const index = await (await fetch(`${base}/api/agent`)).json();
    expect(index.credits).toMatchObject({ buy: "GET /api/agent/credits", price: "10 ADA", requests: 3 });
    expect(index.credits.perRequest).toMatchObject({ "GET /api/agent/staking": 1, "GET /api/agent/ask": 30 });
    const res = await fetch(`${base}/api/agent/credits`);
    expect(res.status).toBe(402);
    const required = JSON.parse(Buffer.from(res.headers.get("payment-required")!, "base64").toString("utf-8"));
    expect(required.accepts).toHaveLength(1);
    expect(required.accepts[0]).toMatchObject({ asset: "lovelace", amount: "10000000", payTo: TREASURY });
  });

  it("answers with a token instead of a payment, one credit each", async () => {
    const { token, credits: n } = credits.issue({ payer: "addr_test1agent", transaction: "tx1" });
    expect(n).toBe(3);
    const res = await fetch(`${base}/api/agent/staking?count=2`, withToken(token));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-yada-credits-left")).toBe("2");
    expect(await res.json()).toMatchObject({ network: "preprod", pools: [] });
    expect(credits.balance(token)).toBe(2);
    const bal = await fetch(`${base}/api/agent/credits/balance`, withToken(token));
    expect(await bal.json()).toEqual({ credits: 2 });
  });

  it("asks for payment again once the pack is used up", async () => {
    const { token } = credits.issue({});
    for (let i = 0; i < 3; i++) expect((await fetch(`${base}/api/agent/staking`, withToken(token))).status).toBe(200);
    const res = await fetch(`${base}/api/agent/staking`, withToken(token));
    expect(res.status).toBe(402);
    expect(res.headers.get("x-yada-credits-left")).toBe("0");
  });

  it("asks for payment when a token has too few credits for a question", async () => {
    process.env.ANTHROPIC_API_KEY = "test";
    const { token } = credits.issue({}); // 3 credits; a question takes 30
    const res = await fetch(`${base}/api/agent/ask?q=hi`, withToken(token));
    expect(res.status).toBe(402);
    expect(res.headers.get("x-yada-credits-left")).toBe("3");
    expect(credits.balance(token)).toBe(3);
    const accepts = (r: Response) =>
      JSON.parse(Buffer.from(r.headers.get("payment-required")!, "base64").toString("utf-8")).accepts as {
        asset: string;
        amount: string;
      }[];
    const usdm = (r: Response) => BigInt(accepts(r).find((a) => a.asset !== "lovelace")!.amount);
    const ada = (r: Response) => accepts(r).find((a) => a.asset === "lovelace")!.amount;
    const cheap = await fetch(`${base}/api/agent/staking`);
    expect(usdm(res)).toBe(usdm(cheap) * 50n); // $0.50 against $0.01
    expect(ada(res)).toBe("3000000");
    expect(ada(cheap)).toBe("1000000");
  });

  it("treats an unknown token like no token", async () => {
    expect((await fetch(`${base}/api/agent/staking`, withToken("yada_nope"))).status).toBe(402);
    expect((await fetch(`${base}/api/agent/credits/balance`, withToken("yada_nope"))).status).toBe(404);
    expect((await fetch(`${base}/api/agent/credits/balance`)).status).toBe(400);
  });

  it("does not take a credit for a bad request or a failure on Yada's side", async () => {
    const { token } = credits.issue({});
    expect((await fetch(`${base}/api/agent/quote?ada=-1`, withToken(token))).status).toBe(400);
    bestStakingPools.mockRejectedValueOnce(new Error("Koios down"));
    const res = await fetch(`${base}/api/agent/staking`, withToken(token));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("Koios down"); // internal details stay in the log
    expect(credits.balance(token)).toBe(3);
  });

  it("keeps only a hash of the token on disk", () => {
    const { token } = credits.issue({ transaction: "tx2" });
    const disk = readFileSync(join(process.env.YADA_DATA_DIR!, "credits.json"), "utf-8");
    expect(disk).not.toContain(token);
    expect(disk).toContain("tx2");
  });
});
