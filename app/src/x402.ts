import { randomBytes } from "node:crypto";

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
import { CHANNEL_HEADER, channelBackend, channelStatus, charge, MIN_LOCK_LOVELACE, timings, VOUCHER_HEADER } from "./channel";
import { getChain } from "./chain";
import { publicError } from "./errors";
import { adaUsd, toLovelace } from "./price";
import { bestStakingPools, KOIOS, koiosToken } from "./data";
import { swapQuote } from "./quote";

// The agent door: other AI agents buy Yada's data per request with x402.
// Each paid route answers 402 with the price; the agent signs a small Cardano
// payment to Yada's treasury, retries, and gets the data once it settles.
// Yada runs its own facilitator (verify + broadcast) over Koios.
//
// Every Cardano payment must move ~1 ADA (the minimum an output holds), so a
// single data request costs 1 ADA and a question to the AI 5 ADA. To make
// requests cheap, an agent can instead open a Yada channel once (lock ADA in
// the yada_channel script) and send a signed voucher with each request in the
// x-yada-channel / x-yada-voucher headers, with no payment of its own.
// Channel prices are in dollars ($0.016 a data request, $0.80 an AI answer),
// paid in ADA at the live ADA/USD rate (price.ts). See channel.ts.

const NETWORK = "cardano:preprod";
const KOIOS_URL = KOIOS.preprod;

/** A data request paid on its own: 1 cent in tUSDM, or 1 ADA (a Cardano output needs ~1 ADA minimum). */
const PRICE_USDM = "$0.01";
const PRICE_ADA = 1;
const lovelace = (ada: number) => ({ amount: String(Math.round(ada * 1_000_000)), asset: "lovelace" });

/** Free: what Yada holds for the channel named in x-yada-channel. */
const CHANNEL_STATUS_PATH = "/api/agent/channel";

/** A one-time retry after a paid question failed on Yada's side (kept in memory for an hour). */
const RETRY_HEADER = "x-yada-retry";
const retries = new Map<string, { path: string; created: number }>();
function retryTicket(path: string): string {
  const now = Date.now();
  for (const [t, r] of retries) if (now - r.created > 3600_000) retries.delete(t);
  const ticket = randomBytes(18).toString("base64url");
  retries.set(ticket, { path, created: now });
  return ticket;
}

type PaidRoute = {
  description: string;
  /**
   * Settle the payment before running the handler: for routes whose answer
   * costs Yada money (the AI), so a payment that fails at the last moment
   * never gets a free answer.
   */
  settleFirst?: boolean;
  /** Price through a channel, in dollars (default CHANNEL_USD), paid in ADA at the live rate. */
  channelUsd?: number;
  /** Price paid on its own with x402 (default PRICE_USDM in tUSDM, or PRICE_ADA). */
  usdm?: string;
  ada?: number;
  /** Checked before asking for payment, so a bad request or a missing service never costs the agent. */
  precheck?: (url: URL) => string | null;
  handler: (url: URL) => Promise<unknown>;
};

const MAX_QUESTION = 1000;
/** A data request through a channel: 1.6 cents (0.1 ADA at $0.16), paid in ADA at the live rate. */
const CHANNEL_USD = 0.016;
const usdOf = (r: PaidRoute) => r.channelUsd ?? CHANNEL_USD;
/**
 * What a request costs through a channel, in lovelace: `price` at today's
 * rate (what Yada asks for), `least` the lowest it asked for in the last day
 * (what it accepts, for an agent that read the price earlier).
 */
async function priceOf(r: PaidRoute): Promise<{ price: bigint; least: bigint }> {
  const { rate, highest } = await adaUsd();
  return { price: toLovelace(usdOf(r), rate), least: toLovelace(usdOf(r), highest) };
}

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
    // The AI costs Yada the most: $0.80 either way (in ADA at the live rate through a channel).
    channelUsd: 0.8,
    usdm: "$0.80",
    ada: 5,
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

function write(r: HTTPResponseInstructions): Response {
  const isJson = !r.isHtml && typeof r.body !== "string";
  const headers = new Headers({ "content-type": r.isHtml ? "text/html; charset=utf-8" : "application/json; charset=utf-8" });
  for (const [k, v] of Object.entries(r.headers ?? {})) headers.set(k, v);
  return new Response(r.body === undefined ? "" : isJson ? JSON.stringify(r.body) : String(r.body), {
    status: r.status,
    headers,
  });
}

/** The channel block of the free index, or null when this Yada takes no channels. */
async function channelInfo(): Promise<Record<string, unknown> | null> {
  const b = await channelBackend();
  if (!b) return null;
  return {
    spec: "https://github.com/web3xDev/yada/blob/master/spec/yada-channel.md",
    script: "yada_channel",
    yadaKeyHash: b.keyHash,
    scriptHash: b.scriptHash,
    address: b.address,
    minLockLovelace: MIN_LOCK_LOVELACE.toString(),
    minHoursAtOpen: timings().minHoursAtOpen,
    stopServingMinutes: timings().stopServingMinutes,
    headers: { channel: CHANNEL_HEADER, voucher: VOUCHER_HEADER },
    status: `GET ${CHANNEL_STATUS_PATH}`,
    perRequestUsd: Object.fromEntries(Object.entries(PAID).map(([p, r]) => [`GET ${p}`, usdOf(r)])),
    perRequestLovelace: Object.fromEntries(
      await Promise.all(Object.entries(PAID).map(async ([p, r]) => [`GET ${p}`, (await priceOf(r)).price.toString()])),
    ),
  };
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
      channel: await channelInfo(),
      routes: Object.fromEntries([
        ...Object.entries(PAID).map(([p, r]) => [`GET ${p}`, r.description]),
        [`GET ${CHANNEL_STATUS_PATH}`, `Free: what Yada holds for the channel in the ${CHANNEL_HEADER} header`],
      ]),
    });
  }
  if (url.pathname === CHANNEL_STATUS_PATH && req.method === "GET") {
    const st = channelStatus(req.headers.get(CHANNEL_HEADER));
    return st.ok ? json(200, st.body) : json(st.status, { error: st.error });
  }
  const route = PAID[url.pathname];
  if (!route || req.method !== "GET") return json(404, { error: "Not found" });
  const problem = route.precheck?.(url);
  if (problem) return json(problem.includes("not configured") ? 503 : 400, { error: problem });

  // Paid through a channel: a voucher for the new total pays this request, with no payment of its own.
  if (req.headers.has(CHANNEL_HEADER) || req.headers.has(VOUCHER_HEADER)) {
    const c = await charge(req.headers.get(CHANNEL_HEADER), req.headers.get(VOUCHER_HEADER), (await priceOf(route)).least);
    if (!c.ok) return json(c.status, { error: c.error }, c.headers);
    try {
      return json(200, await route.handler(url), c.headers);
    } catch (e) {
      c.undo();
      const { status, message } = publicError(e, "agent");
      return json(status, { error: message });
    }
  }

  // A one-time retry, given when a paid question failed on Yada's side.
  const ticket = req.headers.get(RETRY_HEADER)?.trim();
  if (ticket) {
    const r = retries.get(ticket);
    if (!r || r.path !== url.pathname) return json(403, { error: "Unknown or used retry ticket" });
    retries.delete(ticket);
    try {
      return json(200, await route.handler(url));
    } catch (e) {
      const { status, message } = publicError(e, "agent");
      return json(status, { error: message, retry: { header: RETRY_HEADER, ticket: retryTicket(url.pathname) } });
    }
  }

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
  if (result.type === "payment-error") return write(result.response);
  if (result.type === "no-payment-required") return json(200, await route.handler(url));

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
  // fails, the agent gets a one-time ticket to retry without paying again.
  if (route.settleFirst) {
    const settled = await settle();
    if (!settled.success) return write(settled.response);
    try {
      return json(200, await route.handler(url), settled.headers);
    } catch (e) {
      const { status, message } = publicError(e, "agent");
      return json(status, { error: message, retry: { header: RETRY_HEADER, ticket: retryTicket(url.pathname) } }, settled.headers);
    }
  }

  // Others: compute the answer, then settle (broadcast the payment) before replying.
  let body: unknown;
  try {
    body = await route.handler(url);
  } catch (e) {
    await result.cancellationDispatcher.cancel({ reason: "handler_threw", error: e }).catch(() => {});
    const { status, message } = publicError(e, "agent");
    return json(status, { error: message });
  }
  const settled = await settle();
  if (!settled.success) return write(settled.response);
  return json(200, body, settled.headers);
}
