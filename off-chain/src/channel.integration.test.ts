import { createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto";
import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { MeshWallet, output, spend, guard, validity, YaciProvider, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  type ChannelRef,
  channelAddress,
  channelDatumToData,
  channelHash,
  channelRefToData,
  channelScript,
  claimRedeemer,
  refundParts,
  refundRedeemer,
  voucherMessage,
} from "./channel.js";
import { hasBundledBlueprint } from "./guard.js";
import { buildSignSubmit, outputAt, resolveNetwork, walletInfo, type YadaEnv } from "./node.js";

// End-to-end test of the Yada channel on a local Yaci devnet: an agent opens
// real channels, Yada closes one with a signed voucher, the agent refunds
// another after its deadline, and cheating transactions are rejected by the
// script. Runs only with a devnet (INDEXER_URL) and a bundled blueprint.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lovelace = (q: bigint) => [{ unit: "lovelace", quantity: q.toString() }];
const lovelaceOf = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")!.quantity);

/** A raw ed25519 key the agent signs vouchers and transactions with. */
function rawKey() {
  const seed = randomBytes(32);
  const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  const priv = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const vk = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(12).toString("hex");
  return {
    vk,
    cli: "5820" + seed.toString("hex"),
    signVoucher: (ref: ChannelRef, amount: bigint) =>
      sign(null, voucherMessage(ref, amount), priv).toString("hex"),
  };
}

describe.skipIf(!canRun)("Yada channel on a Yaci devnet", () => {
  it(
    "Yada closes with the latest voucher, the deposit goes home after the deadline, cheats fail",
    async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);
      const env: YadaEnv = {
        network: "preprod",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: MeshWallet.brew() as string[],
      };
      const network = await resolveNetwork(env, provider);
      const mk = async (key: ConstructorParameters<typeof MeshWallet>[0]["key"]) => {
        const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key });
        await w.init();
        return w;
      };
      const yada = await mk({ type: "mnemonic", words: env.mnemonic });
      const agentKey = rawKey();
      const agent = await mk({ type: "cli", payment: agentKey.cli });
      const Y = await walletInfo(yada);
      const A = await walletInfo(agent);

      await provider.addressTopup(Y.address, "100");
      await provider.addressTopup(A.address, "100");
      await wait(3000);

      const script = channelScript(Y.keyHash);
      const address = channelAddress(script, 0);
      const hash = channelHash(script);
      // Rejected by this channel script itself, not by anything else.
      const rejected = new RegExp(`script evaluation failed[\\s\\S]*${hash}`);

      // The agent opens two 10 ADA channels: a long one and one that expires soon.
      const now = Date.now();
      const open = async (expires: bigint) => {
        const tx = await buildSignSubmit(
          network,
          provider,
          [
            output({
              address,
              value: lovelace(10_000_000n),
              datum: {
                type: "inline",
                data: channelDatumToData({ agentKey: agentKey.vk, agentAddress: A.address, expires }),
              },
            }),
          ],
          agent,
        );
        return outputAt(provider, tx, address);
      };
      const longExpires = BigInt(now + 30 * 60_000);
      const shortExpires = BigInt(now + 60_000);
      const long = await open(longExpires);
      const short = await open(shortExpires);
      const stopped = await open(longExpires);
      const ref = (u: UTxO): ChannelRef => ({ txHash: u.input.txHash, outputIndex: u.input.outputIndex });

      // The agent pays per request: vouchers for 1, 2, then 3 ADA in total.
      const vouchers = [1_000_000n, 2_000_000n, 3_000_000n].map((amount) => ({
        amount,
        signature: agentKey.signVoucher(ref(long), amount),
      }));
      const latest = vouchers[vouchers.length - 1];

      const claimParts = (o: {
        amount: bigint;
        signature: string;
        back: bigint;
        tag?: ChannelRef;
        until?: bigint;
      }) => [
        guard.pubKey({ keyHash: Y.keyHash }),
        validity({ until: o.until ?? BigInt(Date.now() + 5 * 60_000) }),
        spend.plutus({
          utxo: long,
          script,
          redeemer: { data: claimRedeemer(o.amount, o.signature) },
        }),
        output({
          address: A.address,
          value: lovelace(o.back),
          datum: { type: "inline", data: channelRefToData(o.tag ?? ref(long)) },
        }),
      ];
      const results: Record<string, "rejected" | "accepted"> = {};
      const attempt = async (name: string, run: () => Promise<unknown>) => {
        try {
          await run();
          results[name] = "accepted";
        } catch (e) {
          expect(String(e)).toMatch(rejected);
          console.log(`[${name}] ${String(e).replace(/\s+/g, " ").slice(0, 220)}`);
          results[name] = "rejected";
        }
      };

      // Cheats against the long channel, all on the real ledger.
      await attempt("Yada asks more than the voucher (5 ADA on a 3 ADA voucher)", () =>
        buildSignSubmit(network, provider, claimParts({ ...latest, amount: 5_000_000n, back: 5_000_000n }), yada),
      );
      await attempt("Yada pays the agent back 1 ADA too little", () =>
        buildSignSubmit(network, provider, claimParts({ ...latest, back: 6_000_000n }), yada),
      );
      await attempt("Yada's rest output is not tagged for this channel", () =>
        buildSignSubmit(network, provider, claimParts({ ...latest, back: 7_000_000n, tag: ref(short) }), yada),
      );
      await attempt("Yada uses the voucher of another channel", () =>
        buildSignSubmit(
          network,
          provider,
          claimParts({ amount: 3_000_000n, signature: agentKey.signVoucher(ref(short), 3_000_000n), back: 7_000_000n }),
          yada,
        ),
      );
      await attempt("Yada closes with a validity range past the deadline", () =>
        buildSignSubmit(
          network,
          provider,
          claimParts({ ...latest, back: 7_000_000n, until: longExpires + 60_000n }),
          yada,
        ),
      );
      await attempt("the agent refunds before the deadline", () =>
        buildSignSubmit(
          network,
          provider,
          [
            guard.pubKey({ keyHash: A.keyHash }),
            validity({ from: BigInt(Date.now() - 10_000) }),
            spend.plutus({ utxo: long, script, redeemer: { data: refundRedeemer() } }),
          ],
          agent,
        ),
      );
      // The owner's "stop" with nothing paid: Yada signs a refund of everything to the owner, before the deadline.
      await attempt("someone else refunds before the deadline without Yada's signature", () =>
        buildSignSubmit(
          network,
          provider,
          refundParts({ utxo: stopped, script, datum: { agentKey: agentKey.vk, agentAddress: A.address, expires: longExpires }, yadaKeyHash: A.keyHash }),
          agent,
        ),
      );
      for (const [name, r] of Object.entries(results)) expect(r, name).toBe("rejected");
      const stopTx = await buildSignSubmit(
        network,
        provider,
        refundParts({ utxo: stopped, script, datum: { agentKey: agentKey.vk, agentAddress: A.address, expires: longExpires }, yadaKeyHash: Y.keyHash }),
        yada,
      );
      expect(lovelaceOf(await outputAt(provider, stopTx, A.address))).toBe(10_000_000n);

      // Honest close: Yada takes 3 ADA, the agent gets 7 ADA back, tagged.
      const claimTx = await buildSignSubmit(network, provider, claimParts({ ...latest, back: 7_000_000n }), yada);
      const back = await outputAt(provider, claimTx, A.address);
      expect(lovelaceOf(back)).toBe(7_000_000n);
      expect(await provider.fetchAddressUTxOs(address).then((us) => us.some((u) => u.input.txHash === long.input.txHash && u.input.outputIndex === long.input.outputIndex))).toBe(false);

      // Short channel: wait past its deadline, then Yada can't claim, the agent can refund.
      while (Date.now() < Number(shortExpires) + 5_000) await wait(2000);
      await attempt("Yada claims the short channel after its deadline", () =>
        buildSignSubmit(
          network,
          provider,
          [
            guard.pubKey({ keyHash: Y.keyHash }),
            validity({ until: BigInt(Date.now() + 5 * 60_000) }),
            spend.plutus({
              utxo: short,
              script,
              redeemer: { data: claimRedeemer(1_000_000n, agentKey.signVoucher(ref(short), 1_000_000n)) },
            }),
            output({ address: A.address, value: lovelace(9_000_000n), datum: { type: "inline", data: channelRefToData(ref(short)) } }),
          ],
          yada,
        ),
      );
      expect(results["Yada claims the short channel after its deadline"]).toBe("rejected");
      await attempt("Yada refunds the short channel to itself", () =>
        buildSignSubmit(
          network,
          provider,
          [
            guard.pubKey({ keyHash: Y.keyHash }),
            validity({ from: BigInt(Date.now() - 2_000) }),
            spend.plutus({ utxo: short, script, redeemer: { data: refundRedeemer() } }),
          ],
          yada,
        ),
      );
      expect(results["Yada refunds the short channel to itself"]).toBe("rejected");
      await attempt("the agent key refunds the short channel to someone else", () =>
        buildSignSubmit(
          network,
          provider,
          [
            guard.pubKey({ keyHash: A.keyHash }),
            validity({ from: BigInt(Date.now() - 2_000) }),
            spend.plutus({ utxo: short, script, redeemer: { data: refundRedeemer() } }),
            output({ address: Y.address, value: lovelace(10_000_000n), datum: { type: "inline", data: channelRefToData(ref(short)) } }),
          ],
          agent,
        ),
      );
      expect(results["the agent key refunds the short channel to someone else"]).toBe("rejected");
      // Anyone may send it home: here Yada builds and pays for the refund to the owner.
      const refundTx = await buildSignSubmit(
        network,
        provider,
        refundParts({
          utxo: short,
          script,
          datum: { agentKey: agentKey.vk, agentAddress: A.address, expires: shortExpires },
          from: BigInt(Date.now() - 2_000),
        }),
        yada,
      );
      expect(lovelaceOf(await outputAt(provider, refundTx, A.address))).toBe(10_000_000n);
      expect(refundTx).toMatch(/^[0-9a-f]{64}$/);

      console.log(`channel script ${hash}`);
      console.log(JSON.stringify({ ...results, "honest close": claimTx, "refund to owner": refundTx, "stop by Yada": stopTx }, null, 2));
    },
    10 * 60_000,
  );
});
