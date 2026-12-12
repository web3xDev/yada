// yada-agent: the one core that the SDK, the CLI (yada) and the MCP server
// (yada-mcp) share. Another AI agent calls one method; if Yada answers
// "402 Payment Required", this signs a small Cardano payment with x402,
// retries, and returns the data together with the payment's transaction id.
//
// Prepaid credits (on by default): a single Cardano payment must move ~1 ADA,
// so instead of paying per request the client buys a pack once (10 ADA for 100
// credits; ask takes 30, other routes 1), keeps the token it gets, and sends it
// with each later request.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { toClientCardanoSigner } from "@x402/cardano";
import { ExactCardanoScheme } from "@x402/cardano/exact/client";
import type { SchemeNetworkClient } from "@x402/core/types";
import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";

export const DEFAULT_URL = "http://localhost:5173";
export const NETWORK = "cardano:preprod";
const KOIOS_PREPROD = "https://preprod.koios.rest/api/v1";
export const CREDITS_HEADER = "x-yada-credits";
const CREDITS_LEFT_HEADER = "x-yada-credits-left";

export type YadaOptions = {
  /** Where Yada runs. Default: YADA_URL, else http://localhost:5173. */
  baseUrl?: string;
  /** 24-word preprod wallet that pays. Default: AGENT_MNEMONIC, else MNEMONIC. Without it only free calls work. */
  mnemonic?: string;
  /** Account inside that wallet. Default: AGENT_ACCOUNT, else 0. */
  accountIndex?: number;
  /** Most this client will ever pay for one request, in ADA. Default: YADA_MAX_ADA, else 10 (a pack). */
  maxAdaPerRequest?: number;
  /** Chain data source for building the payment. Default: Koios preprod. */
  koiosUrl?: string;
  /** Wait before signing again when Yada refused a payment at its check. Default 15 s. */
  retryDelayMs?: number;
  /**
   * Prepaid credits: buy a pack once (10 ADA for 100 credits) and spend from it per call (1, or 30 for ask).
   * Default: on, unless YADA_CREDITS=off. Off pays every request separately (1 ADA, or 3 for ask).
   */
  credits?: boolean;
  /** Where the credits token is kept between runs. Default: YADA_CREDITS_FILE, else ~/.yada/credits.json. */
  creditsFile?: string;
  /** For tests or custom transports. */
  fetch?: typeof fetch;
  /** Replaces the Cardano signer (tests). */
  scheme?: SchemeNetworkClient;
};

export type Payment = { transaction: string; network: string; payer?: string; explorer?: string };

/**
 * A paid answer: the data plus how it was paid. `payment` is the Cardano payment made
 * during this call (a credits pack, or this one request), null when a prepaid credit paid.
 * `credits` is how many prepaid credits are left, null when credits were not used.
 */
export type Paid<T> = {
  data: T;
  payment: Payment | null;
  credits: { left: number; bought?: number } | null;
};

export type RouteIndex = {
  service: string;
  payment: { protocol: string; network: string; price: string[] };
  credits?: { buy: string; price: string; requests: number; header: string; balance: string };
  routes: Record<string, string>;
};

export type StakingPool = Record<string, unknown> & { pool_id_bech32?: string };
export type Staking = { network: string; source: string; pools: StakingPool[] };
export type Quote = {
  network: string;
  pool: string;
  adaIn: number;
  expectedOut: number;
  minimumOutAt1PctSlippage: number;
  symbol: string;
};

export type Answer = { network: string; answer: string; model: string };

export class YadaError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "YadaError";
  }
}

const num = (v: string | undefined) => (v === undefined || v === "" ? undefined : Number(v));

export class Yada {
  readonly baseUrl: string;
  private readonly opts: YadaOptions;
  private readonly plainFetch: typeof fetch;
  private paying: typeof fetch | null = null;
  /** The last token bought, in case it could not be written to disk. */
  private held: string | undefined;

  constructor(opts: YadaOptions = {}) {
    this.opts = opts;
    this.baseUrl = (opts.baseUrl ?? process.env.YADA_URL ?? DEFAULT_URL).replace(/\/+$/, "");
    this.plainFetch = opts.fetch ?? globalThis.fetch;
  }

  /** True when this client has a wallet (or test signer) to pay with. */
  get canPay(): boolean {
    return Boolean(this.opts.scheme ?? this.mnemonic());
  }

  /** Free: what Yada sells and at what price. */
  async routes(): Promise<RouteIndex> {
    const res = await this.plainFetch(`${this.baseUrl}/api/agent`);
    return (await this.read(res)) as RouteIndex;
  }

  /** Paid: staking pools ranked by recent return (count 1..10). */
  staking(count = 5): Promise<Paid<Staking>> {
    return this.call<Staking>("/api/agent/staking", { count });
  }

  /** Paid: live Minswap quote for swapping `ada` ADA to `token` ("tUSDM", the default, or "MIN"). */
  quote(ada = 10, token?: string): Promise<Paid<Quote>> {
    return this.call<Quote>("/api/agent/quote", { ada, token });
  }

  /** Paid: ask Yada's AI a Cardano question (read-only, uses live data). */
  ask(question: string): Promise<Paid<Answer>> {
    return this.call<Answer>("/api/agent/ask", { q: question });
  }

  /** Paid: any GET route Yada lists, e.g. call("/api/agent/staking", { count: 3 }). */
  async call<T = unknown>(path: string, params: Record<string, string | number | undefined> = {}): Promise<Paid<T>> {
    const url = new URL(path.startsWith("/") ? path : `/${path}`, `${this.baseUrl}/`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    if (!this.creditsOn()) return this.payOnce<T>(url.toString());

    // Try with the token we hold (or none): a bad request fails here for free.
    const token = this.token();
    const first = await this.plainFetch(url.toString(), token ? { headers: { [CREDITS_HEADER]: token } } : undefined);
    if (first.status !== 402) {
      const data = (await this.read(first)) as T;
      return { data, payment: null, credits: leftOf(first) };
    }
    // No token, or its credits are used up: buy a pack, then use it.
    const pack = await this.buyCredits();
    if (!pack) return this.payOnce<T>(url.toString()); // this Yada sells no credits
    const res = await this.plainFetch(url.toString(), { headers: { [CREDITS_HEADER]: pack.token } });
    const data = (await this.read(res)) as T;
    const left = leftOf(res);
    return { data, payment: pack.payment, credits: left && { ...left, bought: pack.credits } };
  }

  /**
   * Buys a pack of prepaid credits (10 ADA, x402) and keeps its token for later calls.
   * Returns null when this Yada does not sell credits.
   */
  async buyCredits(): Promise<{ token: string; credits: number; payment: Payment | null } | null> {
    const res = await this.payingFetch()(`${this.baseUrl}/api/agent/credits`);
    if (res.status === 404) return null;
    const body = (await this.read(res)) as { token: string; credits: number };
    this.saveToken(body.token);
    return { token: body.token, credits: body.credits, payment: paymentOf(res) };
  }

  /** Free: prepaid credits left on the token this client holds (0 when it holds none). */
  async creditsLeft(): Promise<number> {
    const token = this.token();
    if (!token) return 0;
    const res = await this.plainFetch(`${this.baseUrl}/api/agent/credits/balance`, { headers: { [CREDITS_HEADER]: token } });
    if (res.status === 404) return 0;
    return ((await this.read(res)) as { credits: number }).credits;
  }

  /** Pays this one request on its own (1 ADA, or 3 for ask). */
  private async payOnce<T>(url: string): Promise<Paid<T>> {
    const res = await this.payingFetch()(url);
    const data = (await this.read(res)) as T;
    return { data, payment: paymentOf(res), credits: null };
  }

  private creditsOn(): boolean {
    return this.opts.credits ?? process.env.YADA_CREDITS?.toLowerCase() !== "off";
  }

  private creditsPath(): string {
    return this.opts.creditsFile ?? process.env.YADA_CREDITS_FILE ?? join(homedir(), ".yada", "credits.json");
  }

  /** Tokens are kept per Yada address, in a file only this user can read. */
  private tokens(): Record<string, string> {
    try {
      const path = this.creditsPath();
      return existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  private token(): string | undefined {
    return this.held ?? this.tokens()[this.baseUrl];
  }

  private saveToken(token: string): void {
    this.held = token;
    const path = this.creditsPath();
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ ...this.tokens(), [this.baseUrl]: token }, null, 2) + "\n", { mode: 0o600 });
      chmodSync(path, 0o600);
    } catch {
      // Not fatal: the token still works for this call; later calls may buy again.
    }
  }

  private mnemonic(): string | undefined {
    return this.opts.mnemonic ?? process.env.AGENT_MNEMONIC ?? process.env.MNEMONIC ?? undefined;
  }

  private payingFetch(): typeof fetch {
    if (this.paying) return this.paying;
    const scheme = this.opts.scheme ?? this.cardanoScheme();
    const maxAda = this.opts.maxAdaPerRequest ?? num(process.env.YADA_MAX_ADA) ?? 10;
    const maxLovelace = String(Math.round(maxAda * 1_000_000));
    const client = x402Client.fromConfig({
      schemes: [{ network: NETWORK, client: scheme }],
      // Pay in ADA only, and never more than maxAda for one request.
      spendControls: { allowedAssets: [{ network: NETWORK, asset: "lovelace", maxAmountPerPayment: maxLovelace }] },
      policies: [(_v, reqs) => reqs.filter((r) => r.asset === "lovelace" && BigInt(r.amount) <= BigInt(maxLovelace))],
    });
    // Koios can lag a few seconds behind the chain, so right after an earlier
    // payment the wallet may still see a coin that is already spent and Yada
    // refuses the payment at its check (nothing is broadcast, nothing is paid).
    // Then wait a little and sign once more; x402 retries at most once.
    const retryDelay = this.opts.retryDelayMs ?? 15_000;
    client.onPaymentResponse(async (ctx) => {
      if (ctx.paymentRequired && !ctx.settleResponse && !ctx.error) {
        await new Promise((r) => setTimeout(r, retryDelay));
        return { recovered: true };
      }
    });
    this.paying = wrapFetchWithPayment(this.plainFetch, client);
    return this.paying;
  }

  private cardanoScheme(): SchemeNetworkClient {
    const mnemonic = this.mnemonic();
    if (!mnemonic) {
      throw new YadaError("No wallet to pay with: set AGENT_MNEMONIC (or MNEMONIC) to a funded preprod wallet.");
    }
    const signer = toClientCardanoSigner({
      mnemonic,
      network: NETWORK,
      accountIndex: this.opts.accountIndex ?? num(process.env.AGENT_ACCOUNT) ?? 0,
      provider: { koios: { baseUrl: this.opts.koiosUrl ?? KOIOS_PREPROD }, requestTimeoutMs: 60_000 },
    });
    return new ExactCardanoScheme(signer);
  }

  private async read(res: Response): Promise<unknown> {
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const msg =
        (body && typeof body === "object" && "error" in body && String((body as { error: unknown }).error)) ||
        (res.status === 402 ? `Payment was not accepted${reasonOf(res)}` : `HTTP ${res.status}`);
      throw new YadaError(`Yada answered ${res.status}: ${msg}`, res.status, body);
    }
    return body;
  }
}

/** Why a payment was refused, from the 402's PAYMENT-REQUIRED header. */
function reasonOf(res: Response): string {
  const header = res.headers.get("payment-required");
  if (!header) return "";
  try {
    const r = JSON.parse(Buffer.from(header, "base64").toString("utf-8")) as { error?: string };
    return r.error ? ` (${r.error})` : "";
  } catch {
    return "";
  }
}

function leftOf(res: Response): { left: number } | null {
  const v = res.headers.get(CREDITS_LEFT_HEADER);
  return v === null || v === "" || Number.isNaN(Number(v)) ? null : { left: Number(v) };
}

function paymentOf(res: Response): Payment | null {
  const header = res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
  if (!header) return null;
  try {
    const s = decodePaymentResponseHeader(header);
    return {
      transaction: s.transaction,
      network: s.network,
      payer: s.payer,
      explorer: s.network === NETWORK ? `https://preprod.cardanoscan.io/transaction/${s.transaction}` : undefined,
    };
  } catch {
    return null;
  }
}
