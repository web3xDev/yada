// yada-agent: the one core that the SDK, the CLI (yada) and the MCP server
// (yada-mcp) share. Another AI agent calls one method and gets Yada's data.
//
// How it pays (on by default): a Yada channel. Like a tab at a café, the agent
// leaves a deposit once (locks 10 ADA in Yada's channel script on Cardano) and
// then signs a slip with each request: "my total so far is X". Requests then
// cost $0.016 ($0.80 for ask), paid in ADA at Yada's live rate, with no
// transaction of their own. Yada cashes the
// last slip before the deadline and the rest comes back to the agent; if Yada
// never does, the agent takes everything back after the deadline (refund()).
//
// Fallback: if this Yada takes no channels (or channels are off), each
// request is paid on its own with x402 (1 ADA, or 5 for ask).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { toClientCardanoSigner } from "@x402/cardano";
import { ExactCardanoScheme } from "@x402/cardano/exact/client";
import type { SchemeNetworkClient } from "@x402/core/types";
import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from "@x402/fetch";

import {
  type AgentToken,
  type ChannelRef,
  type ChannelWallet,
  channelDatumHex,
  channelScriptFor,
  parseAgentToken,
  refString,
  scriptAddress,
  seedChannelWallet,
  tokenChannelWallet,
} from "./channel.js";

export {
  type AgentToken,
  agentTokenString,
  type ChannelRef,
  type ChannelWallet,
  parseAgentToken,
  seedChannelWallet,
  voucherMessage,
} from "./channel.js";

export const DEFAULT_URL = "https://yada-production-84acdd8a.up.railway.app";
export const NETWORK = "cardano:preprod";
const KOIOS_PREPROD = "https://preprod.koios.rest/api/v1";
export const CHANNEL_HEADER = "x-yada-channel";
export const VOUCHER_HEADER = "x-yada-voucher";
const PAID_HEADER = "x-yada-channel-paid";
const LEFT_HEADER = "x-yada-channel-left";

export type YadaOptions = {
  /** Where Yada runs. Default: YADA_URL, else the Yada that made the agent token, else the live Yada (https://yada-production-84acdd8a.up.railway.app). */
  baseUrl?: string;
  /**
   * An agent token from the Yada site ("Connect an agent"): pays from the
   * budget its owner set there, with no mnemonic. Default: YADA_AGENT_TOKEN.
   * Takes precedence over the mnemonic for channel payments.
   */
  token?: string;
  /** 24-word preprod wallet that pays. Default: AGENT_MNEMONIC, else MNEMONIC. Without it only free calls work. */
  mnemonic?: string;
  /** Account inside that wallet. Default: AGENT_ACCOUNT, else 0. */
  accountIndex?: number;
  /** Most this client will ever pay for one request paid on its own (x402), in ADA. Default: YADA_MAX_ADA, else 5. */
  maxAdaPerRequest?: number;
  /** Chain data source for building transactions. Default: Koios preprod. */
  koiosUrl?: string;
  /** Wait before signing again when Yada refused a payment at its check. Default 15 s. */
  retryDelayMs?: number;
  /** Pay through a Yada channel. Default: on, unless YADA_CHANNEL=off. Off pays every request with x402. */
  channel?: boolean;
  /** ADA to lock when opening a channel. Default: YADA_CHANNEL_ADA, else 10. */
  channelAda?: number;
  /** How long a new channel runs, in hours (at least Yada's minimum, 24). Default: YADA_CHANNEL_HOURS, else 72. */
  channelHours?: number;
  /** Where channels are remembered between runs. Default: YADA_CHANNEL_FILE, else ~/.yada/channels.json. */
  channelFile?: string;
  /** Replaces the wallet that opens channels and signs vouchers (tests, devnets). */
  channelWallet?: ChannelWallet;
  /** For tests or custom transports. */
  fetch?: typeof fetch;
  /** Replaces the x402 Cardano signer (tests). */
  scheme?: SchemeNetworkClient;
};

export type Payment = { transaction: string; network: string; payer?: string; explorer?: string };

/** The channel a request was paid through: lovelace paid so far in total, and left of the deposit. */
export type ChannelUse = { channel: string; paid: string; left: string; expires: number };

/**
 * A paid answer: the data plus how it was paid. `payment` is the Cardano
 * transaction made during this call (opening a channel, or paying this one
 * request with x402), null when a voucher on an open channel paid.
 * `channel` is set when the request was paid through a channel.
 */
export type Paid<T> = {
  data: T;
  payment: Payment | null;
  channel: ChannelUse | null;
};

/** The channel terms in Yada's free index. */
export type ChannelTerms = {
  yadaKeyHash: string;
  scriptHash: string;
  address: string;
  minLockLovelace: string;
  minHoursAtOpen: number;
  /** Yada stops serving a channel this long before its deadline. */
  stopServingMinutes?: number;
  /** Channel prices in dollars, paid in ADA at Yada's live rate (perRequestLovelace). */
  perRequestUsd?: Record<string, number>;
  perRequestLovelace: Record<string, string>;
};

export type RouteIndex = {
  service: string;
  payment: { protocol: string; network: string; price: string[] };
  channel?: ChannelTerms | null;
  routes: Record<string, string>;
};

/** A channel this client opened, as remembered on disk. Amounts are lovelace strings. */
export type StoredChannel = {
  ref: string;
  yadaKeyHash: string;
  locked: string;
  /** The highest total this client signed a voucher for and Yada accepted. */
  paid: string;
  expires: number;
  /** Set when this client stops using it: why. */
  retired?: string;
  /** Set once refunded: the transaction id. */
  refundTx?: string;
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const parseRef = (s: string): ChannelRef => {
  const [txHash, i] = s.split("#");
  return { txHash, outputIndex: Number(i) };
};

export class Yada {
  readonly baseUrl: string;
  private readonly opts: YadaOptions;
  private readonly plainFetch: typeof fetch;
  private paying: typeof fetch | null = null;
  private wallet: ChannelWallet | null = null;
  private terms: Promise<ChannelTerms | null> | null = null;
  private termsAt = 0;
  /** The agent token from the Yada site, if one was given. */
  readonly token: AgentToken | null;
  /** How long to wait for Yada to see a channel just opened (tests shorten it). */
  seeDelayMs = 5_000;
  seeTries = 60;

  constructor(opts: YadaOptions = {}) {
    this.opts = opts;
    const token = opts.token ?? (process.env.YADA_AGENT_TOKEN || undefined);
    try {
      this.token = token ? parseAgentToken(token) : null;
    } catch (e) {
      throw new YadaError(e instanceof Error ? e.message : String(e));
    }
    this.baseUrl = (opts.baseUrl ?? process.env.YADA_URL ?? this.token?.url ?? DEFAULT_URL).replace(/\/+$/, "");
    this.plainFetch = opts.fetch ?? globalThis.fetch;
  }

  /** True when this client has a wallet (or test signer) to pay with. */
  get canPay(): boolean {
    return Boolean(this.opts.scheme ?? this.opts.channelWallet ?? this.token ?? this.mnemonic());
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
    const terms = this.channelOn() ? await this.channelTerms() : null;
    const price = terms?.perRequestLovelace[`GET ${url.pathname}`];
    if (!terms || !price) return this.payOnce<T>(url.toString());
    return this.payThroughChannel<T>(url.toString(), terms, BigInt(price));
  }

  /** Free: what Yada holds for this client's current channel, or null when there is none. */
  async channelStatus(): Promise<{ channel: string; locked: string; paid: string; left: string; expires: number; closedTx: string | null } | null> {
    this.rememberTokenChannel();
    const current = this.channels().find((c) => !c.retired);
    if (!current) return null;
    const res = await this.plainFetch(`${this.baseUrl}/api/agent/channel`, { headers: { [CHANNEL_HEADER]: current.ref } });
    if (res.status === 404) return null;
    return (await this.read(res)) as never;
  }

  /**
   * Takes back every channel of this client whose deadline has passed and that
   * Yada did not close (Yada closes the ones it was paid through before their
   * deadline). Returns the refund transactions, and what was skipped and why.
   */
  async refund(): Promise<{ refunded: { channel: string; transaction: string }[]; skipped: { channel: string; reason: string }[] }> {
    const out = { refunded: [] as { channel: string; transaction: string }[], skipped: [] as { channel: string; reason: string }[] };
    if (this.token) {
      out.skipped.push({
        channel: this.token.channel,
        reason: "An agent from the Yada site never refunds itself: stop it on the site, or after its end date what is left goes back to the owner's wallet.",
      });
      return out;
    }
    const all = this.channels();
    for (const c of all) {
      if (c.refundTx) continue;
      if (Date.now() <= c.expires + 60_000) {
        if (c.retired) out.skipped.push({ channel: c.ref, reason: `deadline not passed yet (${new Date(c.expires).toISOString()})` });
        continue;
      }
      const script = channelScriptFor(c.yadaKeyHash);
      if (!script) {
        out.skipped.push({ channel: c.ref, reason: "this build has no channel validator" });
        continue;
      }
      try {
        c.refundTx = await this.channelWallet().refund(parseRef(c.ref), script.script, BigInt(c.expires), BigInt(c.locked));
        c.retired ??= "expired";
        out.refunded.push({ channel: c.ref, transaction: c.refundTx });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        // Already spent: Yada closed it (the rest came back then), or an earlier refund.
        if (/not on-chain|BadInputs|UTxO.*(spent|not found)|unknown.*input/i.test(reason)) {
          c.refundTx = "spent";
          c.retired ??= "closed";
        }
        out.skipped.push({ channel: c.ref, reason });
      }
      this.saveChannels(all);
    }
    return out;
  }

  /** Pays this one request on its own with x402 (1 ADA, or 5 for ask). */
  private async payOnce<T>(url: string): Promise<Paid<T>> {
    const res = await this.payingFetch()(url);
    const data = (await this.read(res)) as T;
    return { data, payment: paymentOf(res), channel: null };
  }

  private async payThroughChannel<T>(url: string, terms: ChannelTerms, price: bigint): Promise<Paid<T>> {
    let opened: Payment | null = null;
    if (this.token && this.token.yadaKeyHash !== terms.yadaKeyHash.toLowerCase()) {
      throw new YadaError("This agent token was made for another Yada (its key differs). Check YADA_URL.");
    }
    this.rememberTokenChannel();
    // At most twice: if Yada no longer serves our channel, open a new one and try once more.
    for (let attempt = 0; attempt < 2; attempt++) {
      const all = this.channels();
      let ch = all.find((c) => !c.retired && c.yadaKeyHash === terms.yadaKeyHash);
      // Stop a little before Yada does (it serves until stopServingMinutes before the deadline).
      const stop = terms.stopServingMinutes ?? 180;
      const stopMs = (stop + Math.max(1, stop / 10)) * 60_000;
      const tooLate = (c: StoredChannel) => Date.now() > c.expires - stopMs;
      if (ch && (tooLate(ch) || BigInt(ch.locked) - BigInt(ch.paid) < price)) {
        ch.retired = tooLate(ch) ? "near its deadline" : "used up";
        this.saveChannels(all);
        ch = undefined;
      }
      if (!ch) {
        ch = await this.openChannel(terms, price);
        opened = {
          transaction: parseRef(ch.ref).txHash,
          network: NETWORK,
          payer: this.channelWallet().address,
          explorer: `https://preprod.cardanoscan.io/transaction/${parseRef(ch.ref).txHash}`,
        };
      }
      const amount = BigInt(ch.paid) + price;
      const voucher = `${amount}.${this.channelWallet().signVoucher(parseRef(ch.ref), amount)}`;
      let res: Response;
      for (let i = 0; ; i++) {
        res = await this.plainFetch(url, { headers: { [CHANNEL_HEADER]: ch.ref, [VOUCHER_HEADER]: voucher } });
        // 409: Yada can't see a channel we just opened yet. Wait for its indexer.
        if (res.status !== 409 || i >= this.seeTries) break;
        await sleep(this.seeDelayMs);
      }
      const serverPaid = res.headers.get(PAID_HEADER);
      if (res.ok) {
        if (serverPaid !== amount.toString()) throw new YadaError(`Yada reported ${serverPaid} paid, expected ${amount}`);
        const data = (await this.read(res)) as T;
        const fresh = this.channels();
        const mine = fresh.find((c) => c.ref === ch!.ref);
        if (mine && BigInt(mine.paid) < amount) mine.paid = amount.toString();
        this.saveChannels(fresh);
        return {
          data,
          payment: opened,
          channel: { channel: ch.ref, paid: amount.toString(), left: res.headers.get(LEFT_HEADER) ?? "", expires: ch.expires },
        };
      }
      // Closed or too near its deadline (410), or Yada holds a different total than we do (402 with
      // its total): stop using this channel. Yada cashes what it holds; the rest comes back.
      const mismatch = res.status === 402 && serverPaid !== null && serverPaid !== ch.paid;
      if (mismatch && this.token && /^\d+$/.test(serverPaid!)) {
        // The token may be used in more than one place (a CLI and an MCP server):
        // carry on from the total Yada holds. The voucher still can't pass the budget.
        const fresh = this.channels();
        const mine = fresh.find((c) => c.ref === ch!.ref);
        if (mine) mine.paid = serverPaid!;
        this.saveChannels(fresh);
        continue;
      }
      if (res.status === 410 || mismatch) {
        const fresh = this.channels();
        const mine = fresh.find((c) => c.ref === ch!.ref);
        if (mine) mine.retired = res.status === 410 ? "closed by Yada" : `Yada holds ${serverPaid}, we had ${ch.paid}`;
        this.saveChannels(fresh);
        continue;
      }
      await this.read(res); // throws with Yada's reason (a bad request, Yada down, ...): nothing was charged
    }
    throw new YadaError("Yada did not accept a new channel either.");
  }

  /** Locks ADA in a new channel to Yada and remembers it. */
  private async openChannel(terms: ChannelTerms, price: bigint): Promise<StoredChannel> {
    if (this.token) {
      throw new YadaError(
        "This agent's budget is used up, stopped by its owner, or near its end date. Ask the owner to connect a new agent on the Yada site and use its token.",
      );
    }
    const expected = channelScriptFor(terms.yadaKeyHash);
    if (!expected) throw new YadaError("This yada-agent build has no channel validator; set YADA_CHANNEL=off to pay per request.");
    // Never trust the address Yada names: rebuild it from the validator in this package and Yada's key.
    if (expected.scriptHash !== terms.scriptHash.toLowerCase()) {
      throw new YadaError("Yada's channel script is not the yada_channel validator this client knows; refusing to lock ADA in it.");
    }
    const address = scriptAddress(expected.scriptHash, 0);
    const lovelace = BigInt(Math.round((this.opts.channelAda ?? num(process.env.YADA_CHANNEL_ADA) ?? 10) * 1_000_000));
    if (lovelace < BigInt(terms.minLockLovelace)) {
      throw new YadaError(`A channel must lock at least ${Number(terms.minLockLovelace) / 1e6} ADA (channelAda / YADA_CHANNEL_ADA).`);
    }
    if (lovelace < price) throw new YadaError("The channel deposit is smaller than one request's price.");
    const hours = Math.max(this.opts.channelHours ?? num(process.env.YADA_CHANNEL_HOURS) ?? 72, terms.minHoursAtOpen + 0.1);
    const expires = Date.now() + hours * 3600_000;
    const wallet = this.channelWallet();
    const datum = channelDatumHex({ agentKey: wallet.publicKey, agentAddress: wallet.address, expires: BigInt(expires) });
    const ref = await wallet.open(address, lovelace, datum);
    const ch: StoredChannel = {
      ref: refString(ref),
      yadaKeyHash: terms.yadaKeyHash.toLowerCase(),
      locked: lovelace.toString(),
      paid: "0",
      expires,
    };
    this.saveChannels([...this.channels(), ch]);
    return ch;
  }

  private channelTerms(): Promise<ChannelTerms | null> {
    // Yada's channel prices follow the ADA/USD rate, so read them again every hour
    // (Yada accepts any price it asked for in the last day).
    if (Date.now() - this.termsAt > 3600_000) this.terms = null;
    if (!this.terms) this.termsAt = Date.now();
    this.terms ??= this.routes().then(
      (r) => r.channel ?? null,
      () => null,
    );
    return this.terms;
  }

  private channelOn(): boolean {
    return (
      (this.opts.channel ?? process.env.YADA_CHANNEL?.toLowerCase() !== "off") &&
      Boolean(this.opts.channelWallet ?? this.token ?? this.mnemonic())
    );
  }

  /** Adds the token's channel to the remembered ones, the first time. */
  private rememberTokenChannel(): void {
    const t = this.token;
    if (!t) return;
    const all = this.channels();
    if (all.some((c) => c.ref === t.channel)) return;
    all.push({ ref: t.channel, yadaKeyHash: t.yadaKeyHash, locked: t.locked, paid: "0", expires: t.expires });
    this.saveChannels(all);
  }

  private channelWallet(): ChannelWallet {
    if (this.opts.channelWallet) return this.opts.channelWallet;
    if (this.wallet) return this.wallet;
    if (this.token) return (this.wallet = tokenChannelWallet(this.token));
    const mnemonic = this.mnemonic();
    if (!mnemonic) throw new YadaError("No wallet to pay with: set AGENT_MNEMONIC (or MNEMONIC) to a funded preprod wallet.");
    this.wallet = seedChannelWallet({
      mnemonic,
      accountIndex: this.opts.accountIndex ?? num(process.env.AGENT_ACCOUNT) ?? 0,
      koiosUrl: this.opts.koiosUrl ?? KOIOS_PREPROD,
    });
    return this.wallet;
  }

  private channelPath(): string {
    return this.opts.channelFile ?? process.env.YADA_CHANNEL_FILE ?? join(homedir(), ".yada", "channels.json");
  }

  /** All channels this client opened with this Yada. */
  channels(): StoredChannel[] {
    try {
      const path = this.channelPath();
      const all = existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as Record<string, StoredChannel[]>) : {};
      return all[this.baseUrl] ?? [];
    } catch {
      return [];
    }
  }

  /** Kept per Yada address, in a file only this user can read. */
  private saveChannels(list: StoredChannel[]): void {
    const path = this.channelPath();
    let all: Record<string, StoredChannel[]> = {};
    try {
      if (existsSync(path)) all = JSON.parse(readFileSync(path, "utf-8"));
    } catch {
      /* start afresh */
    }
    all[this.baseUrl] = list;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
    chmodSync(path, 0o600);
  }

  private mnemonic(): string | undefined {
    return this.opts.mnemonic ?? process.env.AGENT_MNEMONIC ?? process.env.MNEMONIC ?? undefined;
  }

  private payingFetch(): typeof fetch {
    if (this.paying) return this.paying;
    const scheme = this.opts.scheme ?? this.cardanoScheme();
    const maxAda = this.opts.maxAdaPerRequest ?? num(process.env.YADA_MAX_ADA) ?? 5;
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
