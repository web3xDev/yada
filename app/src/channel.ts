// The Yada channel, server side: how agents pay per request without a
// Cardano payment each time (spec: ../spec/yada-channel.md).
//
// In café terms: the agent leaves a deposit at the counter (locks ADA in the
// yada_channel script, on-chain), and with each request hands over a slip it
// signed: "my total so far is X". Yada checks the slip, keeps the highest one,
// and cashes it on-chain before the deadline; the rest of the deposit goes
// back to the agent. The agent's money is never in a Yada file: if the file
// below is lost, only Yada loses (it can't cash slips it no longer has), and
// after the deadline the agent takes its whole deposit back on its own.
import { createPublicKey, verify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { deserializeAddress, type UTxO } from "@meshsdk/core";
import {
  type ChannelDatum,
  type ChannelRef,
  channelAddress,
  channelHash,
  channelScript,
  claimParts,
  parseChannelDatum,
  refundParts,
  voucherMessage,
} from "yada-off-chain";
import { buildSignSubmit, mnemonicWallet, walletInfo } from "yada-off-chain/node";

import { getChain } from "./chain";
import { UserError } from "./errors";

/** The agent names its channel in this header: `<tx id>#<output index>`. */
export const CHANNEL_HEADER = "x-yada-channel";
/** And sends its voucher in this one: `<total lovelace>.<ed25519 signature hex>`. */
export const VOUCHER_HEADER = "x-yada-voucher";
/** Yada answers with the total it now holds a voucher for… */
export const PAID_HEADER = "x-yada-channel-paid";
/** …and how much of the deposit is still unspent. */
export const LEFT_HEADER = "x-yada-channel-left";

/** A channel must lock at least this much (a few requests' worth, and the rest output's minimum). */
export const MIN_LOCK_LOVELACE = 5_000_000n;
const envNumber = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return process.env[name] && Number.isFinite(n) && n > 0 ? n : fallback;
};

/**
 * The timing rules. A new channel must have at least `minHoursAtOpen` to run;
 * Yada stops serving it `stopServingMinutes` before its deadline and closes it
 * from `closeMinutes` before. The env knobs exist for devnet tests only.
 */
export function timings() {
  const closeMinutes = envNumber("YADA_CHANNEL_CLOSE_MINUTES", 120);
  return {
    minHoursAtOpen: envNumber("YADA_CHANNEL_MIN_HOURS", 24),
    stopServingMinutes: Math.max(envNumber("YADA_CHANNEL_STOP_MINUTES", 180), closeMinutes),
    closeMinutes,
  };
}

/** What Yada needs from the chain; tests replace it. */
export type Backend = {
  networkId: 0 | 1;
  /** Yada's payee key hash: the script's parameter. */
  keyHash: string;
  scriptHash: string;
  address: string;
  /** The channel output, or null if the chain doesn't show it (yet). */
  fetchUtxo(ref: ChannelRef): Promise<UTxO | null>;
  /** Cash a voucher on-chain; returns the transaction id. */
  claim(utxo: UTxO, datum: ChannelDatum, amount: bigint, signature: string, until: bigint): Promise<string>;
  /** Send the whole channel back to its owner now, signed by Yada (a "stop" with nothing to cash). */
  refund(utxo: UTxO, datum: ChannelDatum): Promise<string>;
  /** Every channel output at the script now. */
  fetchAll(): Promise<UTxO[]>;
};

let backend: Promise<Backend | null> | null = null;

/** Tests: use this backend instead of the chain (null turns channels off). */
export function useBackend(b: Backend | null): void {
  backend = Promise.resolve(b);
}

/**
 * Channels need Yada's payee key: account 2 of MNEMONIC (the same key as the
 * default treasury, so cashed vouchers land there). Without MNEMONIC, without
 * a bundled blueprint, or with YADA_CHANNEL=off, there are no channels and
 * agents pay each request with x402.
 */
export function channelBackend(): Promise<Backend | null> {
  if (backend) return backend;
  backend = (async () => {
    if (process.env.YADA_CHANNEL?.toLowerCase() === "off") return null;
    const pending = getChain();
    if (!pending) return null;
    const c = await pending;
    if (c.env.mnemonic.length === 0) return null;
    let script;
    try {
      // Throws when no blueprint was bundled (on-chain not built): no channels then.
      const payee = await mnemonicWallet(c.env, c.provider, 2);
      const { keyHash } = await walletInfo(payee);
      script = channelScript(keyHash);
      return {
        networkId: c.env.networkId,
        keyHash,
        scriptHash: channelHash(script),
        address: channelAddress(script, c.env.networkId),
        fetchUtxo: async (ref) => {
          const us = await c.provider.fetchUTxOs(ref.txHash, ref.outputIndex).catch(() => []);
          return us.find((u) => u.input.outputIndex === ref.outputIndex) ?? null;
        },
        claim: (utxo, datum, amount, signature, until) =>
          buildSignSubmit(
            c.network,
            c.provider,
            claimParts({ utxo, script: script!, datum, amount, signature, yadaKeyHash: keyHash, until }),
            payee,
          ),
        refund: (utxo, datum) =>
          buildSignSubmit(c.network, c.provider, refundParts({ utxo, script: script!, datum, yadaKeyHash: keyHash }), payee),
        fetchAll: () => c.provider.fetchAddressUTxOs(channelAddress(script!, c.env.networkId)),
      };
    } catch (e) {
      console.warn("[channel] channels are off:", e instanceof Error ? e.message : e);
      return null;
    }
  })();
  return backend;
}

// ---------------------------------------------------------------- storage

/** What Yada keeps per channel. Amounts are lovelace, as strings (JSON has no bigint). */
type Entry = {
  agentKey: string;
  agentAddress: string;
  expires: string;
  locked: string;
  /** The highest total the agent signed for, and its signature ("0" and "" before the first request). */
  amount: string;
  signature: string;
  /** Set once Yada has cashed it (or, after a stop with nothing to cash, sent it all back). */
  closedTx?: string;
  /** Set when the owner stopped it on the site: Yada takes no more vouchers. */
  stopped?: boolean;
};

let store: Record<string, Entry> | null = null;
let storePath = "";
/** The file's mtime when this copy was read or written. */
let storeStamp = -1;

const file = () => resolve(process.env.YADA_DATA_DIR ?? "data", "channels.json");

const stampOf = (path: string) => (existsSync(path) ? statSync(path).mtimeMs : 0);

/**
 * The store, read again whenever the file changed since this copy: Next.js may
 * load this module twice (the request handlers and the closing timer started
 * from instrumentation), and each must see the other's writes.
 */
function load(): Record<string, Entry> {
  const path = file();
  const stamp = stampOf(path);
  if (store && storePath === path && stamp === storeStamp) return store;
  storePath = path;
  storeStamp = stamp;
  try {
    store = existsSync(path) ? (JSON.parse(readFileSync(path, "utf-8")) as Record<string, Entry>) : {};
  } catch {
    // Unreadable: keep it aside rather than overwrite the vouchers in it.
    renameSync(path, `${path}.damaged-${Date.now()}`);
    store = {};
  }
  return store;
}

function save(): void {
  const path = file();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n");
  renameSync(tmp, path);
  storeStamp = stampOf(path);
}

// ---------------------------------------------------------------- checks

const key = (r: ChannelRef) => `${r.txHash}#${r.outputIndex}`;

export function parseRef(s: string | null): ChannelRef | null {
  const m = /^([0-9a-f]{64})#(\d{1,10})$/i.exec(s?.trim() ?? "");
  if (!m) return null;
  const outputIndex = Number(m[2]);
  return outputIndex <= 0xffffffff ? { txHash: m[1].toLowerCase(), outputIndex } : null;
}

function parseVoucher(s: string | null): { amount: bigint; signature: string } | null {
  const m = /^(\d{1,20})\.([0-9a-f]{128})$/i.exec(s?.trim() ?? "");
  if (!m) return null;
  const amount = BigInt(m[1]);
  return amount > 0n && amount <= 0xffffffffffffffffn ? { amount, signature: m[2].toLowerCase() } : null;
}

const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

/** True when `signature` is `agentKey`'s ed25519 signature on the voucher bytes. */
export function voucherValid(ref: ChannelRef, amount: bigint, signature: string, agentKey: string): boolean {
  try {
    const pub = createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(agentKey, "hex")]), format: "der", type: "spki" });
    return verify(null, voucherMessage(ref, amount), pub, Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

type Refusal = { ok: false; status: number; error: string; headers?: Record<string, string> };
const refuse = (status: number, error: string, headers?: Record<string, string>): Refusal => ({
  ok: false,
  status,
  error,
  ...(headers ? { headers } : {}),
});

/** Yada's checks on a channel it has not seen yet (spec: "On open"). */
async function admit(b: Backend, ref: ChannelRef): Promise<Entry | Refusal> {
  const utxo = await b.fetchUtxo(ref);
  if (!utxo) return refuse(409, "Yada can't see this channel on-chain yet. Wait for the open transaction to settle and try again.");
  let scriptHash: string | undefined;
  try {
    scriptHash = deserializeAddress(utxo.output.address).scriptHash;
  } catch {
    scriptHash = undefined;
  }
  if (scriptHash !== b.scriptHash) return refuse(400, "This output is not at Yada's channel script.");
  if (utxo.output.amount.some((a) => a.unit !== "lovelace")) return refuse(400, "A channel must hold only ADA.");
  const locked = BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
  if (locked < MIN_LOCK_LOVELACE) return refuse(400, `A channel must lock at least ${Number(MIN_LOCK_LOVELACE) / 1e6} ADA.`);
  const datum = utxo.output.plutusData ? parseChannelDatum(utxo.output.plutusData, b.networkId) : null;
  if (!datum) return refuse(400, "The channel's datum is not a valid inline ChannelDatum.");
  const { minHoursAtOpen } = timings();
  if (datum.expires < BigInt(Math.round(Date.now() + minHoursAtOpen * 3600_000))) {
    return refuse(400, `A new channel must run at least ${minHoursAtOpen} hours.`);
  }
  return {
    agentKey: datum.agentKey,
    agentAddress: datum.agentAddress,
    expires: datum.expires.toString(),
    locked: locked.toString(),
    amount: "0",
    signature: "",
  };
}

export type Charge =
  | {
      ok: true;
      headers: Record<string, string>;
      /** Call when Yada could not answer: the request is not charged. */
      undo: () => void;
    }
  | Refusal;

/**
 * Charges `price` lovelace to the channel in `refHeader` with the voucher in
 * `voucherHeader`. On success the voucher is stored (durably) before Yada
 * answers; `undo` takes it back if the answer then fails on Yada's side.
 */
export async function charge(refHeader: string | null, voucherHeader: string | null, price: bigint): Promise<Charge> {
  const b = await channelBackend();
  if (!b) return refuse(404, "This Yada does not accept channels. Pay with x402 instead.");
  const ref = parseRef(refHeader);
  if (!ref) return refuse(400, `${CHANNEL_HEADER} must be <tx id>#<output index>.`);
  const v = parseVoucher(voucherHeader);
  if (!v) return refuse(400, `${VOUCHER_HEADER} must be <total lovelace>.<ed25519 signature hex>.`);

  const k = key(ref);
  if (!load()[k]) {
    const admitted = await admit(b, ref);
    if ("ok" in admitted) return admitted;
    load()[k] ??= admitted; // another request may have admitted it meanwhile
  }
  // From here to save() there is no await: two requests on one channel can't both pass.
  const e = load()[k];
  const headers = (amount: string) => ({ [PAID_HEADER]: amount, [LEFT_HEADER]: (BigInt(e.locked) - BigInt(amount)).toString() });
  if (e.stopped) return refuse(410, "This channel was stopped by its owner.");
  if (e.closedTx) return refuse(410, "This channel is closed. Open a new one.");
  if (Date.now() >= Number(e.expires) - timings().stopServingMinutes * 60_000) return refuse(410, "This channel is too close to its deadline. Open a new one.");
  const needed = BigInt(e.amount) + price;
  if (v.amount < needed) {
    return refuse(
      402,
      `The voucher must be for at least ${needed} lovelace in total (paid so far ${e.amount}, this request ${price}).`,
      headers(e.amount),
    );
  }
  if (v.amount > BigInt(e.locked)) return refuse(402, "The voucher is for more than the channel holds. Open a new channel.");
  if (!voucherValid(ref, v.amount, v.signature, e.agentKey)) return refuse(401, "The voucher's signature is not the channel's agent key.");

  const before = { amount: e.amount, signature: e.signature };
  e.amount = v.amount.toString();
  e.signature = v.signature;
  save();
  return {
    ok: true,
    headers: headers(e.amount),
    undo: () => {
      // Only if no later voucher replaced it in the meantime.
      const now = load()[k];
      if (now && now.amount === v.amount.toString() && !now.closedTx) {
        now.amount = before.amount;
        now.signature = before.signature;
        save();
      }
    },
  };
}

/** What Yada holds for a channel (free to ask). */
export function channelStatus(refHeader: string | null):
  | { ok: true; body: Record<string, unknown> }
  | Refusal {
  const ref = parseRef(refHeader);
  if (!ref) return refuse(400, `${CHANNEL_HEADER} must be <tx id>#<output index>.`);
  const e = load()[key(ref)];
  if (!e) return refuse(404, "Yada has not seen this channel yet.");
  return {
    ok: true,
    body: {
      channel: key(ref),
      locked: e.locked,
      paid: e.amount,
      left: (BigInt(e.locked) - BigInt(e.amount)).toString(),
      expires: Number(e.expires),
      closedTx: e.closedTx ?? null,
      stopped: Boolean(e.stopped),
    },
  };
}

// ------------------------------------------------- the owner's agents (site)

/** One agent (channel) of an owner, as the site lists it. Amounts are lovelace strings. */
export type OwnedChannel = {
  channel: string;
  agentKey: string;
  locked: string;
  paid: string;
  left: string;
  expires: number;
  /** open: usable; stopped: stopping or stopped; closed: settled on-chain. */
  state: "open" | "stopped" | "closed";
  closedTx: string | null;
};

const entryOf = (k: string, e: Entry): OwnedChannel => ({
  channel: k,
  agentKey: e.agentKey,
  locked: e.locked,
  paid: e.amount,
  left: (BigInt(e.locked) - BigInt(e.amount)).toString(),
  expires: Number(e.expires),
  state: e.closedTx ? "closed" : e.stopped ? "stopped" : "open",
  closedTx: e.closedTx ?? null,
});

/**
 * The channels whose rest and refund go to `owner`: the ones on-chain now
 * (read from the script address, so a channel shows up as soon as it is
 * open), and the ones Yada closed, newest first.
 */
export async function ownerChannels(owner: string): Promise<OwnedChannel[]> {
  const b = await channelBackend();
  if (!b) return [];
  const out = new Map<string, OwnedChannel>();
  const store = load();
  for (const u of await b.fetchAll().catch(() => [] as UTxO[])) {
    const datum = u.output.plutusData ? parseChannelDatum(u.output.plutusData, b.networkId) : null;
    if (!datum || datum.agentAddress !== owner) continue;
    const k = key(u.input);
    const locked = u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0";
    out.set(
      k,
      store[k]
        ? entryOf(k, store[k])
        : { channel: k, agentKey: datum.agentKey, locked, paid: "0", left: locked, expires: Number(datum.expires), state: "open", closedTx: null },
    );
  }
  for (const [k, e] of Object.entries(store)) if (e.agentAddress === owner && !out.has(k)) out.set(k, entryOf(k, e));
  return [...out.values()].sort((a, b) => b.expires - a.expires);
}

/**
 * The owner's "stop": Yada takes no more vouchers on this channel and settles
 * it now. With something paid, Yada cashes its latest voucher (the rest goes
 * back to the owner); with nothing paid, Yada signs a refund of everything.
 * The caller has checked that `owner` really asked (a wallet signature).
 */
export async function stopChannel(owner: string, refText: string): Promise<OwnedChannel> {
  const b = await channelBackend();
  if (!b) throw new UserError("This Yada does not accept agents yet.", 503);
  const ref = parseRef(refText);
  if (!ref) throw new UserError("Unknown agent.");
  const k = key(ref);
  let e = load()[k];
  if (e && e.agentAddress !== owner) throw new UserError("This agent isn't yours.");
  if (e?.closedTx) return entryOf(k, e);
  const utxo = await b.fetchUtxo(ref);
  if (!utxo) throw new UserError("Yada can't see this agent's deposit on-chain. It may already be settled.");
  const datum = utxo.output.plutusData ? parseChannelDatum(utxo.output.plutusData, b.networkId) : null;
  if (!datum || datum.agentAddress !== owner) throw new UserError("This agent isn't yours.");
  if (!e) {
    // Never used: keep a record so the list can show how it ended.
    e = load()[k] ??= {
      agentKey: datum.agentKey,
      agentAddress: datum.agentAddress,
      expires: datum.expires.toString(),
      locked: utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0",
      amount: "0",
      signature: "",
    };
  }
  // No await between here and save(): no voucher can slip in after the stop.
  e.stopped = true;
  save();
  const now = Date.now();
  const expires = Number(e.expires);
  // A claim must end at least 2 minutes before the deadline; past that, Yada gives the rest up.
  let tx: string;
  if (e.amount !== "0" && now + 5 * 60_000 < expires) {
    // A short window: Yada submits at once (and a local devnet can't place times far ahead).
    const until = BigInt(Math.min(now + 3 * 60_000, expires - 2 * 60_000));
    tx = await b.claim(utxo, datum, BigInt(e.amount), e.signature, until);
  } else {
    tx = await b.refund(utxo, datum);
  }
  // Read again: the file may have changed while the transaction was on its way.
  const done = load()[k] ?? e;
  done.closedTx = tx;
  load()[k] = done;
  save();
  console.log(`[channel] ${k} stopped by its owner: ${tx}`);
  return entryOf(k, done);
}

// ---------------------------------------------------------------- closing

let closing = false;

/**
 * Cashes every channel whose deadline is near (within CLOSE_BEFORE_MS) and
 * that holds a voucher. Channels with nothing paid are left for the agent to
 * refund. Safe to call often; one run at a time.
 */
export async function closeDueChannels(now = Date.now()): Promise<{ closed: string[]; failed: string[] }> {
  const result = { closed: [] as string[], failed: [] as string[] };
  if (closing) return result;
  const b = await channelBackend();
  if (!b) return result;
  closing = true;
  try {
    for (const [k, e] of Object.entries(load())) {
      const expires = Number(e.expires);
      if (e.closedTx || e.amount === "0" || now < expires - timings().closeMinutes * 60_000 || now >= expires) continue;
      const ref = parseRef(k)!;
      try {
        const utxo = await b.fetchUtxo(ref);
        if (!utxo) throw new Error("channel output not found");
        const datum: ChannelDatum = { agentKey: e.agentKey, agentAddress: e.agentAddress, expires: BigInt(e.expires) };
        // Valid for 15 minutes at most, and ends before the deadline.
        const until = BigInt(Math.min(now + 15 * 60_000, expires - 2 * 60_000));
        const tx = await b.claim(utxo, datum, BigInt(e.amount), e.signature, until);
        // Read again: the file may have changed while the claim was on its way.
        const latest = load()[k] ?? e;
        latest.closedTx = tx;
        load()[k] = latest;
        save();
        result.closed.push(k);
        console.log(`[channel] closed ${k} for ${e.amount} lovelace: ${tx}`);
      } catch (err) {
        result.failed.push(k);
        console.error(`[channel] could not close ${k}:`, err);
      }
    }
  } finally {
    closing = false;
  }
  return result;
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Checks every 10 minutes (YADA_CHANNEL_CHECK_SECONDS) for channels to close; started once, with the server. */
export function startClosing(everyMs = envNumber("YADA_CHANNEL_CHECK_SECONDS", 600) * 1000): void {
  if (timer) return;
  const run = () => void closeDueChannels().catch((e) => console.error("[channel]", e));
  timer = setInterval(run, everyMs);
  timer.unref?.();
  run();
}
