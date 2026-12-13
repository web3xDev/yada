import { createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { mConStr0, serializeData, type UTxO } from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type ChannelRef, voucherMessage } from "yada-off-chain";

// Agents pay through a Yada channel: the chain is a stand-in here (a fake
// backend that "has" the channel outputs we put in it, and records claims).

vi.mock("../src/chain", () => ({ getChain: () => null }));
const bestStakingPools = vi.fn(async (): Promise<unknown[]> => []);
vi.mock("../src/data", () => ({
  KOIOS: { preprod: "https://preprod.koios.rest/api/v1" },
  koiosToken: () => undefined,
  bestStakingPools: () => bestStakingPools(),
}));

process.env.YADA_TREASURY =
  "addr_test1qqxk6e7cnpk773hdqlnw84ar4wtwqzldwyace9p2kjgqldc0rshzumdu6hnt8t7r0x2algw6vdrhqaq7e4wgkdu95ndqepy83t";
process.env.YADA_ADA_USD = "0.16"; // a fixed rate: $0.016 is 0.1 ADA, $0.80 is 5 ADA
process.env.YADA_DATA_DIR = mkdtempSync(join(tmpdir(), "yada-channels-"));
const channel = await import("../src/channel");
const { agentApi } = await import("../src/x402");

const AGENT_ADDRESS = "addr_test1vqxk6e7cnpk778hdqlnw84ar4wtwqzldwyace9p2kjgqldcmrx7ag";
const SCRIPT_HASH = "5c".repeat(28);
const SCRIPT_ADDRESS = "addr_test1wpw9chzut3w9chzut3w9chzut3w9chzut3w9chzut3w9chqzhh58g";
const DAY = 24 * 3600_000;

function agentKey() {
  const seed = randomBytes(32);
  const priv = createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
    format: "der",
    type: "pkcs8",
  });
  const vk = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(12).toString("hex");
  return { vk, voucher: (ref: ChannelRef, amount: bigint) => `${amount}.${sign(null, voucherMessage(ref, amount), priv).toString("hex")}` };
}

const utxos = new Map<string, UTxO>();
const claims: { ref: string; amount: bigint; until: bigint }[] = [];
const refunds: string[] = [];
let n = 0;

function openChannel(o: { lovelace?: bigint; expiresIn?: number; tokens?: boolean; key?: string; address?: string } = {}) {
  const k = agentKey();
  const ref = { txHash: (++n).toString(16).padStart(64, "0"), outputIndex: 0 };
  const datum = mConStr0([o.key ?? k.vk, addressToData(AGENT_ADDRESS), BigInt(Date.now() + (o.expiresIn ?? 3 * DAY))]);
  const amount = [{ unit: "lovelace", quantity: String(o.lovelace ?? 10_000_000n) }];
  if (o.tokens) amount.push({ unit: "ab".repeat(28) + "01", quantity: "1" });
  utxos.set(`${ref.txHash}#0`, {
    input: ref,
    output: { address: o.address ?? SCRIPT_ADDRESS, amount, plutusData: serializeData(datum) },
  } as UTxO);
  return { ...k, ref, header: `${ref.txHash}#0` };
}

channel.useBackend({
  networkId: 0,
  keyHash: "11".repeat(28),
  scriptHash: SCRIPT_HASH,
  address: SCRIPT_ADDRESS,
  fetchUtxo: async (ref) => utxos.get(`${ref.txHash}#${ref.outputIndex}`) ?? null,
  claim: async (utxo, _d, amount, _sig, until) => {
    claims.push({ ref: `${utxo.input.txHash}#${utxo.input.outputIndex}`, amount, until });
    return "c1".repeat(32);
  },
  refund: async (utxo) => {
    refunds.push(`${utxo.input.txHash}#${utxo.input.outputIndex}`);
    return "r1".repeat(32);
  },
  fetchAll: async () => [...utxos.values()].filter((u) => u.output.address === SCRIPT_ADDRESS),
});

const get = (path: string, c?: { header: string }, voucher?: string) =>
  agentApi(
    new Request(`http://localhost${path}`, {
      headers: c ? { "x-yada-channel": c.header, ...(voucher ? { "x-yada-voucher": voucher } : {}) } : {},
    }),
  );

beforeEach(() => {
  claims.length = 0;
  refunds.length = 0;
});

describe("paying through a Yada channel", () => {
  it("lists the channel terms in the free index", async () => {
    const body = await (await get("/api/agent")).json();
    expect(body.channel).toMatchObject({
      yadaKeyHash: "11".repeat(28),
      scriptHash: SCRIPT_HASH,
      address: SCRIPT_ADDRESS,
      minLockLovelace: "5000000",
      headers: { channel: "x-yada-channel", voucher: "x-yada-voucher" },
    });
    expect(body.channel.perRequestLovelace).toMatchObject({ "GET /api/agent/staking": "100000", "GET /api/agent/ask": "5000000" });
  });

  it("answers for a voucher with the new total, with no payment", async () => {
    const c = openChannel();
    const res = await get("/api/agent/staking", c, c.voucher(c.ref, 100_000n));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-yada-channel-paid")).toBe("100000");
    expect(res.headers.get("x-yada-channel-left")).toBe("9900000");
    const second = await get("/api/agent/staking", c, c.voucher(c.ref, 200_000n));
    expect(second.headers.get("x-yada-channel-paid")).toBe("200000");
    const status = await (await get("/api/agent/channel", c)).json();
    expect(status).toMatchObject({ locked: "10000000", paid: "200000", left: "9800000", closedTx: null });
    // Stored on disk, so a restart can still cash it.
    expect(readFileSync(join(process.env.YADA_DATA_DIR!, "channels.json"), "utf-8")).toContain(c.header);
  });

  it("refuses a voucher that is too low, replayed, too high, or signed by someone else", async () => {
    const c = openChannel();
    expect((await get("/api/agent/staking", c, c.voucher(c.ref, 100_000n))).status).toBe(200);
    const replay = await get("/api/agent/staking", c, c.voucher(c.ref, 100_000n));
    expect(replay.status).toBe(402);
    expect(replay.headers.get("x-yada-channel-paid")).toBe("100000");
    expect((await get("/api/agent/staking", c, c.voucher(c.ref, 150_000n))).status).toBe(402);
    expect((await get("/api/agent/staking", c, c.voucher(c.ref, 10_000_001n))).status).toBe(402);
    const other = agentKey();
    expect((await get("/api/agent/staking", c, other.voucher(c.ref, 200_000n))).status).toBe(401);
    // A voucher signed for another channel is useless here.
    const d = openChannel();
    expect((await get("/api/agent/staking", c, c.voucher(d.ref, 200_000n))).status).toBe(401);
    expect((await get("/api/agent/staking", c, "nonsense")).status).toBe(400);
  });

  it("charges a question 5 ADA", async () => {
    process.env.ANTHROPIC_API_KEY = "test";
    const c = openChannel();
    // The AI itself isn't reachable in tests; what matters is the price check.
    const low = await get("/api/agent/ask?q=hi", c, c.voucher(c.ref, 100_000n));
    expect(low.status).toBe(402);
    expect((await low.json()).error).toContain("5000000");
  });

  it("does not charge when Yada fails to answer, or for a bad request", async () => {
    const c = openChannel();
    expect((await get("/api/agent/quote?ada=-1", c, c.voucher(c.ref, 100_000n))).status).toBe(400);
    bestStakingPools.mockRejectedValueOnce(new Error("Koios down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await get("/api/agent/staking", c, c.voucher(c.ref, 100_000n));
    spy.mockRestore();
    expect(failed.status).toBe(500);
    // The same total works again: the failed request was not charged.
    expect((await get("/api/agent/staking", c, c.voucher(c.ref, 100_000n))).status).toBe(200);
  });

  it("serves only channels that pass the opening checks", async () => {
    const expect400 = async (c: ReturnType<typeof openChannel>) =>
      expect((await get("/api/agent/staking", c, c.voucher(c.ref, 100_000n))).status).toBe(400);
    await expect400(openChannel({ lovelace: 4_000_000n })); // too small
    await expect400(openChannel({ expiresIn: 12 * 3600_000 })); // too short
    await expect400(openChannel({ tokens: true })); // not only ADA
    await expect400(openChannel({ key: "ab".repeat(28) })); // bad agent key
    await expect400(openChannel({ address: AGENT_ADDRESS })); // not at the channel script
    const unseen = { ...agentKey(), ref: { txHash: "ee".repeat(32), outputIndex: 0 }, header: `${"ee".repeat(32)}#0` };
    expect((await get("/api/agent/staking", unseen, unseen.voucher(unseen.ref, 100_000n))).status).toBe(409);
  });

  it("closes channels near their deadline with the latest voucher, and then stops serving them", async () => {
    const c = openChannel({ expiresIn: 2 * DAY });
    const idle = openChannel({ expiresIn: 2 * DAY }); // nothing paid: left for the agent to refund
    const later = openChannel({ expiresIn: 5 * DAY });
    for (const x of [c, later]) {
      expect((await get("/api/agent/staking", x, x.voucher(x.ref, 100_000n))).status).toBe(200);
    }
    expect((await get("/api/agent/staking", c, c.voucher(c.ref, 300_000n))).status).toBe(200);
    expect((await channel.closeDueChannels()).closed).toEqual([]); // not due yet
    expect(idle.header).toBeTruthy();

    const soon = Date.now() + 2 * DAY - 90 * 60_000; // 1.5 h before c's deadline
    const run = await channel.closeDueChannels(soon);
    expect(run.closed).toEqual([c.header]);
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({ ref: c.header, amount: 300_000n });
    expect(claims[0].until).toBeLessThan(BigInt(Date.now() + 2 * DAY));
    expect((await channel.closeDueChannels(soon)).closed).toEqual([]); // once only
    expect((await get("/api/agent/staking", c, c.voucher(c.ref, 400_000n))).status).toBe(410);
    expect((await (await get("/api/agent/channel", c)).json()).closedTx).toBe("c1".repeat(32));
  });
});

describe("an owner's agents (Connect an agent on the site)", () => {
  const OTHER = "addr_test1qqxk6e7cnpk773hdqlnw84ar4wtwqzldwyace9p2kjgqldc0rshzumdu6hnt8t7r0x2algw6vdrhqaq7e4wgkdu95ndqepy83t";

  it("lists the owner's channels from the chain, used or not", async () => {
    const used = openChannel();
    const fresh = openChannel();
    expect((await get("/api/agent/staking", used, used.voucher(used.ref, 100_000n))).status).toBe(200);
    const mine = await channel.ownerChannels(AGENT_ADDRESS);
    const byRef = Object.fromEntries(mine.map((m) => [m.channel, m]));
    expect(byRef[used.header]).toMatchObject({ paid: "100000", left: "9900000", state: "open" });
    expect(byRef[fresh.header]).toMatchObject({ paid: "0", left: "10000000", state: "open", agentKey: fresh.vk });
    expect(await channel.ownerChannels(OTHER)).toEqual([]);
  });

  it("stop: cashes the latest voucher now, then takes no more", async () => {
    const c = openChannel();
    expect((await get("/api/agent/staking", c, c.voucher(c.ref, 200_000n))).status).toBe(200);
    const stopped = await channel.stopChannel(AGENT_ADDRESS, c.header);
    expect(stopped).toMatchObject({ state: "closed", closedTx: "c1".repeat(32), paid: "200000" });
    expect(claims).toEqual([expect.objectContaining({ ref: c.header, amount: 200_000n })]);
    expect((await get("/api/agent/staking", c, c.voucher(c.ref, 300_000n))).status).toBe(410);
    // Again: nothing more happens.
    await channel.stopChannel(AGENT_ADDRESS, c.header);
    expect(claims).toHaveLength(1);
  });

  it("stop with nothing paid: Yada sends everything back", async () => {
    const c = openChannel();
    expect(await channel.stopChannel(AGENT_ADDRESS, c.header)).toMatchObject({ state: "closed", closedTx: "r1".repeat(32) });
    expect(refunds).toEqual([c.header]);
    expect(claims).toEqual([]);
    expect((await get("/api/agent/staking", c, c.voucher(c.ref, 100_000n))).status).toBe(410);
  });

  it("only the owner can stop", async () => {
    const c = openChannel();
    await expect(channel.stopChannel(OTHER, c.header)).rejects.toThrow("isn't yours");
    expect((await get("/api/agent/staking", c, c.voucher(c.ref, 100_000n))).status).toBe(200);
    await expect(channel.stopChannel(OTHER, c.header)).rejects.toThrow("isn't yours");
    expect(claims).toEqual([]);
  });
});

it("sees what another copy of this module wrote to the file (Next.js may load it twice)", async () => {
  const c = openChannel();
  expect((await get("/api/agent/staking", c, c.voucher(c.ref, 100_000n))).status).toBe(200);
  const path = join(process.env.YADA_DATA_DIR!, "channels.json");
  const all = JSON.parse(readFileSync(path, "utf-8"));
  all[c.header].amount = "700000"; // the other copy took a later voucher
  writeFileSync(path, JSON.stringify(all));
  utimesSync(path, new Date(), new Date(Date.now() + 5_000));
  expect((await (await get("/api/agent/channel", c)).json()).paid).toBe("700000");
});

it("keeps no credits file", () => {
  expect(existsSync(join(process.env.YADA_DATA_DIR!, "credits.json"))).toBe(false);
});
