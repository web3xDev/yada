import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Yada } from "../src/index.js";
import { type Fake, fakeScheme, startFakeYada, TX } from "./fake-yada.js";

let fake: Fake;
beforeAll(async () => {
  fake = await startFakeYada();
});
afterAll(() => fake.server.close());

describe("SDK, paying each request", () => {
  it("lists routes for free, without a wallet", async () => {
    const yada = new Yada({ baseUrl: fake.base, mnemonic: "" });
    expect(Object.keys((await yada.routes()).routes)).toContain("GET /api/agent/staking");
  });

  it("pays on 402 and returns the data with the payment receipt", async () => {
    const yada = new Yada({ baseUrl: fake.base, credits: false, scheme: fakeScheme });
    const before = fake.paid.length;
    const r = await yada.staking(3);
    expect(r.data.pools).toHaveLength(3);
    expect(r.payment?.transaction).toBe(TX);
    expect(r.payment?.explorer).toBe(`https://preprod.cardanoscan.io/transaction/${TX}`);
    expect(fake.paid.length).toBe(before + 1);
    expect(fake.paid.at(-1)).toMatchObject({ payload: { transaction: "signed-by-test" }, accepted: { asset: "lovelace" } });
  });

  it("quote and ask send their parameters", async () => {
    const yada = new Yada({ baseUrl: fake.base, credits: false, scheme: fakeScheme });
    expect((await yada.quote(25)).data.adaIn).toBe(25);
    expect((await yada.quote(25)).data.symbol).toBe("tUSDM");
    expect((await yada.quote(5, "MIN")).data.symbol).toBe("MIN");
    expect((await yada.ask("best pool?")).data.answer).toBe("You asked: best pool?");
  });

  it("signs once more when Yada refuses a payment at its check", async () => {
    const yada = new Yada({ baseUrl: fake.base, credits: false, scheme: fakeScheme, retryDelayMs: 1 });
    fake.refuse = 1;
    const r = await yada.staking(1);
    expect(r.payment?.transaction).toBe(TX);
  });

  it("gives up after one retry", async () => {
    const yada = new Yada({ baseUrl: fake.base, credits: false, scheme: fakeScheme, retryDelayMs: 1 });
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
      const yada = new Yada({ baseUrl: fake.base, credits: false, scheme: fakeScheme, maxAdaPerRequest: 1 });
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
    const yada = new Yada({ baseUrl: fake.base, credits: false, scheme: fakeScheme });
    await expect(yada.call("/api/agent/ask")).rejects.toThrow(/400: Add your question/);
  });
});

describe("SDK, prepaid credits", () => {
  const fresh = () => new Yada({ baseUrl: fake.base, scheme: fakeScheme, creditsFile: join(mkdtempSync(join(tmpdir(), "c-")), "c.json") });

  it("buys a pack on the first call, then spends a credit per call with no new payment", async () => {
    const yada = fresh();
    const before = fake.paid.length;
    const first = await yada.staking(2);
    expect(first.data.pools).toHaveLength(2);
    expect(first.payment?.transaction).toBe(TX);
    expect(first.credits).toEqual({ left: 2, bought: 3 });
    expect(fake.paid.length).toBe(before + 1);

    const second = await yada.quote(5);
    expect(second.data.adaIn).toBe(5);
    expect(second.payment).toBeNull();
    expect(second.credits).toEqual({ left: 1 });
    expect(fake.paid.length).toBe(before + 1);
    expect(await yada.creditsLeft()).toBe(1);
  });

  it("buys the next pack when the credits run out", async () => {
    const yada = fresh();
    const before = fake.paid.length;
    for (let i = 0; i < 3; i++) await yada.staking(1);
    expect(fake.paid.length).toBe(before + 1);
    const next = await yada.staking(1);
    expect(next.credits).toEqual({ left: 2, bought: 3 });
    expect(fake.paid.length).toBe(before + 2);
  });

  it("keeps the token between runs", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "c-")), "c.json");
    await new Yada({ baseUrl: fake.base, scheme: fakeScheme, creditsFile: file }).staking(1);
    const before = fake.paid.length;
    const again = await new Yada({ baseUrl: fake.base, scheme: fakeScheme, creditsFile: file }).staking(1);
    expect(again.payment).toBeNull();
    expect(again.credits).toEqual({ left: 1 });
    expect(fake.paid.length).toBe(before);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("checks a bad request before buying anything", async () => {
    const yada = fresh();
    const before = fake.paid.length;
    await expect(yada.call("/api/agent/ask")).rejects.toThrow(/400: Add your question/);
    expect(fake.paid.length).toBe(before);
  });

  it("pays per request when Yada sells no credits", async () => {
    fake.noCredits = true;
    try {
      const r = await fresh().staking(1);
      expect(r.payment?.transaction).toBe(TX);
      expect(r.credits).toBeNull();
    } finally {
      fake.noCredits = false;
    }
  });
});
