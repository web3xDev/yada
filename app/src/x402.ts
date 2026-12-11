import type { IncomingMessage, ServerResponse } from "node:http";

import { toFacilitatorCardanoSigner } from "@x402/cardano";
import { ExactCardanoScheme as CardanoFacilitatorScheme } from "@x402/cardano/exact/facilitator";
import { ExactCardanoScheme as CardanoServerScheme } from "@x402/cardano/exact/server";
import { x402Facilitator } from "@x402/core/facilitator";
import {
  type FacilitatorClient,
  type HTTPAdapter,
  type HTTPResponseInstructions,
  type RoutesConfig,
  x402HTTPResourceServer,
  x402ResourceServer,
} from "@x402/core/server";
import { ADA_TUSDM_PREPROD, MINSWAP_PREPROD, minimumReceive, quote } from "yada-off-chain";
import { fetchPool } from "yada-off-chain/node";

import { getChain } from "./chain.js";
import { bestStakingPools, KOIOS, type Network } from "./data.js";

// The agent door: other AI agents buy Yada's data per request with x402.
// Each paid route answers 402 with the price; the agent signs a small Cardano
// payment to Yada's treasury, retries, and gets the data once it settles.
// Yada runs its own facilitator (verify + broadcast) over Koios.

const NETWORK = "cardano:preprod";
const KOIOS_URL = KOIOS.preprod;

/** Price per request: 1 cent in tUSDM, or 1 ADA (a Cardano output needs ~1 ADA minimum). */
const PRICE_USDM = "$0.01";
const PRICE_LOVELACE = { amount: "1000000", asset: "lovelace" };

type PaidRoute = {
  description: string;
  handler: (url: URL) => Promise<unknown>;
};

const PAID: Record<string, PaidRoute> = {
  "/api/agent/staking": {
    description: "Cardano staking pools ranked by recent return on stake (Koios data). ?count=1..10",
    handler: async (url) => {
      const count = Math.min(10, Math.max(1, Number(url.searchParams.get("count") ?? 5)));
      return { network: "preprod", source: "koios", pools: await bestStakingPools("preprod", count) };
    },
  },
  "/api/agent/quote": {
    description: "Live Minswap V2 quote for swapping ADA to tUSDM on preprod. ?ada=amount",
    handler: async (url) => {
      const ada = Number(url.searchParams.get("ada") ?? 10);
      if (!(ada > 0 && ada <= 1_000_000)) throw new Error("ada must be a positive number");
      const pending = getChain();
      if (!pending) throw new Error("Chain access is not configured on this server.");
      const c = await pending;
      const { pool } = await fetchPool(c.provider, ADA_TUSDM_PREPROD, MINSWAP_PREPROD.poolPolicy);
      const amountIn = BigInt(Math.round(ada * 1e6));
      const out = quote(pool, "AToB", amountIn);
      return {
        network: "preprod",
        pool: "Minswap V2 ADA/tUSDM",
        adaIn: ada,
        expectedOut: Number(out) / 1e6,
        minimumOutAt1PctSlippage: Number(minimumReceive(out, 100n)) / 1e6,
        symbol: ADA_TUSDM_PREPROD.symbol,
      };
    },
  },
};

/** Wraps an in-process facilitator so the resource server can call it directly. */
class LocalFacilitator implements FacilitatorClient {
  constructor(private readonly f: x402Facilitator) {}
  verify: FacilitatorClient["verify"] = (p, r) => this.f.verify(p, r);
  settle: FacilitatorClient["settle"] = (p, r) => this.f.settle(p, r);
  getSupported: FacilitatorClient["getSupported"] = async () =>
    this.f.getSupported() as Awaited<ReturnType<FacilitatorClient["getSupported"]>>;
}

let http: Promise<x402HTTPResourceServer> | null = null;

async function httpServer(): Promise<x402HTTPResourceServer> {
  const pending = getChain();
  const payTo = process.env.YADA_TREASURY ?? (pending ? (await pending).deployment.descriptor.guard.treasury : null);
  if (!payTo) throw new Error("No treasury address: set YADA_TREASURY or deploy the Yada wallet first.");

  const provider = { koios: { baseUrl: KOIOS_URL }, requestTimeoutMs: 120_000 };
  const facilitator = new x402Facilitator().register(
    NETWORK,
    new CardanoFacilitatorScheme(toFacilitatorCardanoSigner({ network: NETWORK, provider, awaitConfirmation: true })),
  );
  const server = new x402ResourceServer(new LocalFacilitator(facilitator)).register(
    "cardano:*",
    new CardanoServerScheme(),
  );

  // Koios can prove block inclusion but not depth, so settle on inclusion (0).
  const extra = { confirmationPolicy: { l1Confirmations: 0 } };
  const routes: RoutesConfig = {};
  for (const [path, r] of Object.entries(PAID)) {
    routes[`GET ${path}`] = {
      description: r.description,
      mimeType: "application/json",
      serviceName: "Yada",
      accepts: [
        { scheme: "exact", network: NETWORK, payTo, price: PRICE_USDM, maxTimeoutSeconds: 600, extra },
        { scheme: "exact", network: NETWORK, payTo, price: PRICE_LOVELACE, maxTimeoutSeconds: 600, extra },
      ],
    };
  }
  const s = new x402HTTPResourceServer(server, routes);
  await s.initialize();
  return s;
}

function adapter(req: IncomingMessage, url: URL): HTTPAdapter {
  const header = (name: string) => {
    const v = req.headers[name.toLowerCase()];
    return Array.isArray(v) ? v[0] : v;
  };
  return {
    getHeader: header,
    getMethod: () => req.method ?? "GET",
    getPath: () => url.pathname,
    getUrl: () => url.toString(),
    getAcceptHeader: () => header("accept") ?? "",
    getUserAgent: () => header("user-agent") ?? "",
    getQueryParams: () => Object.fromEntries(url.searchParams),
    getQueryParam: (n) => url.searchParams.get(n) ?? undefined,
  };
}

function write(res: ServerResponse, r: HTTPResponseInstructions) {
  const isJson = !r.isHtml && typeof r.body !== "string";
  res.writeHead(r.status, {
    "content-type": r.isHtml ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
    ...r.headers,
  });
  res.end(r.body === undefined ? "" : isJson ? JSON.stringify(r.body) : String(r.body));
}

/** GET /api/agent (free index) and the paid /api/agent/* routes. */
export async function agentApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/api/agent/" || url.pathname === "/api/agent") {
    return json(200, {
      service: "Yada agent API",
      payment: { protocol: "x402", network: NETWORK, price: [PRICE_USDM + " (tUSDM)", "1 ADA"] },
      routes: Object.fromEntries(Object.entries(PAID).map(([p, r]) => [`GET ${p}`, r.description])),
    });
  }
  const route = PAID[url.pathname];
  if (!route || req.method !== "GET") return json(404, { error: "Not found" });

  http ??= httpServer();
  let s: x402HTTPResourceServer;
  try {
    s = await http;
  } catch (e) {
    http = null;
    return json(503, { error: e instanceof Error ? e.message : "Payments unavailable" });
  }

  const context = {
    adapter: adapter(req, url),
    path: url.pathname,
    method: req.method,
    paymentHeader: (req.headers["payment-signature"] ?? req.headers["x-payment"]) as string | undefined,
  };
  const result = await s.processHTTPRequest(context);
  if (result.type === "payment-error") return write(res, result.response);
  if (result.type === "no-payment-required") return json(200, await route.handler(url));

  // Paid: compute the answer, then settle (broadcast the payment) before replying.
  let body: unknown;
  try {
    body = await route.handler(url);
  } catch (e) {
    await result.cancellationDispatcher.cancel({ reason: "handler_threw", error: e }).catch(() => {});
    return json(500, { error: e instanceof Error ? e.message : "Failed" });
  }
  const settled = await s.processSettlement(
    result.paymentPayload,
    result.paymentRequirements,
    result.declaredExtensions,
    { request: context },
    undefined,
    result.beforeHandlerSettlement,
  );
  if (!settled.success) return write(res, settled.response);
  res.writeHead(200, { "content-type": "application/json; charset=utf-8", ...settled.headers });
  res.end(JSON.stringify(body));
}
