import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";
import { MINSWAP_PREPROD, planYadaWallet, type YadaWalletDescriptor } from "yada-off-chain";

// Security: anyone can POST /api/me with any address and a "record" the
// browser supposedly kept. A forged record (its admin an attacker's key,
// stage "ready") must never become the wallet a deposit is sent to.

const VICTIM =
  "addr_test1qqg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zy2yg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zq8krqzx";
const VICTIM_KEY = "11".repeat(28);
const ATTACKER =
  "addr_test1qq3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygjyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zqfewhl4";
const ATTACKER_KEY = "22".repeat(28);
const TREASURY =
  "addr_test1qqenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxv6yg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zq30a9k8";
const PLANTED =
  "addr_test1qqxk6e7cnpk773hdqlnw84ar4wtwqzldwyace9p2kjgqldc0rshzumdu6hnt8t7r0x2algw6vdrhqaq7e4wgkdu95ndqepy83t";

const seed = (n: number) => ({ txHash: n.toString(16).padStart(64, "0"), outputIndex: 0 });

// Wallets "on-chain" in this test, by their wallet seed.
const onChain = new Set<string>();
vi.mock("../src/chain", async (orig) => ({
  ...(await orig<typeof import("../src/chain")>()),
  yadaWalletUtxo: async (_s: unknown, d: YadaWalletDescriptor) => (onChain.has(d.wallet.seedUtxo.txHash) ? ({} as never) : null),
  settingsUtxo: async () => null,
  balances: async () => ({}),
  userUtxos: async () => [],
}));

// A record planted in wallets.json before this fix (attacker as admin).
const dir = mkdtempSync(join(tmpdir(), "yada-wallets-"));
process.env.YADA_DATA_DIR = dir;

const chain = await import("../src/chain");
const user = await import("../src/user");
const { UserError } = await import("../src/errors");

const c = { env: { networkId: 0, network: "preprod" }, provider: {}, network: "preprod", demo: null, treasury: TREASURY } as never;
const session = (owner: string) =>
  ({ ...(c as object), user: { kind: "wallet", owner, reward: null, addresses: [owner], descriptor: null } }) as never;

/** What an attacker sends for the victim: their own key as admin and member's settings, their treasury, no limits. */
function forged(): string {
  const honest = planYadaWallet({
    networkId: 0,
    owner: VICTIM,
    agentKeyHash: VICTIM_KEY,
    treasury: ATTACKER,
    minswap: MINSWAP_PREPROD,
    settingsSeed: seed(1),
    walletSeed: seed(2),
  });
  const attackerKey = { kind: "key" as const, hash: ATTACKER_KEY };
  const d = {
    ...honest,
    settings: { ...honest.settings, proposeAuth: attackerKey, applyAuth: attackerKey },
    wallet: { ...honest.wallet, admin: attackerKey },
    guard: { ...honest.guard, maxFeeBps: 10_000n, maxSlippageBps: 10_000n },
    spendLimit: 1_000_000_000_000n,
  };
  return chain.toJson({ descriptor: d, stage: "ready", updatedAt: Date.now() });
}

describe("wallet records sent by the browser", () => {
  it("re-plans a forged record: the owner's key is admin, the server's treasury, default limits, not ready", async () => {
    const res = await user.status(session(VICTIM), forged());
    expect(res.stage).toBe("settings");
    const d = chain.parseJson(res.record!).descriptor as YadaWalletDescriptor;
    const own = { kind: "key", hash: VICTIM_KEY };
    expect(d.wallet.admin).toEqual(own);
    expect(d.settings.proposeAuth).toEqual(own);
    expect(d.settings.applyAuth).toEqual(own);
    expect(d.guard.treasury).toBe(TREASURY);
    expect(d.guard.orderScript).toEqual(MINSWAP_PREPROD.orderScript);
    expect(d.guard.maxFeeBps).toBe(30n);
    expect(d.guard.maxSlippageBps).toBe(100n);
    expect(d.spendLimit).toBe(50_000_000n);
    expect(d.agentKeyHash).toBe(VICTIM_KEY);
    // Only the seeds came from the browser.
    expect(d.settings.seedUtxo).toEqual(seed(1));
    expect(d.wallet.seedUtxo).toEqual(seed(2));
  });

  it("won't build a deposit for a wallet that isn't on-chain", async () => {
    await expect(user.depositTx(session(VICTIM), 10)).rejects.toThrow(UserError);
    await expect(user.depositTx(session(VICTIM), 10)).rejects.toThrow("Set up your Yada wallet first.");
  });

  it("is ready only once the re-planned wallet is found on-chain", async () => {
    onChain.add(seed(2).txHash);
    const res = await user.status(session(VICTIM), forged());
    expect(res.stage).toBe("ready");
    expect((chain.parseJson(res.record!).descriptor as YadaWalletDescriptor).wallet.admin.hash).toBe(VICTIM_KEY);
  });

  it("ignores a record that isn't a descriptor", () => {
    expect(user.restore(c, ATTACKER, "{}")).toBeNull();
    expect(user.restore(c, ATTACKER, chain.toJson({ descriptor: { settings: { seedUtxo: { txHash: "x", outputIndex: 0 } } } }))).toBeNull();
    expect(user.restore(c, ATTACKER, "not json")).toBeNull();
    expect(user.restore(c, ATTACKER, 42)).toBeNull();
  });

  it("ignores a record already stored that this server didn't plan", () => {
    const stored = chain.parseJson(forged()) as { descriptor: YadaWalletDescriptor };
    const planted = { ...stored, descriptor: { ...stored.descriptor, guard: { ...stored.descriptor.guard, owner: PLANTED } } };
    const file = join(dir, "wallets.json");
    const all = chain.parseJson(readFileSync(file, "utf-8")) as Record<string, unknown>;
    writeFileSync(file, chain.toJson({ ...all, [PLANTED]: planted }));
    // A fresh module instance reads the file again.
    return (async () => {
      vi.resetModules();
      const fresh = await import("../src/user");
      expect(fresh.readRecord(c, PLANTED)).toBeNull();
      expect(fresh.readRecord(c, VICTIM)?.stage).toBe("ready");
    })();
  });
});
