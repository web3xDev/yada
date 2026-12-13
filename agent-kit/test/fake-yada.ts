// A stand-in for Yada's agent API: answers 402 until it sees a payment
// header, then 200 with the data and a settlement receipt. Like Yada, it also
// takes payment channels: a request with x-yada-channel / x-yada-voucher is
// paid by a signed voucher for the new total. Its "chain" is `fake.chain`,
// which the test wallet (testWallet) writes to when it opens a channel.
import { createPrivateKey, createPublicKey, randomBytes, sign, verify } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { SchemeNetworkClient } from "@x402/core/types";

import { type ChannelRef, type ChannelWallet, channelScriptFor, voucherMessage } from "../src/channel.js";

export const TX = "69ff91ddfbd3712fb27d4af33c65021f9434e79cf721b4280712d2169479703b";

// Tests never touch the real ~/.yada/channels.json.
process.env.YADA_CHANNEL_FILE = join(mkdtempSync(join(tmpdir(), "yada-agent-")), "channels.json");

export const YADA_KEY_HASH = "11".repeat(28);
/** Lovelace per request through a channel, like Yada. */
const PRICES: Record<string, string> = {
  "GET /api/agent/staking": "100000",
  "GET /api/agent/quote": "100000",
  "GET /api/agent/ask": "3000000",
};
type OnChain = { locked: bigint; agentKey: string; expires: number; datum: string };

export type Fake = {
  base: string;
  server: Server;
  paid: unknown[];
  requests: string[];
  price: { amount: string };
  /** Refuse this many signed payments at the check (like a stale coin). */
  refuse: number;
  /** Channel outputs "on-chain", by `<tx>#<index>`. */
  chain: Map<string, OnChain>;
  /** What Yada holds per channel: the highest total signed. */
  held: Map<string, bigint>;
  /** Answer 409 ("can't see it yet") this many times. */
  unseen: number;
  /** Behave like a Yada that takes no channels. */
  noChannels: boolean;
  /** Channels Yada closed (it answers 410 for them). */
  closed: Set<string>;
};

export async function startFakeYada(): Promise<Fake> {
  const fake: Fake = {
    base: "",
    server: null as never,
    paid: [],
    requests: [],
    price: { amount: "1000000" },
    refuse: 0,
    chain: new Map(),
    held: new Map(),
    unseen: 0,
    noChannels: false,
    closed: new Set(),
  };
  fake.server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    fake.requests.push(url.pathname + url.search);
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/api/agent") {
      const script = channelScriptFor(YADA_KEY_HASH);
      const channel =
        fake.noChannels || !script
          ? null
          : {
              yadaKeyHash: YADA_KEY_HASH,
              scriptHash: script.scriptHash,
              address: "addr_test1_channel",
              minLockLovelace: "5000000",
              minHoursAtOpen: 24,
              perRequestLovelace: PRICES,
            };
      return json(200, { service: "Yada agent API", payment: {}, channel, routes: { "GET /api/agent/staking": "pools" } });
    }
    if (url.pathname === "/api/agent/ask" && !url.searchParams.get("q")) return json(400, { error: "Add your question" });
    const ref = req.headers["x-yada-channel"] as string | undefined;
    if (url.pathname === "/api/agent/channel") {
      const c = ref ? fake.chain.get(ref) : undefined;
      if (!c) return json(404, { error: "unknown" });
      const paid = fake.held.get(ref!) ?? 0n;
      return json(200, { channel: ref, locked: String(c.locked), paid: String(paid), left: String(c.locked - paid), expires: c.expires, closedTx: null });
    }
    if (ref) {
      if (fake.unseen > 0) {
        fake.unseen -= 1;
        return json(409, { error: "Yada can't see this channel on-chain yet." });
      }
      const c = fake.chain.get(ref);
      if (!c) return json(409, { error: "Yada can't see this channel on-chain yet." });
      if (fake.closed.has(ref)) return json(410, { error: "This channel is closed. Open a new one." });
      const [amountS, sigHex] = String(req.headers["x-yada-voucher"] ?? "").split(".");
      const amount = BigInt(amountS || "0");
      const paid = fake.held.get(ref) ?? 0n;
      const price = BigInt(PRICES[`GET ${url.pathname}`]);
      const heads = (p: bigint) => ({ "x-yada-channel-paid": String(p), "x-yada-channel-left": String(c.locked - p) });
      if (amount < paid + price || amount > c.locked) return json(402, { error: "voucher too low or too high" }, heads(paid));
      const [txHash, i] = ref.split("#");
      const pub = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(c.agentKey, "hex")]), format: "der", type: "spki" });
      if (!verify(null, voucherMessage({ txHash, outputIndex: Number(i) }, amount), pub, Buffer.from(sigHex ?? "", "hex"))) {
        return json(401, { error: "bad signature" });
      }
      fake.held.set(ref, amount);
      return json(200, dataFor(url), heads(amount));
    }
    let sig = req.headers["payment-signature"] as string | undefined;
    if (sig && fake.refuse > 0) {
      fake.refuse -= 1;
      sig = undefined;
    }
    if (!sig) {
      const required = {
        x402Version: 2,
        error: "Payment required",
        resource: { url: url.toString(), description: "test", mimeType: "application/json" },
        accepts: [
          {
            scheme: "exact",
            network: "cardano:preprod",
            asset: "lovelace",
            amount: fake.price.amount,
            payTo: "addr_test1treasury",
            maxTimeoutSeconds: 600,
            extra: {},
          },
        ],
      };
      return json(402, {}, { "payment-required": encodePaymentRequiredHeader(required as never) });
    }
    fake.paid.push(decodePaymentSignatureHeader(sig));
    const data: unknown = dataFor(url);
    const receipt = encodePaymentResponseHeader({ success: true, transaction: TX, network: "cardano:preprod", payer: "addr_test1agent" } as never);
    json(200, data, { "payment-response": receipt });
  });
  await new Promise<void>((r) => fake.server.listen(0, r));
  fake.base = `http://localhost:${(fake.server.address() as AddressInfo).port}`;
  return fake;
}

function dataFor(url: URL): unknown {
  return url.pathname === "/api/agent/staking"
    ? { network: "preprod", source: "koios", pools: Array.from({ length: Number(url.searchParams.get("count")) }, (_, i) => ({ rank: i + 1 })) }
    : url.pathname === "/api/agent/quote"
      ? { network: "preprod", adaIn: Number(url.searchParams.get("ada")), expectedOut: 4.2, symbol: url.searchParams.get("token") ?? "tUSDM" }
      : { network: "preprod", answer: `You asked: ${url.searchParams.get("q")}`, model: "test" };
}

/** Signs nothing: returns a recognisable payload instead of a Cardano transaction. */
export const fakeScheme: SchemeNetworkClient = {
  scheme: "exact",
  createPaymentPayload: async (x402Version) => ({ x402Version, payload: { transaction: "signed-by-test" } }),
} as SchemeNetworkClient;

/** A wallet whose channel opens land in `fake.chain` (and in `opened`). */
export function testWallet(fake: Fake): ChannelWallet & { opened: ChannelRef[]; refunds: ChannelRef[] } {
  const priv = createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), randomBytes(32)]),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(12).toString("hex");
  const opened: ChannelRef[] = [];
  const refunds: ChannelRef[] = [];
  return {
    address: "addr_test1vqxk6e7cnpk778hdqlnw84ar4wtwqzldwyace9p2kjgqldcmrx7ag",
    publicKey,
    opened,
    refunds,
    signVoucher: (ref, amount) => sign(null, voucherMessage(ref, amount), priv).toString("hex"),
    async open(_address, lovelace, datum) {
      const ref = { txHash: randomBytes(32).toString("hex"), outputIndex: 0 };
      fake.chain.set(`${ref.txHash}#0`, { locked: lovelace, agentKey: publicKey, expires: Date.now() + 72 * 3600_000, datum });
      opened.push(ref);
      return ref;
    },
    async refund(ref) {
      if (!fake.chain.delete(`${ref.txHash}#${ref.outputIndex}`)) throw new Error("Channel is not on-chain");
      refunds.push(ref);
      return "ab".repeat(32);
    },
  };
}
