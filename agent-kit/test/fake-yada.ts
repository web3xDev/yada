// A stand-in for Yada's agent API: answers 402 until it sees a payment
// header, then 200 with the data and a settlement receipt. It also sells
// prepaid credits like Yada: GET /api/agent/credits (paid) gives a token that
// later requests send in x-yada-credits instead of paying.
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import type { SchemeNetworkClient } from "@x402/core/types";

export const TX = "69ff91ddfbd3712fb27d4af33c65021f9434e79cf721b4280712d2169479703b";

// Tests never touch the real ~/.yada/credits.json.
process.env.YADA_CREDITS_FILE = join(mkdtempSync(join(tmpdir(), "yada-agent-")), "credits.json");

export type Fake = {
  base: string;
  server: Server;
  paid: unknown[];
  requests: string[];
  price: { amount: string };
  /** Refuse this many signed payments at the check (like a stale coin). */
  refuse: number;
  /** Credits left per token sold. */
  tokens: Map<string, number>;
  /** Requests in a pack. */
  pack: number;
  /** Behave like an older Yada that sells no credits. */
  noCredits: boolean;
};

export async function startFakeYada(): Promise<Fake> {
  const fake: Fake = {
    base: "",
    server: null as never,
    paid: [],
    requests: [],
    price: { amount: "1000000" },
    refuse: 0,
    tokens: new Map(),
    pack: 3,
    noCredits: false,
  };
  fake.server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    fake.requests.push(url.pathname + url.search);
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/api/agent") {
      return json(200, { service: "Yada agent API", payment: {}, routes: { "GET /api/agent/staking": "pools" } });
    }
    if (url.pathname === "/api/agent/ask" && !url.searchParams.get("q")) return json(400, { error: "Add your question" });
    const buying = url.pathname === "/api/agent/credits";
    if ((buying || url.pathname === "/api/agent/credits/balance") && fake.noCredits) return json(404, { error: "Not found" });
    const token = req.headers["x-yada-credits"] as string | undefined;
    if (url.pathname === "/api/agent/credits/balance") {
      const left = token === undefined ? undefined : fake.tokens.get(token);
      return left === undefined ? json(404, { error: "Unknown token" }) : json(200, { credits: left });
    }
    const left = !buying && token && !fake.noCredits ? fake.tokens.get(token) : undefined;
    if (left !== undefined && left > 0) {
      fake.tokens.set(token!, left - 1);
      return json(200, dataFor(url), { "x-yada-credits-left": String(left - 1) });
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
    let data: unknown = dataFor(url);
    if (buying) {
      const t = `yada_test_${fake.tokens.size + 1}`;
      fake.tokens.set(t, fake.pack);
      data = { token: t, credits: fake.pack, header: "x-yada-credits" };
    }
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
