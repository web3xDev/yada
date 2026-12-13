import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

const L = await import("../src/limits");

const DAY = 86_400_000;
const t0 = Date.parse("2026-12-13T10:00:00Z");

beforeEach(() => {
  process.env.YADA_DATA_DIR = mkdtempSync(join(tmpdir(), "yada-limits-"));
  L.resetForTests();
});

describe("daily quotas", () => {
  it("a visitor without a wallet gets the guest messages, then is refused", () => {
    const ok = Array.from({ length: 15 }, () => L.take(L.chatQuotas("1.1.1.1"), t0)).filter(Boolean).length;
    expect(ok).toBe(10);
  });

  it("a wallet gets more, but made-up wallets can't pass the cap per address", () => {
    let ok = 0;
    for (let i = 0; i < 35; i++) if (L.take(L.chatQuotas("2.2.2.2", "addr_one"), t0)) ok++;
    expect(ok).toBe(30);
    // Fresh made-up wallets from the same address: only 10 more, to 40 in all.
    for (let i = 0; i < 20; i++) if (L.take(L.chatQuotas("2.2.2.2", `addr_fake${i}`), t0)) ok++;
    expect(ok).toBe(40);
  });

  it("a refused request uses up no other counter", () => {
    process.env.YADA_FREE_CHATS_GUEST = "1";
    try {
      expect(L.take(L.chatQuotas("3.3.3.3"), t0)).toBe(true);
      for (let i = 0; i < 5; i++) expect(L.take(L.chatQuotas("3.3.3.3"), t0)).toBe(false);
      // Only the one message counted toward the address's total.
      let ok = 0;
      for (let i = 0; i < 50; i++) if (L.take(L.chatQuotas("3.3.3.3", "addr_x"), t0)) ok++;
      expect(ok).toBe(30);
    } finally {
      delete process.env.YADA_FREE_CHATS_GUEST;
    }
  });

  it("transactions are counted per wallet and per address", () => {
    let ok = 0;
    for (let i = 0; i < 12; i++) if (L.take(L.txQuotas("4.4.4.4", "addr_w"), t0)) ok++;
    expect(ok).toBe(10);
    expect(L.take(L.txQuotas("5.5.5.5", "addr_w"), t0)).toBe(false); // same wallet, new address
    expect(L.take(L.txQuotas("4.4.4.4", "addr_other"), t0)).toBe(false); // same address, new wallet
    expect(L.take(L.txQuotas("6.6.6.6"), t0)).toBe(true);
  });

  it("resets the next UTC day", () => {
    for (let i = 0; i < 10; i++) L.take(L.chatQuotas("7.7.7.7"), t0);
    expect(L.take(L.chatQuotas("7.7.7.7"), t0)).toBe(false);
    expect(L.take(L.chatQuotas("7.7.7.7"), t0 + DAY)).toBe(true);
  });

  it("survives a restart: the counts are kept in usage.json", () => {
    for (let i = 0; i < 10; i++) L.take(L.chatQuotas("8.8.8.8"), t0);
    expect(readFileSync(join(process.env.YADA_DATA_DIR!, "usage.json"), "utf-8")).toContain("chat:guest:8.8.8.8");
    L.resetForTests(); // as after a deploy
    expect(L.take(L.chatQuotas("8.8.8.8"), t0)).toBe(false);
  });
});

describe("dollar cap", () => {
  it("prices the tokens by model, unknown models high", () => {
    expect(L.costOf("claude-opus-5-5", { input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBeCloseTo(24);
    expect(L.costOf("claude-haiku-5-5", { input_tokens: 1_000_000 })).toBeCloseTo(0.1);
    expect(L.costOf("claude-opus-5-5", { cache_read_input_tokens: 1_000_000 })).toBeCloseTo(0.4);
    expect(L.costOf("something-new", { output_tokens: 1_000_000 })).toBeCloseTo(50);
    expect(L.costOf("claude-opus-5-5", undefined)).toBe(0);
  });

  it("stops the AI once today's spend reaches YADA_AI_DAILY_USD, and starts again tomorrow", () => {
    process.env.YADA_AI_DAILY_USD = "0.5";
    try {
      expect(L.budgetLeft(t0)).toBe(true);
      L.spend("claude-opus-5-5", { input_tokens: 50_000, output_tokens: 10_000 }, t0); // $0.40
      expect(L.budgetLeft(t0)).toBe(true);
      L.spend("claude-opus-5-5", { input_tokens: 50_000 }, t0); // +$0.20
      expect(L.budgetLeft(t0)).toBe(false);
      L.resetForTests();
      expect(L.budgetLeft(t0)).toBe(false); // kept across a restart
      expect(L.budgetLeft(t0 + DAY)).toBe(true);
    } finally {
      delete process.env.YADA_AI_DAILY_USD;
    }
  });
});
