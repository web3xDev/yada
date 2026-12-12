import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { deserializeAddress, resolveTxHash, type TxInput, type UTxO } from "@meshsdk/core";
import { Address, addVKeyWitnessSetToTransaction } from "@meshsdk/core-cst";
import {
  depositParts,
  launchSettingsParts,
  MINSWAP_PREPROD,
  mintWalletParts,
  planYadaWallet,
  sendToOwnerParts,
  type YadaWalletDescriptor,
} from "yada-off-chain";

import {
  balances,
  buildForUser,
  type Chain,
  parseJson,
  type Session,
  settingsUtxo,
  toJson,
  txLink,
  type User,
  userUtxos,
  yadaWalletUtxo,
} from "./chain";
import { UserError } from "./errors";

// Wallet mode: the person's own browser wallet (CIP-30) owns their Yada
// wallet and is its only member, so it signs every move. The server builds
// unsigned transactions; the browser signs them and sends back the witness.
//
// Setting up a Yada wallet takes two signatures: (1) the settings that name
// the person's key as the member, (2) the wallet itself. Its descriptor (all
// public data) is kept here, keyed by the owner's address, and in the browser.

// ------------------------------------------------------------------ identity

/** What the browser sends: its wallet's addresses, hex (CIP-30) or bech32. */
export type WalletIdentity = { change?: unknown; used?: unknown; reward?: unknown };

function bech32(address: unknown): string | null {
  if (typeof address !== "string" || address.length > 300) return null;
  try {
    return Address.fromString(address)?.toBech32() ?? null;
  } catch {
    return null;
  }
}

/** The person's User, or an error message the app can show. */
export function identify(c: Chain, w: WalletIdentity | undefined): User | string {
  const owner = bech32(w?.change);
  if (!owner) return "Connect your wallet first.";
  if (Address.fromBech32(owner).getNetworkId() !== c.env.networkId) {
    return `Your wallet is on another network. Switch it to ${c.env.network}.`;
  }
  if (!deserializeAddress(owner).pubKeyHash) return "This wallet's address isn't a normal key address.";
  const used = Array.isArray(w?.used) ? w.used.slice(0, 20).map(bech32) : [];
  const addresses = [...new Set([owner, ...used.filter((a): a is string => a !== null)])].filter(
    (a) => Address.fromBech32(a).getNetworkId() === c.env.networkId,
  );
  const reward = bech32(w?.reward);
  return {
    kind: "wallet",
    owner,
    reward: reward?.startsWith("stake") ? reward : null,
    addresses,
    descriptor: ready(readRecord(c, owner)),
  };
}

// ------------------------------------------------------------------- records

/** A person's Yada wallet: its descriptor and how far its setup got. */
export type WalletRecord = {
  descriptor: YadaWalletDescriptor;
  /** settings: step 1 sent; wallet: step 2 sent; ready: the wallet is on-chain. */
  stage: "settings" | "wallet" | "ready";
  /** When the last setup step was built (ms). */
  updatedAt?: number;
};

const ready = (r: WalletRecord | null) => (r?.stage === "ready" ? r.descriptor : null);

const storeFile = resolve(process.env.YADA_DATA_DIR ?? "data", "wallets.json");
let store: Record<string, unknown> | null = null;

function load(): Record<string, unknown> {
  if (store) return store;
  try {
    store = existsSync(storeFile) ? parseJson(readFileSync(storeFile, "utf-8")) : {};
  } catch {
    store = {};
  }
  return store!;
}

/**
 * The record kept for `owner`, if it describes the wallet this server would
 * plan for them from its seeds. A record that doesn't (one written before the
 * server re-planned what browsers send) is ignored, so it can't steer a deposit.
 */
export function readRecord(c: Chain, owner: string): WalletRecord | null {
  const r = load()[owner] as WalletRecord | undefined;
  if (!r || !["settings", "wallet", "ready"].includes(r.stage)) return null;
  try {
    const d = r.descriptor;
    const settingsSeed = txInput(d?.settings?.seedUtxo);
    const walletSeed = txInput(d?.wallet?.seedUtxo);
    if (settingsSeed && walletSeed && isDeepStrictEqual(d, planFor(c, owner, settingsSeed, walletSeed))) return r;
  } catch {
    // Not a descriptor at all.
  }
  console.warn(`Ignoring a wallet record for ${owner} that this server didn't plan.`);
  return null;
}

function writeRecord(owner: string, r: WalletRecord) {
  load()[owner] = r;
  try {
    mkdirSync(dirname(storeFile), { recursive: true });
    writeFileSync(storeFile, toJson(store) + "\n");
  } catch (e) {
    // The browser keeps a copy too, so a read-only disk only costs a restore.
    console.error("Could not save wallets.json:", e);
  }
}

/** A UTxO reference as the browser sent it, or null when it isn't one. */
function txInput(raw: unknown): { txHash: string; outputIndex: number } | null {
  const r = raw as { txHash?: unknown; outputIndex?: unknown } | null;
  if (typeof r?.txHash !== "string" || !/^[0-9a-f]{64}$/.test(r.txHash)) return null;
  const i = r.outputIndex;
  if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i > 65_535) return null;
  return { txHash: r.txHash, outputIndex: i };
}

/** The descriptor this server would make for `owner` from these two seeds. */
function planFor(c: Chain, owner: string, settingsSeed: TxInput, walletSeed: TxInput): YadaWalletDescriptor {
  return planYadaWallet({
    networkId: c.env.networkId,
    owner,
    agentKeyHash: deserializeAddress(owner).pubKeyHash,
    treasury: c.treasury ?? owner,
    minswap: MINSWAP_PREPROD,
    settingsSeed,
    walletSeed,
  });
}

/**
 * A record the browser kept (from an earlier visit, or before this server
 * lost its copy). Anyone can send one for any address, so nothing in it is
 * trusted: only the two seed UTxOs are read from it, and the wallet is
 * planned again here exactly as setupTx plans it (the owner's key as admin
 * and only member, this server's treasury, Minswap's scripts, the default
 * limits). Whoever sent it, the result can only describe a wallet the owner
 * alone controls. It starts at "settings"; status() moves it to "ready" only
 * once that wallet is found on-chain.
 */
export function restore(c: Chain, owner: string, raw: unknown): WalletRecord | null {
  if (typeof raw !== "string" || raw.length > 20_000) return null;
  try {
    const r = parseJson(raw) as { descriptor?: { settings?: { seedUtxo?: unknown }; wallet?: { seedUtxo?: unknown } } };
    const settingsSeed = txInput(r?.descriptor?.settings?.seedUtxo);
    const walletSeed = txInput(r?.descriptor?.wallet?.seedUtxo);
    if (!settingsSeed || !walletSeed) return null;
    return { descriptor: planFor(c, owner, settingsSeed, walletSeed), stage: "settings", updatedAt: 0 };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ actions

const MIN_SETUP_ADA = 12;
const PENDING_MS = 3 * 60_000;

function largest(utxos: UTxO[]): UTxO | undefined {
  const ada = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
  return [...utxos].sort((a, b) => (ada(b) > ada(a) ? 1 : ada(b) < ada(a) ? -1 : 0))[0];
}

/** Where the person's Yada wallet stands, refreshed from the chain. */
export async function status(s: Session, kept?: unknown) {
  const owner = s.user.owner;
  let record = readRecord(s, owner);
  if (record && record.stage !== "ready" && (await yadaWalletUtxo(s, record.descriptor))) {
    writeRecord(owner, (record = { ...record, stage: "ready" }));
  }
  if (record?.stage !== "ready") {
    // The browser's copy: used when this server has none, or when it points
    // to the person's wallet on-chain and this server's copy doesn't (say,
    // someone else sent a record for this address first).
    const restored = restore(s, owner, kept);
    if (restored) {
      if (await yadaWalletUtxo(s, restored.descriptor)) writeRecord(owner, (record = { ...restored, stage: "ready" }));
      else if (!record) writeRecord(owner, (record = restored));
    }
  }
  const session: Session = { ...s, user: { ...s.user, descriptor: record?.stage === "ready" ? record.descriptor : null } };
  return {
    owner,
    reward: s.user.reward,
    stage: record?.stage ?? "none",
    record: record ? toJson(record) : null,
    balances: await balances(session),
  };
}

/**
 * The next setup transaction: the settings first, then (once they are
 * on-chain) the wallet. Each spends one of the person's UTxOs as a seed,
 * which makes its NFT unique.
 */
export async function setupTx(s: Session): Promise<{ step: "settings" | "wallet"; tx: string }> {
  const owner = s.user.owner;
  const record = readRecord(s, owner);
  if (record?.stage === "ready") throw new UserError("Your Yada wallet is already set up.");
  const utxos = await userUtxos(s);
  const total = utxos.reduce(
    (n, u) => n + Number(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
    0,
  );
  if (total < MIN_SETUP_ADA * 1e6) {
    throw new UserError(`Setting up needs about ${MIN_SETUP_ADA} test ADA in your wallet (fees and deposits).`);
  }

  // A step sent a moment ago may still be on its way: building again now
  // would spend a fresh seed and strand the first one.
  const settled = !record || Date.now() - (record.updatedAt ?? 0) > PENDING_MS;
  const settingsOnChain = record ? await settingsUtxo(s, record.descriptor) : null;
  if (!settled && (record!.stage === "wallet" || !settingsOnChain)) {
    throw new UserError("Your last setup step is still confirming. Wait a minute and try again.");
  }

  if (record && settingsOnChain) {
    // Step 2: the settings are on-chain. Pick the wallet's seed now (the
    // settings' seed is spent), which only changes the wallet's own params.
    const seed = largest(utxos)!;
    const descriptor: YadaWalletDescriptor = {
      ...record.descriptor,
      wallet: { ...record.descriptor.wallet, seedUtxo: seed.input },
    };
    const tx = await buildForUser(s, mintWalletParts(descriptor, seed));
    pendingSetup(tx, owner, { descriptor, stage: "wallet" });
    return { step: "wallet", tx };
  }

  // Step 1: the settings, naming the person's own key as the only member.
  const seed = largest(utxos)!;
  // The wallet's seed is a placeholder: step 2 picks the real one.
  const descriptor = planFor(s, owner, seed.input, seed.input);
  const tx = await buildForUser(s, launchSettingsParts(descriptor, seed));
  pendingSetup(tx, owner, { descriptor, stage: "settings" });
  return { step: "settings", tx };
}

// A setup step is recorded once its transaction is submitted, not when it is
// built: the person may still cancel in their wallet.
const pendingSetups = new Map<string, { owner: string; record: WalletRecord; at: number }>();

function pendingSetup(tx: string, owner: string, record: WalletRecord) {
  for (const [k, v] of pendingSetups) if (Date.now() - v.at > 30 * 60_000) pendingSetups.delete(k);
  pendingSetups.set(resolveTxHash(tx), { owner, record, at: Date.now() });
}

function readyWallet(s: Session): YadaWalletDescriptor {
  const r = readRecord(s, s.user.owner);
  if (r?.stage !== "ready") throw new UserError("Set up your Yada wallet first.");
  return r.descriptor;
}

function toLovelace(ada: unknown): bigint {
  const n = Number(ada);
  if (!(n > 0 && n <= 1_000_000)) throw new UserError("Enter an amount of ADA.");
  return BigInt(Math.round(n * 1e6));
}

/** Move ADA from the person's wallet into their Yada wallet. */
export async function depositTx(s: Session, ada: unknown): Promise<string> {
  const d = readyWallet(s);
  const lovelace = toLovelace(ada);
  const walletUtxo = await yadaWalletUtxo(s, d);
  if (!walletUtxo) throw new UserError("Your Yada wallet isn't on-chain yet. Wait a minute and try again.");
  return buildForUser(s, depositParts(d, walletUtxo, [{ unit: "lovelace", quantity: lovelace.toString() }]));
}

/** Move ADA from the Yada wallet back to the person (the guard allows only them). */
export async function withdrawTx(s: Session, ada: unknown): Promise<string> {
  const d = readyWallet(s);
  const lovelace = toLovelace(ada);
  if (lovelace >= d.spendLimit) {
    throw new UserError(`At most ${Number(d.spendLimit) / 1e6 - 1} ADA can leave per transaction. Withdraw in parts.`);
  }
  const walletUtxo = await yadaWalletUtxo(s, d);
  const settings = await settingsUtxo(s, d);
  if (!walletUtxo || !settings) throw new UserError("Your Yada wallet isn't on-chain yet. Wait a minute and try again.");
  return buildForUser(s, sendToOwnerParts(d, { walletUtxo, settingsUtxo: settings, lovelace }));
}

/** Add the browser wallet's signature (a CIP-30 witness set) and submit. */
export async function submitSigned(c: Chain, tx: unknown, witness: unknown) {
  const hex = /^[0-9a-f]+$/i;
  if (typeof tx !== "string" || typeof witness !== "string" || !hex.test(tx) || !hex.test(witness)) {
    throw new UserError("Send the transaction and your wallet's signature.");
  }
  const signed = addVKeyWitnessSetToTransaction(tx, witness);
  let txHash: string;
  try {
    txHash = await c.provider.submitTx(signed);
  } catch (e) {
    const raw = e instanceof Error ? e.message : JSON.stringify(e);
    console.error("submit refused:", raw.slice(0, 600));
    const reason = /"error":\[\s*"([^"]{0,200})/.exec(raw)?.[1];
    throw new UserError(`The network refused this transaction${reason ? `: ${reason}` : ""}. Try again in a minute.`);
  }
  const setup = pendingSetups.get(resolveTxHash(tx));
  if (setup) {
    pendingSetups.delete(resolveTxHash(tx));
    writeRecord(setup.owner, { ...setup.record, updatedAt: Date.now() });
  }
  return { txHash, link: txLink(c.env.network, txHash) };
}

/** Whether the indexer has seen `hash` yet. */
export async function isConfirmed(c: Chain, hash: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(hash)) return false;
  try {
    return (await c.provider.fetchUTxOs(hash)).length > 0;
  } catch {
    return false;
  }
}
