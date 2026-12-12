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
import { SWAP_SYMBOLS, swapPool } from "yada-off-chain";

import { ask, chatAvailable } from "./agent";
import { balance, CREDITS_HEADER, CREDITS_LEFT_HEADER, issue, packSize, refund, spend } from "./credits";
import { getChain } from "./chain";
import { publicError } from "./errors";
import { bestStakingPools, KOIOS, koiosToken } from "./data";
import { swapQuote } from "./quote";

// The agent door: other AI agents buy Yada's data per request with x402.
// Each paid route answers 402 with the price; the agent signs a small Cardano
// payment to Yada's treasury, retries, and gets the data once it settles.
// Yada runs its own facilitator (verify + broadcast) over Koios.
//
// Every Cardano payment must move ~1 ADA (the minimum an output holds), so a
// single data request costs 1 ADA and a question to the AI 3 ADA. To make
// requests cheap, an agent can instead buy a pack of credits once
// (GET /api/agent/credits, 10 ADA for 100 credits) and send the token it gets in
// the x-yada-credits header: each request then takes its credits (1 for data,
// 30 for the AI) and needs no payment of its own. See credits.ts.

const NETWORK = "cardano:preprod";
const KOIOS_URL = KOIOS.preprod;

/** A data request paid on its own: 1 cent in tUSDM, or 1 ADA (a Cardano output needs ~1 ADA minimum). */
const PRICE_USDM = "$0.01";
const PRICE_ADA = 1;
const lovelace = (ada: number) => ({ amount: String(Math.round(ada * 1_000_000)), asset: "lovelace" });

/** A pack of credits costs 10 ADA and holds packSize() credits (100 by default): 0.1 ADA a credit. */
const PACK_ADA = 10;

/** Buys a pack of credits; priced in ADA only. */
const CREDITS_PATH = "/api/agent/credits";
const CREDITS_BALANCE_PATH = "/api/agent/credits/balance";
const creditsDescription = () =>
  `Buy ${packSize()} prepaid credits for ${PACK_ADA} ADA (about ${(PACK_ADA / packSize()).toFixed(3)} ADA each; ` +
  `a data request takes 1, a question to Yada's AI ${ASK_CREDITS}). ` +
  `Answers { token, credits }; send the token in the ${CREDITS_HEADER} header with any paid route instead of paying again.`;

type PaidRoute = {
  description: string;
  /**
   * Settle the payment before running the handler: for routes whose answer
   * costs Yada money (the AI), so a payment that fails at the last moment
   * never gets a free answer.
   */
  settleFirst?: boolean;
  /** Credits one request takes (default 1). */
  credits?: number;
  /** Price paid on its own, without credits (default PRICE_USDM in tUSDM, or PRICE_ADA). */
  usdm?: string;
  ada?: number;
  /** Checked before asking for payment, so a bad request or a missing service never costs the agent. */
  precheck?: (url: URL) => string | null;
  handler: (url: URL) => Promise<unknown>;
};

const MAX_QUESTION = 1000;
/** The AI costs Yada the most, so a question costs about $0.50: 30 credits, or 3 ADA on its own. */
const ASK_CREDITS = 30;
const costOf = (r: PaidRoute) => r.credits ?? 1;

const PAID: Record<string, PaidRoute> = {
  "/api/agent/staking": {
    description: "Cardano staking pools ranked by recent return on stake (Koios data). ?count=1..10",
    handler: async (url) => {
      const count = Math.min(10, Math.max(1, Number(url.searchParams.get("count") ?? 5)));
      return { network: "preprod", source: "koios", pools: await bestStakingPools("preprod", count) };
    },
  },
  "/api/agent/quote": {
    description: "Live Minswap V2 quote for swapping ADA to tUSDM or MIN on preprod. ?ada=amount&token=tUSDM|MIN (default tUSDM)",
    precheck: (url) => {
      const ada = Number(url.searchParams.get("ada") ?? 10);
      if (!(ada > 0 && ada <= 1_000_000)) return "ada must be a positive number up to 1000000";
      const token = url.searchParams.get("token");
      return token && !swapPool(token) ? `token must be one of ${SWAP_SYMBOLS.join(", ")}` : null;
    },
    handler: (url) => swapQuote(Number(url.searchParams.get("ada") ?? 10), url.searchParams.get("token")),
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
    settleFirst: true,
    credits: ASK_CREDITS,
    usdm: "$0.50",
    ada: 3,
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

  const provider = { koios: { baseUrl: KOIOS_URL, token: koiosToken() }, requestTimeoutMs: 120_000 };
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
        { scheme: "exact", network: NETWORK, payTo, price: r.usdm ?? PRICE_USDM, maxTimeoutSeconds: 600, extra },
        { scheme: "exact", network: NETWORK, payTo, price: lovelace(r.ada ?? PRICE_ADA), maxTimeoutSeconds: 600, extra },
      ],
    };
  }
  routes[`GET ${CREDITS_PATH}`] = {
    description: creditsDescription(),
    mimeType: "application/json",
    serviceName: "Yada",
    accepts: [{ scheme: "exact", network: NETWORK, payTo, price: lovelace(PACK_ADA), maxTimeoutSeconds: 600, extra }],
  };
  const s = new x402HTTPResourceServer(server, routes);
  await s.initialize();
  return s;
}

function adapter(req: Request, url: URL): HTTPAdapter {
  const header = (name: string) => req.headers.get(name) ?? undefined;
  return {
    getHeader: header,
    getMethod: () => req.method,
    getPath: () => url.pathname,
    getUrl: () => url.toString(),
    getAcceptHeader: () => header("accept") ?? "",
    getUserAgent: () => header("user-agent") ?? "",
    getQueryParams: () => Object.fromEntries(url.searchParams),
    getQueryParam: (n) => url.searchParams.get(n) ?? undefined,
  };
}

const JSON_TYPE = { "content-type": "application/json; charset=utf-8" };

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  const headers = new Headers(JSON_TYPE);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(JSON.stringify(body), { status, headers });
}

function write(r: HTTPResponseInstructions, extraHeaders: Record<string, string> = {}): Response {
  const isJson = !r.isHtml && typeof r.body !== "string";
  const headers = new Headers({ "content-type": r.isHtml ? "text/html; charset=utf-8" : "application/json; charset=utf-8" });
  for (const [k, v] of Object.entries({ ...r.headers, ...extraHeaders })) headers.set(k, v);
  return new Response(r.body === undefined ? "" : isJson ? JSON.stringify(r.body) : String(r.body), {
    status: r.status,
    headers,
  });
}

/** GET /api/agent (free index) and the paid /api/agent/* routes. */
export async function agentApi(req: Request, url: URL = new URL(req.url)): Promise<Response> {
  if (url.pathname === "/api/agent/" || url.pathname === "/api/agent") {
    return json(200, {
      service: "Yada agent API",
      payment: {
        protocol: "x402",
        network: NETWORK,
        price: [PRICE_USDM + " (tUSDM)", `${PRICE_ADA} ADA`],
        perRequest: Object.fromEntries(
          Object.entries(PAID).map(([p, r]) => [`GET ${p}`, [`${r.usdm ?? PRICE_USDM} (tUSDM)`, `${r.ada ?? PRICE_ADA} ADA`]]),
        ),
      },
      credits: {
        buy: `GET ${CREDITS_PATH}`,
        price: `${PACK_ADA} ADA`,
        requests: packSize(),
        header: CREDITS_HEADER,
        balance: `GET ${CREDITS_BALANCE_PATH}`,
        perRequest: Object.fromEntries(Object.entries(PAID).map(([p, r]) => [`GET ${p}`, costOf(r)])),
      },
      routes: Object.fromEntries([
        ...Object.entries(PAID).map(([p, r]) => [`GET ${p}`, r.description]),
        [`GET ${CREDITS_PATH}`, creditsDescription()],
      ]),
    });
  }
  const token = req.headers.get(CREDITS_HEADER)?.trim() || undefined;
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

  // Prepaid: a token with enough credits left pays for this request, with no new payment.
  if (route && token) {
    const left = spend(token, costOf(route));
    if (left !== null) {
      let body: unknown;
      try {
        body = await route.handler(url);
      } catch (e) {
        const back = refund(token, costOf(route));
        const { status, message } = publicError(e, "agent");
        return json(status, { error: message }, { [CREDITS_LEFT_HEADER]: String(back ?? 0) });
      }
      return json(200, body, { [CREDITS_LEFT_HEADER]: String(left) });
    }
    // Unknown, used up or too few left for this route: fall through to the normal 402, which says so.
  }
  const tokenHeaders: Record<string, string> =
    route && token ? { [CREDITS_LEFT_HEADER]: String(balance(token) ?? 0) } : {};

  http ??= httpServer();
  let s: x402HTTPResourceServer;
  try {
    s = await http;
  } catch (e) {
    http = null;
    console.error("[agent] payments unavailable:", e);
    return json(503, { error: "Payments are unavailable on this server right now." });
  }

  const context = {
    adapter: adapter(req, url),
    path: url.pathname,
    method: req.method,
    paymentHeader: req.headers.get("payment-signature") ?? req.headers.get("x-payment") ?? undefined,
  };
  const result = await s.processHTTPRequest(context);
  if (result.type === "payment-error") return write(result.response, tokenHeaders);
  if (result.type === "no-payment-required") return json(200, route ? await route.handler(url) : {});

  const settle = () =>
    s.processSettlement(
      result.paymentPayload,
      result.paymentRequirements,
      result.declaredExtensions,
      { request: context },
      undefined,
      result.beforeHandlerSettlement,
    );

  // Costly routes (the AI): settle first, then answer. If the answer then
  // fails, the agent gets a one-request token to retry without paying again.
  if (route?.settleFirst) {
    const settled = await settle();
    if (!settled.success) return write(settled.response);
    try {
      return json(200, await route.handler(url), settled.headers);
    } catch (e) {
      const { status, message } = publicError(e, "agent");
      const retry = issue({ payer: settled.payer, transaction: settled.transaction }, costOf(route));
      return json(status, { error: message, retry: { ...retry, header: CREDITS_HEADER } }, settled.headers);
    }
  }

  // Others: compute the answer, then settle (broadcast the payment) before replying.
  // A credits pack has nothing to compute first: the token is made once the payment settled.
  let body: unknown;
  try {
    body = route ? await route.handler(url) : null;
  } catch (e) {
    await result.cancellationDispatcher.cancel({ reason: "handler_threw", error: e }).catch(() => {});
    const { status, message } = publicError(e, "agent");
    return json(status, { error: message });
  }
  const settled = await settle();
  if (!settled.success) return write(settled.response);
  if (buying) body = { ...issue({ payer: settled.payer, transaction: settled.transaction }), header: CREDITS_HEADER };
  return json(200, body, settled.headers);
}
