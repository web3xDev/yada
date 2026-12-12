import { MeshWallet, deserializeAddress } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { guardConfigToData, hasBundledBlueprint, yadaGuardScript, scriptHash } from "./guard.js";
import {
  ADA_MIN_PREPROD,
  ADA_TUSDM_PREPROD,
  amountOut,
  directionFor,
  MINSWAP_PREPROD,
  minimumReceive,
  orderDatum,
  parsePoolDatum,
  type Pool,
  quote,
  SWAP_SYMBOLS,
  swapPool,
  yadaFee,
} from "./minswap.js";
import { planYadaWallet, swapAdaParts, WALLET_TOKEN_NAME, yadaScripts } from "./yada.js";

// Unit tests: no network. The quote and datum code must agree with what the
// on-chain guard checks, so each rule here has an on-chain twin in
// on-chain/validators/yada_guard.test.ak.

const preprodPool: Pool = {
  assetA: { policy: "", name: "" },
  assetB: ADA_TUSDM_PREPROD.token,
  reserveA: 382_972_082_840n,
  reserveB: 238_520_250_717n,
  feeA: 30n,
  feeB: 30n,
};

describe("quote", () => {
  it("matches the preprod spike: 10 ADA → ~6.21 tUSDM", () => {
    const out = quote(preprodPool, "AToB", 10_000_000n);
    expect(out).toBeGreaterThan(6_200_000n);
    expect(out).toBeLessThan(6_240_000n);
  });

  it("is zero for zero in", () => {
    expect(amountOut(1_000n, 1_000n, 0n, 30n)).toBe(0n);
  });

  it("never pays out the whole reserve", () => {
    expect(amountOut(1_000n, 1_000n, 10n ** 18n, 30n)).toBeLessThan(1_000n);
  });

  it("picks the direction from the asset sold", () => {
    expect(directionFor(preprodPool, { policy: "", name: "" })).toBe("AToB");
    expect(directionFor(preprodPool, ADA_TUSDM_PREPROD.token)).toBe("BToA");
    expect(() => directionFor(preprodPool, { policy: "ff", name: "" })).toThrow();
  });
});

describe("swap pools", () => {
  // The ADA/MIN pool as read on preprod (Dec 2026): 1% fee on ADA in.
  const minPool: Pool = {
    assetA: { policy: "", name: "" },
    assetB: ADA_MIN_PREPROD.token,
    reserveA: 403_864_403_141n,
    reserveB: 34_301_730_511_976n,
    feeA: 100n,
    feeB: 30n,
  };

  it("lists tUSDM first, then MIN", () => {
    expect(SWAP_SYMBOLS).toEqual(["tUSDM", "MIN"]);
  });

  it("finds a pool by symbol, any case, with or without the t", () => {
    expect(swapPool()).toBe(ADA_TUSDM_PREPROD);
    expect(swapPool("usdm")).toBe(ADA_TUSDM_PREPROD);
    expect(swapPool("tUSDM")).toBe(ADA_TUSDM_PREPROD);
    expect(swapPool("min")).toBe(ADA_MIN_PREPROD);
    expect(swapPool("DOGE")).toBeUndefined();
  });

  it("quotes ADA → MIN with the pool's own fee", () => {
    // ~84.9 MIN per ADA before the 1% fee.
    const out = quote(minPool, directionFor(minPool, { policy: "", name: "" }), 10_000_000n);
    expect(out).toBeGreaterThan(838_000_000n);
    expect(out).toBeLessThan(842_000_000n);
  });
});

describe("minimum receive", () => {
  it("rounds up so the guard's check holds", () => {
    for (const quoted of [1n, 99n, 6_209_938n, 123_456_789n]) {
      const min = minimumReceive(quoted, 100n);
      expect(min * 10_000n >= quoted * 9_900n).toBe(true);
      expect((min - 1n) * 10_000n >= quoted * 9_900n).toBe(false);
    }
  });
});

describe("fee", () => {
  it("is 0.3% of the ADA swapped, rounded down", () => {
    expect(yadaFee(10_000_000n, 30n)).toBe(30_000n);
    expect(yadaFee(333n, 30n)).toBe(0n);
  });
});

describe("pool datum", () => {
  it("reads reserves and fees from indexer JSON", () => {
    const asset = (p: string, n: string) => ({ constructor: 0, fields: [{ bytes: p }, { bytes: n }] });
    const pool = parsePoolDatum({
      constructor: 0,
      fields: [
        { constructor: 0, fields: [] },
        asset("", ""),
        asset(ADA_TUSDM_PREPROD.token.policy, ADA_TUSDM_PREPROD.token.name),
        { int: 1 },
        { int: "382972082840" },
        { int: 238520250717 },
        { int: 30 },
        { int: 30 },
        { constructor: 1, fields: [] },
        { constructor: 1, fields: [] },
      ],
    });
    expect(pool).toEqual(preprodPool);
  });
});

describe("order datum", () => {
  it("pays the owner and lets only the owner cancel", () => {
    const d = orderDatum({
      ownerKeyHash: "01".repeat(28),
      ownerStakeKeyHash: "02".repeat(28),
      lpName: ADA_TUSDM_PREPROD.lpName,
      poolPolicy: MINSWAP_PREPROD.poolPolicy,
      direction: "AToB",
      amountIn: 10_000_000n,
      minimumReceive: 6_000_000n,
      batcherFee: 2_000_000n,
    }) as any;
    expect(d.alternative).toBe(0);
    expect(d.fields).toHaveLength(9);
    expect(d.fields[0].fields).toEqual(["01".repeat(28)]);
    expect(d.fields[1]).toEqual(d.fields[3]);
    expect(d.fields[1].fields[0].fields).toEqual(["01".repeat(28)]);
    expect(d.fields[6].fields[0].alternative).toBe(1); // A → B
    expect(d.fields[6].fields[2]).toBe(6_000_000n);
  });
});

describe.skipIf(!hasBundledBlueprint())("Yada wallet scripts", () => {
  let owner: string;
  let agentKeyHash: string;
  beforeAll(async () => {
    const words = MeshWallet.brew() as string[];
    const mk = async (accountIndex: number) => {
      const w = new MeshWallet({ networkId: 0, accountIndex, key: { type: "mnemonic", words } });
      await w.init();
      return w.getChangeAddress();
    };
    owner = await mk(0);
    agentKeyHash = deserializeAddress(await mk(1)).pubKeyHash;
  });

  const plan = () =>
    planYadaWallet({
      networkId: 0,
      owner,
      agentKeyHash,
      treasury: owner,
      minswap: MINSWAP_PREPROD,
      settingsSeed: { txHash: "00".repeat(32), outputIndex: 0 },
      walletSeed: { txHash: "00".repeat(32), outputIndex: 1 },
    });

  it("plans a 0.3% fee cap, 1% slippage and a 50 ADA limit by default", () => {
    const d = plan();
    expect(d.guard.maxFeeBps).toBe(30n);
    expect(d.guard.maxSlippageBps).toBe(100n);
    expect(d.spendLimit).toBe(50_000_000n);
    expect(d.wallet.walletTokenName).toBe(WALLET_TOKEN_NAME);
  });

  it("registers the guard and the spending limit as spenders", () => {
    const s = yadaScripts(plan());
    expect(s.datum.spenders.map((x) => x.scriptHash)).toEqual([s.guardHash, s.limitHash]);
    expect(s.walletAddress.startsWith("addr_test1w")).toBe(true);
  });

  it("gives every wallet its own guard", () => {
    const a = yadaScripts(plan());
    const other = planYadaWallet({ ...plan(), owner, agentKeyHash, treasury: owner, minswap: MINSWAP_PREPROD, networkId: 0,
      settingsSeed: { txHash: "11".repeat(32), outputIndex: 0 },
      walletSeed: { txHash: "11".repeat(32), outputIndex: 1 } });
    expect(yadaScripts(other).guardHash).not.toBe(a.guardHash);
  });

  it("applies the guard config deterministically", () => {
    const d = plan();
    const params = { wallet: { kind: "script" as const, hash: "ab".repeat(28) }, walletTokenName: WALLET_TOKEN_NAME, config: d.guard };
    expect(scriptHash(yadaGuardScript(params))).toBe(scriptHash(yadaGuardScript(params)));
    expect((guardConfigToData(d.guard) as any).fields).toHaveLength(8);
  });

  it("refuses to drain the wallet below 2 ADA", () => {
    const d = plan();
    const s = yadaScripts(d);
    const utxo = (lovelace: string) => ({
      input: { txHash: "22".repeat(32), outputIndex: 0 },
      output: {
        address: s.walletAddress,
        amount: [
          { unit: "lovelace", quantity: lovelace },
          { unit: s.walletNft, quantity: "1" },
        ],
      },
    });
    const swap = (lovelace: string) =>
      swapAdaParts(d, {
        walletUtxo: utxo(lovelace),
        settingsUtxo: utxo("2000000"),
        minswap: MINSWAP_PREPROD,
        poolUtxo: utxo("2000000"),
        pool: preprodPool,
        lpName: ADA_TUSDM_PREPROD.lpName,
        amountIn: 10_000_000n,
      });
    expect(swap("100000000").fee).toBe(30_000n);
    expect(() => swap("15000000")).toThrow(/2 ADA/);
    // Without the fee, no treasury output and the wallet keeps the fee.
    const free = swapAdaParts(d, {
      walletUtxo: utxo("100000000"),
      settingsUtxo: utxo("2000000"),
      minswap: MINSWAP_PREPROD,
      poolUtxo: utxo("2000000"),
      pool: preprodPool,
      lpName: ADA_TUSDM_PREPROD.lpName,
      amountIn: 10_000_000n,
      chargeFee: false,
    });
    expect(free.fee).toBe(0n);
    expect(JSON.stringify(free.parts, (_k, x) => (typeof x === "bigint" ? String(x) : x))).not.toContain(d.guard.treasury);
  });
});
