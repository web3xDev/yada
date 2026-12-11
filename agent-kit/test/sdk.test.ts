import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Yada } from "../src/index.js";
import { type Fake, fakeScheme, startFakeYada, TX } from "./fake-yada.js";

let fake: Fake;
beforeAll(async () => {
  fake = await startFakeYada();
});
afterAll(() => fake.server.close());

describe("SDK", () => {
  it("lists routes for free, without a wallet", async () => {
    const yada = new Yada({ baseUrl: fake.base, mnemonic: "" });
    expect(Object.keys((await yada.routes()).routes)).toContain("GET /api/agent/staking");
  });

  it("pays on 402 and returns the data with the payment receipt", async () => {
    const yada = new Yada({ baseUrl: fake.base, scheme: fakeScheme });
    const before = fake.paid.length;
    const r = await yada.staking(3);
    expect(r.data.pools).toHaveLength(3);
    expect(r.payment?.transaction).toBe(TX);
    expect(r.payment?.explorer).toBe(`https://preprod.cardanoscan.io/transaction/${TX}`);
    expect(fake.paid.length).toBe(before + 1);
    expect(fake.paid.at(-1)).toMatchObject({ payload: { transaction: "signed-by-test" }, accepted: { asset: "lovelace" } });
  });

  it("quote and ask send their parameters", async () => {
    const yada = new Yada({ baseUrl: fake.base, scheme: fakeScheme });
    expect((await yada.quote(25)).data.adaIn).toBe(25);
    expect((await yada.ask("best pool?")).data.answer).toBe("You asked: best pool?");
  });

  it("signs once more when Yada refuses a payment at its check", async () => {
    const yada = new Yada({ baseUrl: fake.base, scheme: fakeScheme, retryDelayMs: 1 });
    fake.refuse = 1;
    const r = await yada.staking(1);
    expect(r.payment?.transaction).toBe(TX);
  });

  it("gives up after one retry", async () => {
    const yada = new Yada({ baseUrl: fake.base, scheme: fakeScheme, retryDelayMs: 1 });
    fake.refuse = 5;
    try {
      await expect(yada.staking(1)).rejects.toThrow(/402: Payment was not accepted/);
    } finally {
      fake.refuse = 0;
    }
  });

  it("refuses to pay more than the cap", async () => {
    fake.price.amount = "2000000";
    try {
      const yada = new Yada({ baseUrl: fake.base, scheme: fakeScheme, maxAdaPerRequest: 1 });
      const before = fake.paid.length;
      await expect(yada.staking(1)).rejects.toThrow();
      expect(fake.paid.length).toBe(before);
    } finally {
      fake.price.amount = "1000000";
    }
  });

  it("explains a missing wallet instead of crashing", async () => {
    const saved = { a: process.env.AGENT_MNEMONIC, m: process.env.MNEMONIC };
    delete process.env.AGENT_MNEMONIC;
    delete process.env.MNEMONIC;
    try {
      const yada = new Yada({ baseUrl: fake.base });
      expect(yada.canPay).toBe(false);
      await expect(yada.staking()).rejects.toThrow(/AGENT_MNEMONIC/);
    } finally {
      if (saved.a !== undefined) process.env.AGENT_MNEMONIC = saved.a;
      if (saved.m !== undefined) process.env.MNEMONIC = saved.m;
    }
  });

  it("surfaces Yada's error message", async () => {
    const yada = new Yada({ baseUrl: fake.base, scheme: fakeScheme });
    await expect(yada.call("/api/agent/ask")).rejects.toThrow(/400: Add your question/);
  });
});
