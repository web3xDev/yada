import { existsSync, readFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  MeshWallet,
  mint,
  type NativeScript,
  output,
  resolveNativeScriptHash,
  serializeNativeScript,
  spend,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { type Blueprint, guardCode, hasBundledBlueprint } from "./guard.js";
import { type MinswapDeployment, POOL_NFT_NAME, type Pool, poolDatum } from "./minswap.js";
import {
  buildSignSubmit,
  findWalletUtxo,
  outputAt,
  resolveNetwork,
  walletInfo,
  type YadaEnv,
} from "./node.js";
import {
  depositParts,
  launchSettingsParts,
  mintWalletParts,
  planYadaWallet,
  sendAnywhereParts,
  sendToOwnerParts,
  swapAdaParts,
  upgradeGuardSteps,
  yadaScripts,
} from "./yada.js";

// End-to-end test on a local Yaci devnet: set up a real Yada wallet (the
// contracts-library settings + smart wallet, with the Yada guard and the
// library's spending limit registered as spenders), then let the agent key
// act on it. Minswap does not exist on a devnet, so its order and pool
// scripts are stood in for by native scripts, and the pool NFT by a token
// minted under a native policy: the guard only checks credentials, the NFT,
// and the datums.
//
// Runs only with a devnet (INDEXER_URL) and a bundled blueprint; skips
// otherwise so `just test` stays green without one.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Yada wallet on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no blueprint was bundled: build on-chain first.");
    });
  });
}

/** The error a transaction gets when the script `hash` rejects it. */
const failedBy = (hash: string) => new RegExp(`script evaluation failed[\\s\\S]*${hash}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!canRun)("Yada wallet on a Yaci devnet", () => {
  it(
    "the agent swaps fairly for the owner and cannot take funds",
    async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);
      const words = MeshWallet.brew() as string[];
      const env: YadaEnv = {
        network: "preprod",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: words,
      };
      const network = await resolveNetwork(env, provider);
      const mk = async (accountIndex: number) => {
        const w = new MeshWallet({
          networkId: 0,
          fetcher: provider,
          submitter: provider,
          accountIndex,
          key: { type: "mnemonic", words },
        });
        await w.init();
        return w;
      };
      const owner = await mk(0);
      const agent = await mk(1);
      const O = await walletInfo(owner);
      const A = await walletInfo(agent);
      const thief = await walletInfo(await mk(2));

      // Fund the owner (three UTxOs: two seeds and spending money) and the agent.
      for (const ada of ["2000", "20", "20"]) await provider.addressTopup(O.address, ada);
      await provider.addressTopup(A.address, "100");
      await wait(3000);

      // Stand-ins for Minswap: native scripts the owner key controls.
      const sig: NativeScript = { type: "sig", keyHash: O.keyHash };
      const poolPolicyScript: NativeScript = { type: "all", scripts: [sig] };
      const poolLockScript: NativeScript = { type: "any", scripts: [sig] };
      const orderLockScript: NativeScript = { type: "atLeast", required: 1, scripts: [sig] };
      const poolPolicy = resolveNativeScriptHash(poolPolicyScript);
      const lpName = "aa".repeat(32);
      const deployment: MinswapDeployment = {
        orderAddress: serializeNativeScript(orderLockScript, O.stakeKeyHash, 0).address,
        orderScript: resolveNativeScriptHash(orderLockScript),
        poolScript: resolveNativeScriptHash(poolLockScript),
        poolPolicy,
        batcherFee: 2_000_000n,
        orderDeposit: 2_000_000n,
      };
      const pool: Pool = {
        assetA: { policy: "", name: "" },
        assetB: { policy: poolPolicy, name: "55534454" },
        reserveA: 1_000_000_000n,
        reserveB: 625_000_000n,
        feeA: 30n,
        feeB: 30n,
      };
      const poolAddress = serializeNativeScript(poolLockScript, undefined, 0).address;
      const poolTx = await buildSignSubmit(
        network,
        provider,
        [
          mint.native({
            script: poolPolicyScript,
            assets: { [POOL_NFT_NAME]: 1n, [lpName]: 1_000n },
          }),
          output({
            address: poolAddress,
            value: [
              { unit: "lovelace", quantity: "5000000" },
              { unit: poolPolicy + POOL_NFT_NAME, quantity: "1" },
              { unit: poolPolicy + lpName, quantity: "1000" },
            ],
            datum: { type: "inline", data: poolDatum(pool) },
          }),
        ],
        owner,
      );
      const poolUtxo = await outputAt(provider, poolTx, poolAddress);

      // Plan the wallet on two distinct owner UTxOs.
      const seeds = (await owner.getUtxos()).filter(
        (u) => u.output.amount.length === 1 && u.output.amount[0].quantity === "20000000",
      );
      expect(seeds.length).toBeGreaterThanOrEqual(2);
      const d = planYadaWallet({
        networkId: 0,
        owner: O.address,
        agentKeyHash: A.keyHash,
        treasury: O.address,
        minswap: deployment,
        settingsSeed: seeds[0].input,
        walletSeed: seeds[1].input,
      });
      const s = yadaScripts(d);

      // Owner: launch settings, mint the wallet, deposit 100 ADA.
      const settingsTx = await buildSignSubmit(
        network,
        provider,
        launchSettingsParts(d, seeds[0]),
        owner,
      );
      const settingsUtxo = await outputAt(provider, settingsTx, s.settingsAddress);
      const mintTx = await buildSignSubmit(network, provider, mintWalletParts(d, seeds[1]), owner);
      let walletUtxo = await outputAt(provider, mintTx, s.walletAddress);
      const depositTx = await buildSignSubmit(
        network,
        provider,
        depositParts(d, walletUtxo, [{ unit: "lovelace", quantity: "100000000" }]),
        owner,
      );
      walletUtxo = await outputAt(provider, depositTx, s.walletAddress);
      const funded = BigInt(walletUtxo.output.amount.find((a) => a.unit === "lovelace")!.quantity);

      // Agent: a fair 10 ADA swap order that pays the owner, 0.3% to the treasury.
      const swap = swapAdaParts(d, {
        walletUtxo,
        settingsUtxo,
        minswap: deployment,
        poolUtxo,
        pool,
        lpName,
        amountIn: 10_000_000n,
      });
      expect(swap.fee).toBe(30_000n);
      const swapTx = await buildSignSubmit(network, provider, swap.parts, agent);
      walletUtxo = await outputAt(provider, swapTx, s.walletAddress);
      const order = await outputAt(provider, swapTx, deployment.orderAddress);
      expect(order.output.amount.find((a) => a.unit === "lovelace")?.quantity).toBe("14000000");

      // Agent: sending ADA back to the owner is allowed.
      const backTx = await buildSignSubmit(
        network,
        provider,
        sendToOwnerParts(d, { walletUtxo, settingsUtxo, lovelace: 5_000_000n }),
        agent,
      );
      walletUtxo = await outputAt(provider, backTx, s.walletAddress);

      // Agent: paying anyone else is rejected by the Yada guard.
      await expect(
        buildSignSubmit(
          network,
          provider,
          sendAnywhereParts(d, { walletUtxo, settingsUtxo, address: thief.address, lovelace: 5_000_000n }),
          agent,
        ),
      ).rejects.toThrow(failedBy(s.guardHash));

      // Agent: more than the per-transaction limit is rejected, even to the owner.
      await expect(
        buildSignSubmit(
          network,
          provider,
          sendToOwnerParts(d, { walletUtxo, settingsUtxo, lovelace: 60_000_000n }),
          agent,
        ),
      ).rejects.toThrow(failedBy(s.limitHash));

      // Agent: an unfair order (minimum far below the quote) is rejected.
      const unfair = swapAdaParts(d, {
        walletUtxo,
        settingsUtxo,
        minswap: deployment,
        poolUtxo,
        pool: { ...pool, reserveB: pool.reserveB / 2n }, // a lie about the price
        lpName,
        amountIn: 10_000_000n,
      });
      await expect(buildSignSubmit(network, provider, unfair.parts, agent)).rejects.toThrow(failedBy(s.guardHash));

      // The wallet still holds what the guard protected.
      const final = await findWalletUtxo(provider, s.walletAddress, s.walletNft);
      const left = BigInt(final.output.amount.find((a) => a.unit === "lovelace")!.quantity);
      expect(left).toBe(funded - 14_030_000n - 5_000_000n);
    },
    600_000,
  );
  it(
    "the owner moves a wallet from the v1 guard to the current one",
    async () => {
      const v1 = guardCode(
        JSON.parse(readFileSync("deployments/retired-guards/yada_guard-v1.plutus.json", "utf-8")) as Blueprint,
      );
      const provider = new YaciProvider(indexerUrl, adminUrl);
      const words = MeshWallet.brew() as string[];
      const env: YadaEnv = {
        network: "preprod",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: words,
      };
      const network = await resolveNetwork(env, provider);
      const mk = async (accountIndex: number) => {
        const w = new MeshWallet({
          networkId: 0,
          fetcher: provider,
          submitter: provider,
          accountIndex,
          key: { type: "mnemonic", words },
        });
        await w.init();
        return w;
      };
      const owner = await mk(0);
      const agent = await mk(1);
      const O = await walletInfo(owner);
      const A = await walletInfo(agent);
      const thief = await walletInfo(await mk(2));
      for (const ada of ["2000", "20", "20"]) await provider.addressTopup(O.address, ada);
      await provider.addressTopup(A.address, "100");
      await wait(3000);

      const seeds = (await owner.getUtxos()).filter(
        (u) => u.output.amount.length === 1 && u.output.amount[0].quantity === "20000000",
      );
      expect(seeds.length).toBeGreaterThanOrEqual(2);
      const sig: NativeScript = { type: "sig", keyHash: O.keyHash };
      const d = planYadaWallet({
        networkId: 0,
        owner: O.address,
        agentKeyHash: A.keyHash,
        treasury: O.address,
        minswap: {
          orderAddress: serializeNativeScript({ type: "any", scripts: [sig] }, undefined, 0).address,
          orderScript: resolveNativeScriptHash({ type: "any", scripts: [sig] }),
          poolScript: resolveNativeScriptHash({ type: "all", scripts: [sig] }),
          poolPolicy: resolveNativeScriptHash({ type: "all", scripts: [sig] }),
          batcherFee: 2_000_000n,
          orderDeposit: 2_000_000n,
        },
        settingsSeed: seeds[0].input,
        walletSeed: seeds[1].input,
      });
      const s = yadaScripts(d);
      const old = yadaScripts(d, v1);
      expect(old.guardHash).not.toBe(s.guardHash);

      // Owner: set the wallet up with the v1 guard, as on preprod.
      const settingsTx = await buildSignSubmit(network, provider, launchSettingsParts(d, seeds[0]), owner);
      const settingsUtxo = await outputAt(provider, settingsTx, s.settingsAddress);
      const mintTx = await buildSignSubmit(network, provider, mintWalletParts(d, seeds[1], v1), owner);
      let walletUtxo = await outputAt(provider, mintTx, s.walletAddress);
      const depositTx = await buildSignSubmit(
        network,
        provider,
        depositParts(d, walletUtxo, [{ unit: "lovelace", quantity: "30000000" }], v1),
        owner,
      );
      walletUtxo = await outputAt(provider, depositTx, s.walletAddress);

      // Owner: swap the guard. The funds and the NFT stay where they are.
      const steps = upgradeGuardSteps(d, v1);
      const addTx = await buildSignSubmit(network, provider, steps.add(walletUtxo), owner);
      const both = await outputAt(provider, addTx, s.walletAddress);
      const removeTx = await buildSignSubmit(network, provider, steps.remove(both), owner);
      const upgraded = await outputAt(provider, removeTx, s.walletAddress);
      expect(upgraded.output.amount).toEqual(walletUtxo.output.amount);
      expect(upgraded.output.plutusData).toBeDefined();

      // The agent can still use the wallet, now under the current guard...
      const backTx = await buildSignSubmit(
        network,
        provider,
        sendToOwnerParts(d, { walletUtxo: upgraded, settingsUtxo, lovelace: 5_000_000n }),
        agent,
      );
      walletUtxo = await outputAt(provider, backTx, s.walletAddress);

      // ...and the current guard is the one that rejects theft.
      await expect(
        buildSignSubmit(
          network,
          provider,
          sendAnywhereParts(d, { walletUtxo, settingsUtxo, address: thief.address, lovelace: 5_000_000n }),
          agent,
        ),
      ).rejects.toThrow(failedBy(s.guardHash));
    },
    600_000,
  );
});
