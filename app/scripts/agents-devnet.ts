// End-to-end check of "Connect an agent" on a local Yaci devnet, through a
// real Yada server: an owner's wallet opens an agent's budget with the site's
// API, the agent pays with only the token (no mnemonic), the owner lists and
// stops it, and the rest comes back to the owner. A second agent, never used,
// is stopped too: Yada sends everything back.
//
// 1. Start a devnet:   just -f devnet/Justfile dev
// 2. Start Yada on it:
//      cd app && INDEXER_URL=http://localhost:8080/api/v1/ YACI_ADMIN_URL=http://localhost:10000 \
//        MNEMONIC="<24 words>" YADA_DATA_DIR=/tmp/yada-agents-e2e YADA_LIVE=off npm run dev
// 3. Run: MNEMONIC="<the same 24 words>" npx tsx scripts/agents-devnet.ts
//    (it funds Yada's payee key, account 2 of MNEMONIC, for fees).
import { createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MeshWallet, YaciProvider } from "@meshsdk/core";

import { agentTokenString } from "../../agent-kit/src/channel";
import { Yada } from "../../agent-kit/src/index";

const YADA = process.env.YADA_URL ?? "http://localhost:5173";
const INDEXER = process.env.INDEXER_URL ?? "http://localhost:8080/api/v1/";
const ADMIN = process.env.YACI_ADMIN_URL ?? "http://localhost:10000";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const provider = new YaciProvider(INDEXER, ADMIN);
const hex = (s: string) => Buffer.from(s, "utf-8").toString("hex");

async function post(path: string, body: unknown) {
  const r = await fetch(`${YADA}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${r.status} ${JSON.stringify(j)}`);
  return j;
}

async function lovelaceAt(address: string): Promise<bigint> {
  const us = await provider.fetchAddressUTxOs(address).catch(() => []);
  return us.reduce((s, u) => s + BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"), 0n);
}

async function confirmed(hash: string) {
  for (let i = 0; i < 60; i++) {
    if ((await provider.fetchUTxOs(hash).catch(() => [])).length > 0) return;
    await sleep(2000);
  }
  throw new Error(`${hash} never landed`);
}

const mnemonic = (process.env.MNEMONIC ?? "").trim().split(/\s+/);
if (mnemonic.length < 12) throw new Error("Set MNEMONIC to the server's 24 words.");
const payee = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, accountIndex: 2, key: { type: "mnemonic", words: mnemonic } });
await payee.init();
await provider.addressTopup(await payee.getChangeAddress(), "100");

const owner = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
await owner.init();
const ownerAddress = await owner.getChangeAddress();
await provider.addressTopup(ownerAddress, "100");
await sleep(4000);
const ident = { change: ownerAddress, used: [ownerAddress] };

/** What the site's page does: a fresh key in the "browser", the owner's wallet signs the open. */
async function connectAgent(ada: number) {
  const seed = randomBytes(32);
  const priv = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  const pub = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(12).toString("hex");
  const open = await post("/api/me/agents/open", { wallet: ident, agentKey: pub, ada });
  const signed = await owner.signTx(open.tx, true);
  const hash = await provider.submitTx(signed);
  await confirmed(hash);
  const token = agentTokenString({ key: seed.toString("hex"), channel: open.channel, yadaKeyHash: open.yadaKeyHash, locked: open.locked, expires: open.expires, url: YADA });
  console.log(`connected an agent with ${ada} ADA: ${open.channel}`);
  return { channel: open.channel as string, token };
}

async function stop(channel: string) {
  const signed = await owner.signData(hex(`Stop my Yada agent ${channel}`), ownerAddress);
  return post("/api/me/agents/stop", { wallet: ident, channel, signed });
}

const before = await lovelaceAt(ownerAddress);
const a = await connectAgent(20);
const idle = await connectAgent(10);
const afterOpen = await lovelaceAt(ownerAddress);

// The agent pays with the token alone.
const agent = new Yada({ token: a.token, channelFile: join(mkdtempSync(join(tmpdir(), "yada-token-")), "c.json") });
agent.seeDelayMs = 2000;
const r1 = await agent.staking(2);
const r2 = await agent.staking(1);
console.log("agent paid", r1.channel?.paid, "then", r2.channel?.paid, "with no transaction:", r1.payment === null && r2.payment === null);
if (r2.channel?.paid !== "200000") throw new Error("expected 0.2 ADA paid");

const listed = (await post("/api/me/agents", { wallet: ident })).agents as { channel: string; paid: string; state: string }[];
console.log("listed", listed.map((x) => `${x.channel.slice(0, 8)} paid ${x.paid} ${x.state}`).join(", "));
if (listed.length !== 2 || listed.find((x) => x.channel === a.channel)?.paid !== "200000") throw new Error("the list is wrong");

// Someone else can't stop it.
const thief = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
await thief.init();
const forged = await thief.signData(hex(`Stop my Yada agent ${a.channel}`), await thief.getChangeAddress());
const refused = await fetch(`${YADA}/api/me/agents/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: ident, channel: a.channel, signed: forged }) });
console.log("a stop signed by another wallet:", refused.status);
if (refused.status !== 401) throw new Error("a forged stop must be refused");

// The owner stops both: Yada cashes 0.2 ADA from the first, sends the idle one back whole.
const s1 = await stop(a.channel);
const s2 = await stop(idle.channel);
console.log("stopped", s1.state, s1.closedTx, "|", s2.state, s2.closedTx);
await confirmed(s1.closedTx);
await confirmed(s2.closedTx);
await sleep(3000);
const after = await lovelaceAt(ownerAddress);
// Back: 19.8 + 10 = 29.8 ADA of the 30 locked.
console.log(`owner: ${Number(before) / 1e6} → ${Number(afterOpen) / 1e6} after opening → ${Number(after) / 1e6} after stopping`);
if (after - afterOpen !== 29_800_000n) throw new Error(`expected 29.8 ADA back, got ${Number(after - afterOpen) / 1e6}`);

try {
  await agent.staking(1);
  throw new Error("a stopped agent must not pay");
} catch (e) {
  if (String(e).includes("must not pay")) throw e;
  console.log("the stopped agent is refused:", e instanceof Error ? e.message : e);
}
console.log("OK");
