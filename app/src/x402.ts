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
import { ask, chatAvailable } from "./agent.js";
import { balance, CREDITS_HEADER, CREDITS_LEFT_HEADER, issue, packSize, refund, spend } from "./credits.js";
import { getChain } from "./chain.js";
import { bestStakingPools, KOIOS } from "./data.js";
import { swapQuote } from "./quote.js";

// The agent door: other AI agents buy Yada's data per request with x402.
// Each paid route answers 402 with the price; the agent signs a small Cardano
// payment to Yada's treasury, retries, and gets the data once it settles.
// Yada runs its own facilitator (verify + broadcast) over Koios.
//
// Every Cardano payment must move ~1 ADA (the minimum an output holds), so a
// single request costs 1 ADA. To make requests cheap, an agent can instead buy
// a pack of credits once (GET /api/agent/credits, 1 ADA for 100 requests) and
// send the token it gets in the x-yada-credits header: each request then takes
// one credit and needs no payment of its own. See credits.ts.

const NETWORK = "cardano:preprod";
const KOIOS_URL = KOIOS.preprod;

/** Price per request: 1 cent in tUSDM, or 1 ADA (a Cardano output needs ~1 ADA minimum). */
const PRICE_USDM = "$0.01";
const PRICE_LOVELACE = { amount: "1000000", asset: "lovelace" };

/** Buys a pack of credits; priced in ADA only. */
const CREDITS_PATH = "/api/agent/credits";
const CREDITS_BALANCE_PATH = "/api/agent/credits/balance";
const creditsDescription = () =>
  `Buy ${packSize()} prepaid requests for 1 ADA (about ${(1 / packSize()).toFixed(3)} ADA each). ` +
  `Answers { token, credits }; send the token in the ${CREDITS_HEADER} header with any paid route instead of paying again.`;

type PaidRoute = {
  description: string;
  /** Checked before asking for payment, so a bad request or a missing service never costs the agent. */
  precheck?: (url: URL) => string | null;
  handler: (url: URL) => Promise<unknown>;
};

const MAX_QUESTION = 1000;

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
    precheck: (url) => {
      const ada = Number(url.searchParams.get("ada") ?? 10);
      return ada > 0 && ada <= 1_000_000 ? null : "ada must be a positive number up to 1000000";
    },
    handler: (url) => swapQuote(Number(url.searchParams.get("ada") ?? 10)),
  },
  "/api/agent/ask": {
    description:
      "Ask Yada's AI (Claude, with live Koios and Minswap data) a Cardano question; it answers in plain words. ?q=question (max 1000 chars). Read-only: it never moves funds.",
    precheck: (url) => {
      const q = (url.searchParams.get("q") ?? "").trim();
      if (!q) return "Add your question as ?q=...";
      if (q.length > MAX_QUESTION) return `Question too long (max ${MAX_QUESTION} characters)`;
      return chatAvailable() ? null : "Yada's AI is not configured on this server.";
    },
    handler: async (url) => ({ network: "preprod", ...(await ask((url.searchParams.get("q") ?? "").trim())) }),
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
  const payTo = process.env.YADA_TREASURY ?? (pending ? (await pending).treasury : null);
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
  routes[`GET ${CREDITS_PATH}`] = {
    description: creditsDescription(),
    mimeType: "application/json",
    serviceName: "Yada",
    accepts: [{ scheme: "exact", network: NETWORK, payTo, price: PRICE_LOVELACE, maxTimeoutSeconds: 600, extra }],
  };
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

function write(res: ServerResponse, r: HTTPResponseInstructions, extraHeaders: Record<string, string> = {}) {
  const isJson = !r.isHtml && typeof r.body !== "string";
  res.writeHead(r.status, {
    "content-type": r.isHtml ? "text/html; charset=utf-8" : "application/json; charset=utf-8",
    ...r.headers,
    ...extraHeaders,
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
      credits: {
        buy: `GET ${CREDITS_PATH}`,
        price: "1 ADA",
        requests: packSize(),
        header: CREDITS_HEADER,
        balance: `GET ${CREDITS_BALANCE_PATH}`,
      },
      routes: Object.fromEntries([
        ...Object.entries(PAID).map(([p, r]) => [`GET ${p}`, r.description]),
        [`GET ${CREDITS_PATH}`, creditsDescription()],
      ]),
    });
  }
  const token = (req.headers[CREDITS_HEADER] as string | undefined)?.trim() || undefined;
  if (url.pathname === CREDITS_BALANCE_PATH && req.method === "GET") {
    if (!token) return json(400, { error: `Send your token in the ${CREDITS_HEADER} header` });
    const left = balance(token);
    return left === null ? json(404, { error: "Unknown token" }) : json(200, { credits: left });
  }
  const buying = url.pathname === CREDITS_PATH;
  const route = PAID[url.pathname];
  if ((!route && !buying) || req.method !== "GET") return json(404, { error: "Not found" });
  const problem = route?.precheck?.(url);
  if (problem) return json(problem.includes("not configured") ? 503 : 400, { error: problem });

  // Prepaid: a token with credits left pays for this request, with no new payment.
  if (route && token) {
    const left = spend(token);
    if (left !== null) {
      let body: unknown;
      try {
        body = await route.handler(url);
      } catch (e) {
        const back = refund(token);
        res.writeHead(500, { "content-type": "application/json; charset=utf-8", [CREDITS_LEFT_HEADER]: String(back ?? 0) });
        return void res.end(JSON.stringify({ error: e instanceof Error ? e.message : "Failed" }));
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", [CREDITS_LEFT_HEADER]: String(left) });
      return void res.end(JSON.stringify(body));
    }
    // Unknown or used up: fall through to the normal 402, which says so.
  }
  const tokenHeaders: Record<string, string> = route && token ? { [CREDITS_LEFT_HEADER]: "0" } : {};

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
  if (result.type === "payment-error") return write(res, result.response, tokenHeaders);
  if (result.type === "no-payment-required") return json(200, route ? await route.handler(url) : {});

  // Paid: compute the answer, then settle (broadcast the payment) before replying.
  // A credits pack has nothing to compute first: the token is made once the payment settled.
  let body: unknown;
  try {
    body = route ? await route.handler(url) : null;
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
  if (buying) body = { ...issue({ payer: settled.payer, transaction: settled.transaction }), header: CREDITS_HEADER };
  res.writeHead(200, { "content-type": "application/json; charset=utf-8", ...settled.headers });
  res.end(JSON.stringify(body));
}
