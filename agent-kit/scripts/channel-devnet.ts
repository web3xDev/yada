// End-to-end check of the Yada channel on a local Yaci devnet, through a real
// Yada server: an agent opens a channel, pays requests with vouchers, Yada
// cashes the latest one before the deadline (the rest comes back to the
// agent), and an agent takes back a channel nobody used after its deadline.
//
// 1. Start a devnet:   just -f devnet/Justfile dev
// 2. Start Yada on it, with short channel times:
//      cd app && INDEXER_URL=http://localhost:8080/api/v1/ YACI_ADMIN_URL=http://localhost:10000 \
//        MNEMONIC="<24 words>" YADA_CHANNEL_MIN_HOURS=0.1 YADA_CHANNEL_STOP_MINUTES=4 \
//        YADA_CHANNEL_CLOSE_MINUTES=4 YADA_CHANNEL_CHECK_SECONDS=10 YADA_DATA_DIR=/tmp/yada-e2e npm run dev
//    and fund Yada's payee key (account 2 of MNEMONIC) for fees: the script does it
//    with YADA_PAYEE=<that address>.
// 3. Run: YADA_URL=http://localhost:5173 npx tsx scripts/channel-devnet.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PrivateKey } from "@evolution-sdk/evolution";

import { channelDatumHex, channelScriptFor, scriptAddress, seedChannelWallet } from "../src/channel.js";
import { Yada } from "../src/index.js";

const INDEXER = process.env.INDEXER_URL ?? "http://localhost:8080/api/v1";
const ADMIN = process.env.YACI_ADMIN_URL ?? "http://localhost:10000";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function topup(address: string, ada: number) {
  const r = await fetch(`${ADMIN}/local-cluster/api/addresses/topup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, adaAmount: ada }),
  });
  if (!r.ok) throw new Error(`topup failed: ${r.status} ${await r.text()}`);
}

async function lovelaceAt(address: string): Promise<bigint> {
  const r = await fetch(`${INDEXER.replace(/\/$/, "")}/addresses/${address}/utxos?count=100`);
  if (!r.ok) return 0n;
  const us = (await r.json()) as { amount: { unit: string; quantity: string }[] }[];
  return us.reduce((s, u) => s + BigInt(u.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
}

/** The devnet's slot clock, from its latest block (Yaci shifts its genesis into the past). */
async function devnetChain() {
  const b = (await (await fetch(`${INDEXER.replace(/\/$/, "")}/blocks/latest`)).json()) as { slot: number; time: number };
  return {
    id: 0,
    name: "devnet",
    networkMagic: 42,
    epochLength: 600,
    slotConfig: { zeroTime: BigInt(b.time * 1000 - b.slot * 1000), zeroSlot: 0n, slotLength: 1000 },
  };
}

const chain = await devnetChain();
const wallet = seedChannelWallet({ mnemonic: PrivateKey.generateMnemonic(256), blockfrostUrl: INDEXER.replace(/\/$/, ""), chain });
if (process.env.YADA_PAYEE) await topup(process.env.YADA_PAYEE, 100);
await topup(wallet.address, 100);
await sleep(3000);
const start = await lovelaceAt(wallet.address);
console.log(`agent ${wallet.address}: ${Number(start) / 1e6} ADA`);

const yada = new Yada({
  channelWallet: wallet,
  channelFile: join(mkdtempSync(join(tmpdir(), "yada-e2e-")), "channels.json"),
  channelAda: 10,
  channelHours: 0.2,
});
yada.seeDelayMs = 2000;

// 1. Open a channel and pay three requests with vouchers.
const first = await yada.staking(2);
console.log("opened", first.payment?.transaction, first.channel);
const second = await yada.quote(5);
const third = await yada.staking(1);
console.log("paid", second.channel?.paid, third.channel?.paid, "no new transaction:", second.payment === null && third.payment === null);
if (third.channel?.paid !== "300000") throw new Error("expected 0.3 ADA paid");

// 2. Yada closes it with the latest voucher before the deadline.
const ref = third.channel.channel;
let st = await yada.channelStatus();
for (let i = 0; i < 90 && !st?.closedTx; i++) {
  await sleep(10_000);
  st = await yada.channelStatus();
}
if (!st?.closedTx) throw new Error(`Yada did not close ${ref}`);
console.log(`Yada closed ${ref} in ${st.closedTx}, paid ${st.paid}`);
await sleep(5000);
const after = await lovelaceAt(wallet.address);
// The agent spent the open fee and 0.3 ADA; the other 9.7 ADA came back.
console.log(`agent now ${Number(after) / 1e6} ADA (spent ${Number(start - after) / 1e6} ADA in all)`);
if (start - after > 600_000n) throw new Error("the rest did not come back");

// 3. A channel nobody paid through: the agent takes it back after its deadline.
const terms = (await yada.routes()).channel!;
const script = channelScriptFor(terms.yadaKeyHash)!;
const expires = BigInt(Date.now() + 60_000);
const idle = await wallet.open(
  scriptAddress(script.scriptHash, 0),
  5_000_000n,
  channelDatumHex({ agentKey: wallet.publicKey, agentAddress: wallet.address, expires }),
);
console.log("opened an idle channel", idle);
try {
  await wallet.refund(idle, script.script, expires, 5_000_000n);
  throw new Error("refund before the deadline must fail");
} catch (e) {
  if (String(e).includes("must fail")) throw e;
  console.log("refund before the deadline was rejected, as it should be");
}
while (Date.now() < Number(expires) + 20_000) await sleep(5000);
console.log("refunded", await wallet.refund(idle, script.script, expires, 5_000_000n));
console.log("OK");
