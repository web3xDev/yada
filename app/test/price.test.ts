import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adaUsd, resetPrices, toLovelace } from "../src/price";

const HOUR = 3600_000;
const gecko = (usd: unknown) => new Response(JSON.stringify({ cardano: { usd } }), { status: 200 });
const kraken = (price: string) => new Response(JSON.stringify({ result: { ADAUSD: { c: [price, "1"] } } }), { status: 200 });

beforeEach(() => {
  resetPrices();
  delete process.env.YADA_ADA_USD;
  delete process.env.YADA_ADA_USD_FALLBACK;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("ADA/USD rate", () => {
  it("reads CoinGecko and keeps it for an hour", async () => {
    const f = vi.fn().mockResolvedValue(gecko(0.2));
    expect(await adaUsd(0, f)).toEqual({ rate: 0.2, highest: 0.2 });
    await adaUsd(HOUR - 1, f);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("falls back to Kraken when CoinGecko fails", async () => {
    const f = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(kraken("0.25"));
    expect((await adaUsd(0, f)).rate).toBe(0.25);
  });

  it("ignores a wrong rate and uses the fallback rate", async () => {
    const f = vi.fn().mockResolvedValueOnce(gecko(0)).mockResolvedValueOnce(kraken("5000"));
    expect((await adaUsd(0, f)).rate).toBe(0.16);
    process.env.YADA_ADA_USD_FALLBACK = "0.3";
    expect((await adaUsd(2 * HOUR, vi.fn().mockRejectedValue(new Error("down")))).rate).toBe(0.3);
  });

  it("keeps the last good rate when the sources stop answering", async () => {
    await adaUsd(0, vi.fn().mockResolvedValue(gecko(0.2)));
    expect((await adaUsd(2 * HOUR, vi.fn().mockRejectedValue(new Error("down")))).rate).toBe(0.2);
  });

  it("remembers the highest rate of the last day, so earlier prices are still accepted", async () => {
    await adaUsd(0, vi.fn().mockResolvedValue(gecko(0.2)));
    expect(await adaUsd(2 * HOUR, vi.fn().mockResolvedValue(gecko(0.16)))).toEqual({ rate: 0.16, highest: 0.2 });
    // A day later the old rate no longer counts.
    expect(await adaUsd(2 * HOUR + 23 * HOUR, vi.fn().mockResolvedValue(gecko(0.15)))).toEqual({ rate: 0.15, highest: 0.16 });
  });

  it("uses YADA_ADA_USD as a fixed rate without asking anyone", async () => {
    process.env.YADA_ADA_USD = "0.5";
    const f = vi.fn();
    expect(await adaUsd(0, f)).toEqual({ rate: 0.5, highest: 0.5 });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("dollars to lovelace", () => {
  it("rounds up to 0.001 ADA", () => {
    expect(toLovelace(0.8, 0.16)).toBe(5_000_000n);
    expect(toLovelace(0.016, 0.16)).toBe(100_000n);
    expect(toLovelace(0.8, 0.17)).toBe(4_706_000n); // 4.70588 ADA
  });
});
