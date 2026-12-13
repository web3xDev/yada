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
const { agentApi } = await import("../src/x402");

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
    expect(body.channel).toBeNull(); // no MNEMONIC here: no channels, x402 per request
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

  it("prices a question higher than a data request", async () => {
    process.env.ANTHROPIC_API_KEY = "test";
    const accepts = (r: Response) =>
      JSON.parse(Buffer.from(r.headers.get("payment-required")!, "base64").toString("utf-8")).accepts as {
        asset: string;
        amount: string;
      }[];
    const usdm = (r: Response) => BigInt(accepts(r).find((a) => a.asset !== "lovelace")!.amount);
    const ada = (r: Response) => accepts(r).find((a) => a.asset === "lovelace")!.amount;
    const question = await fetch(`${base}/api/agent/ask?q=hi`);
    const cheap = await fetch(`${base}/api/agent/staking`);
    expect(usdm(question)).toBe(usdm(cheap) * 80n); // $0.80 against $0.01
    expect(ada(question)).toBe("5000000");
    expect(ada(cheap)).toBe("1000000");
  });

  it("404s unknown routes", async () => {
    expect((await fetch(`${base}/api/agent/nope`)).status).toBe(404);
  });
});
