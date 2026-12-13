import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { agentTokenString, channelScriptFor, parseAgentToken, publicKeyOfSeed } from "../src/channel.js";
import { voucherMessage, Yada } from "../src/index.js";
import { type Fake, fakeScheme, startFakeYada, testWallet, TX } from "./fake-yada.js";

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
    const yada = new Yada({ baseUrl: fake.base, channel: false, scheme: fakeScheme });
    const before = fake.paid.length;
    const r = await yada.staking(3);
    expect(r.data.pools).toHaveLength(3);
    expect(r.payment?.transaction).toBe(TX);
    expect(r.payment?.explorer).toBe(`https://preprod.cardanoscan.io/transaction/${TX}`);
    expect(fake.paid.length).toBe(before + 1);
    expect(fake.paid.at(-1)).toMatchObject({ payload: { transaction: "signed-by-test" }, accepted: { asset: "lovelace" } });
  });

  it("quote and ask send their parameters", async () => {
    const yada = new Yada({ baseUrl: fake.base, channel: false, scheme: fakeScheme });
    expect((await yada.quote(25)).data.adaIn).toBe(25);
    expect((await yada.quote(25)).data.symbol).toBe("tUSDM");
    expect((await yada.quote(5, "MIN")).data.symbol).toBe("MIN");
    expect((await yada.ask("best pool?")).data.answer).toBe("You asked: best pool?");
  });

  it("signs once more when Yada refuses a payment at its check", async () => {
    const yada = new Yada({ baseUrl: fake.base, channel: false, scheme: fakeScheme, retryDelayMs: 1 });
    fake.refuse = 1;
    const r = await yada.staking(1);
    expect(r.payment?.transaction).toBe(TX);
  });

  it("gives up after one retry", async () => {
    const yada = new Yada({ baseUrl: fake.base, channel: false, scheme: fakeScheme, retryDelayMs: 1 });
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
      const yada = new Yada({ baseUrl: fake.base, channel: false, scheme: fakeScheme, maxAdaPerRequest: 1 });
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
    const yada = new Yada({ baseUrl: fake.base, channel: false, scheme: fakeScheme });
    await expect(yada.call("/api/agent/ask")).rejects.toThrow(/400: Add your question/);
  });
});

// Needs the yada_channel validator bundled from ../blueprint/plutus.json (built by on-chain).
describe.skipIf(!channelScriptFor("11".repeat(28)))("SDK, paying through a Yada channel", () => {
  const file = () => join(mkdtempSync(join(tmpdir(), "c-")), "c.json");
  const fresh = (channelFile = file()) => {
    const wallet = testWallet(fake);
    const yada = new Yada({ baseUrl: fake.base, scheme: fakeScheme, channelWallet: wallet, channelFile });
    yada.seeDelayMs = 1;
    return { yada, wallet, channelFile };
  };

  it("opens a channel on the first call, then pays each call with a voucher and no transaction", async () => {
    const { yada, wallet } = fresh();
    const before = fake.paid.length;
    const first = await yada.staking(2);
    expect(first.data.pools).toHaveLength(2);
    expect(wallet.opened).toHaveLength(1);
    expect(first.payment?.transaction).toBe(wallet.opened[0].txHash);
    expect(first.channel).toMatchObject({ paid: "100000", left: "9900000" });

    const second = await yada.quote(5);
    expect(second.data.adaIn).toBe(5);
    expect(second.payment).toBeNull();
    expect(second.channel).toMatchObject({ paid: "200000", left: "9800000" });
    const ask = await yada.ask("best pool?");
    expect(ask.channel?.paid).toBe("5200000");
    expect(fake.paid.length).toBe(before); // no x402 payment at all
    expect(wallet.opened).toHaveLength(1);
    expect((await yada.channelStatus())?.paid).toBe("5200000");
  });

  it("locks a datum Yada can read: the agent's key, its address, the deadline", async () => {
    const { yada, wallet } = fresh();
    await yada.staking(1);
    const c = fake.chain.get(`${wallet.opened[0].txHash}#0`)!;
    // Constr 0 [bytes(32) agent key, address, int]
    expect(c.datum.startsWith("d8799f5820" + wallet.publicKey) || c.datum.startsWith("d879835820" + wallet.publicKey)).toBe(true);
  });

  it("waits for Yada to see a channel it just opened", async () => {
    const { yada } = fresh();
    fake.unseen = 3;
    expect((await yada.staking(1)).channel?.paid).toBe("100000");
    expect(fake.unseen).toBe(0);
  });

  it("remembers the channel between runs, in a file only this user can read", async () => {
    const { yada, wallet, channelFile } = fresh();
    await yada.staking(1);
    const again = new Yada({ baseUrl: fake.base, scheme: fakeScheme, channelWallet: wallet, channelFile });
    const r = await again.staking(1);
    expect(r.payment).toBeNull();
    expect(r.channel?.paid).toBe("200000");
    expect(wallet.opened).toHaveLength(1);
    expect(statSync(channelFile).mode & 0o777).toBe(0o600);
  });

  it("opens a new channel when Yada closed the old one, or when it is used up", async () => {
    const { yada, wallet } = fresh();
    await yada.staking(1);
    fake.closed.add(`${wallet.opened[0].txHash}#0`);
    const r = await yada.staking(1);
    expect(wallet.opened).toHaveLength(2);
    expect(r.channel?.paid).toBe("100000");
    // 10 ADA deposit, 0.1 paid: one question fits (5.1 ADA), the second needs a new channel.
    for (let i = 0; i < 2; i++) await yada.ask("q");
    expect(wallet.opened).toHaveLength(3);
  });

  it("is not charged for a bad request", async () => {
    const { yada, wallet } = fresh();
    await yada.staking(1);
    await expect(yada.call("/api/agent/ask")).rejects.toThrow(/400: Add your question/);
    expect((await yada.staking(1)).channel?.paid).toBe("200000");
    expect(wallet.opened).toHaveLength(1);
  });

  it("refuses to lock ADA in a script that is not the yada_channel validator", async () => {
    const wallet = testWallet(fake);
    const lying = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await fetch(input, init);
      if (!String(input).endsWith("/api/agent")) return res;
      const body = await res.json();
      body.channel.scriptHash = "22".repeat(28);
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const yada = new Yada({ baseUrl: fake.base, scheme: fakeScheme, channelWallet: wallet, channelFile: file(), fetch: lying });
    await expect(yada.staking(1)).rejects.toThrow(/refusing to lock ADA/);
    expect(wallet.opened).toHaveLength(0);
  });

  it("refunds channels after their deadline", async () => {
    const { yada, wallet, channelFile } = fresh();
    await yada.staking(1);
    expect((await yada.refund()).refunded).toEqual([]); // deadline not passed
    const all = JSON.parse(readFileSync(channelFile, "utf-8"));
    all[fake.base][0].expires = Date.now() - 3600_000;
    writeFileSync(channelFile, JSON.stringify(all));
    const r = await yada.refund();
    expect(r.refunded).toEqual([{ channel: `${wallet.opened[0].txHash}#0`, transaction: "ab".repeat(32) }]);
    expect((await yada.refund()).refunded).toEqual([]); // once only
  });

  it("pays per request when Yada takes no channels", async () => {
    fake.noChannels = true;
    try {
      const { yada, wallet } = fresh();
      const r = await yada.staking(1);
      expect(r.payment?.transaction).toBe(TX);
      expect(r.channel).toBeNull();
      expect(wallet.opened).toHaveLength(0);
    } finally {
      fake.noChannels = false;
    }
  });
});

describe.skipIf(!channelScriptFor("11".repeat(28)))("SDK, with an agent token from the Yada site (no mnemonic)", () => {
  /** What the site does: the owner's wallet locks the budget for a fresh agent key. */
  const siteAgent = (budget = 10_000_000n) => {
    const key = randomBytes(32).toString("hex");
    const channel = `${randomBytes(32).toString("hex")}#0`;
    const expires = Date.now() + 30 * 86_400_000;
    fake.chain.set(channel, { locked: budget, agentKey: publicKeyOfSeed(key), expires, datum: "" });
    const token = agentTokenString({ key, channel, yadaKeyHash: YADA, locked: budget.toString(), expires, url: fake.base });
    return { token, channel };
  };
  const YADA = "11".repeat(28);
  const file = () => join(mkdtempSync(join(tmpdir(), "t-")), "c.json");

  it("pays from the owner's budget with vouchers, using the Yada the token names", async () => {
    const { token, channel } = siteAgent();
    const yada = new Yada({ token, channelFile: file() });
    expect(yada.baseUrl).toBe(fake.base);
    expect(yada.canPay).toBe(true);
    const r = await yada.staking(1);
    expect(r).toMatchObject({ payment: null, channel: { channel, paid: "100000", left: "9900000" } });
    expect((await yada.ask("q")).channel?.paid).toBe("5100000");
    expect((await yada.channelStatus())?.paid).toBe("5100000");
  });

  it("carries on from Yada's total when the token is used in two places", async () => {
    const { token } = siteAgent();
    const a = new Yada({ token, channelFile: file() });
    const b = new Yada({ token, channelFile: file() });
    await a.staking(1);
    expect((await b.staking(1)).channel?.paid).toBe("200000");
    expect((await a.staking(1)).channel?.paid).toBe("300000");
  });

  it("stops at the budget and says what to do; never opens or refunds a channel", async () => {
    const { token } = siteAgent(5_200_000n);
    const yada = new Yada({ token, channelFile: file() });
    await yada.ask("q"); // 5 ADA
    await yada.staking(1); // 5.1
    await yada.staking(1); // 5.2
    await expect(yada.staking(1)).rejects.toThrow(/budget is used up.*Yada site/);
    expect((await yada.refund()).refunded).toEqual([]);
  });

  it("stops when the owner stopped it on the site", async () => {
    const { token, channel } = siteAgent();
    const yada = new Yada({ token, channelFile: file() });
    await yada.staking(1);
    fake.closed.add(channel);
    await expect(yada.staking(1)).rejects.toThrow(/stopped by its owner/);
  });

  it("refuses a damaged token, or one for another Yada", async () => {
    expect(() => new Yada({ token: "yada_agent_nonsense" })).toThrow(/damaged/);
    expect(() => new Yada({ token: "abc" })).toThrow(/starts with yada_agent_/);
    const key = randomBytes(32).toString("hex");
    const other = agentTokenString({ key, channel: `${"ab".repeat(32)}#0`, yadaKeyHash: "22".repeat(28), locked: "1", expires: 1, url: fake.base });
    await expect(new Yada({ token: other, channelFile: file() }).staking(1)).rejects.toThrow(/another Yada/);
    expect(parseAgentToken(other).yadaKeyHash).toBe("22".repeat(28));
  });
});

describe("channel building blocks", () => {
  it("voucher bytes match the on-chain test vector", () => {
    const bytes = voucherMessage({ txHash: "a1".repeat(32), outputIndex: 0 }, 3_000_000n);
    expect(Buffer.from(bytes).toString("hex")).toBe("594144412d4348414e4e454c2d5631" + "a1".repeat(32) + "00000000" + "00000000002dc6c0");
  });
});
