import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

// /api/agent/ask costs Yada an AI call, so its payment must settle before
// the AI is asked. Here the x402 server is a stand-in: every request carries
// a "valid" payment, and settling succeeds or fails as the test says.

const order: string[] = [];
let settles = true;

vi.mock("../src/chain", () => ({ getChain: () => null }));
vi.mock("../src/data", () => ({
  KOIOS: { preprod: "https://preprod.koios.rest/api/v1" },
  koiosToken: () => undefined,
  bestStakingPools: async () => {
    order.push("handler");
    return [];
  },
}));
const ask = vi.fn(async (_q: string) => {
  order.push("handler");
  return { answer: "Stake with a low-fee pool.", model: "test" };
});
vi.mock("../src/agent", () => ({ ask: (q: string) => ask(q), chatAvailable: () => true }));
vi.mock("@x402/core/server", () => {
  class x402ResourceServer {
    register() {
      return this;
    }
  }
  class x402HTTPResourceServer {
    async initialize() {}
    async processHTTPRequest() {
      return {
        type: "payment-verified",
        paymentPayload: {},
        paymentRequirements: {},
        cancellationDispatcher: { cancel: async () => {} },
      };
    }
    async processSettlement() {
      order.push("settle");
      return settles
        ? { success: true, payer: "addr_test1agent", transaction: "tx-paid", headers: { "payment-response": "ok" } }
        : { success: false, response: { status: 402, headers: {}, body: { error: "payment failed to settle" } } };
    }
  }
  return { x402ResourceServer, x402HTTPResourceServer };
});

process.env.YADA_TREASURY =
  "addr_test1qqxk6e7cnpk773hdqlnw84ar4wtwqzldwyace9p2kjgqldc0rshzumdu6hnt8t7r0x2algw6vdrhqaq7e4wgkdu95ndqepy83t";
process.env.YADA_DATA_DIR = mkdtempSync(join(tmpdir(), "yada-settle-"));
const { agentApi } = await import("../src/x402");
const credits = await import("../src/credits");

const paid = (path: string) => agentApi(new Request(`http://localhost${path}`, { headers: { "payment-signature": "x" } }));

beforeEach(() => {
  order.length = 0;
  settles = true;
  ask.mockClear();
});

describe("paying for the AI", () => {
  it("settles the payment before asking the AI", async () => {
    const res = await paid("/api/agent/ask?q=where+to+stake");
    expect(res.status).toBe(200);
    expect(order).toEqual(["settle", "handler"]);
    expect((await res.json()).answer).toContain("pool");
  });

  it("never asks the AI when the payment fails to settle", async () => {
    settles = false;
    const res = await paid("/api/agent/ask?q=where+to+stake");
    expect(res.status).toBe(402);
    expect(ask).not.toHaveBeenCalled();
  });

  it("gives a free retry, without internal details, when the AI fails after payment", async () => {
    ask.mockRejectedValueOnce(new Error("anthropic 529 overloaded at /internal/path"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await paid("/api/agent/ask?q=where+to+stake");
    spy.mockRestore();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain("internal");
    expect(body.retry.header).toBe("x-yada-credits");
    expect(credits.balance(body.retry.token)).toBe(50); // enough for one more question
  });

  it("a question takes 50 credits, other routes 1", async () => {
    const { token } = credits.issue({}, 60);
    const withToken = (path: string) => agentApi(new Request(`http://localhost${path}`, { headers: { "x-yada-credits": token } }));
    const res = await withToken("/api/agent/ask?q=where+to+stake");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-yada-credits-left")).toBe("10");
    expect((await withToken("/api/agent/staking")).headers.get("x-yada-credits-left")).toBe("9");
    ask.mockRejectedValueOnce(new Error("overloaded"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await withToken("/api/agent/ask?q=where+to+stake");
    spy.mockRestore();
    expect(failed.status).toBe(500);
    expect(credits.balance(token)).toBe(9); // too few for a question: the token is left alone, a payment pays
  });

  it("cheap routes still answer first and settle after", async () => {
    const res = await paid("/api/agent/staking");
    expect(res.status).toBe(200);
    expect(order).toEqual(["handler", "settle"]);
  });
});
