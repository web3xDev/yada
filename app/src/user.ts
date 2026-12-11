import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { deserializeAddress, resolveTxHash, type UTxO } from "@meshsdk/core";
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
} from "./chain.js";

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
    descriptor: readRecord(owner)?.stage === "ready" ? readRecord(owner)!.descriptor : null,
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

export function readRecord(owner: string): WalletRecord | null {
  return (load()[owner] as WalletRecord | undefined) ?? null;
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

/**
 * A record the browser kept (from an earlier visit or another server).
 * Accepted only for that owner, as their own wallet: anything else in it
 * would only build transactions the guard or their signature refuses.
 */
function restore(owner: string, raw: unknown): WalletRecord | null {
  if (typeof raw !== "string" || raw.length > 20_000) return null;
  try {
    const r = parseJson(raw) as WalletRecord;
    const ownerKey = deserializeAddress(owner).pubKeyHash;
    if (r?.descriptor?.guard?.owner !== owner || r.descriptor.agentKeyHash !== ownerKey) return null;
    if (!["settings", "wallet", "ready"].includes(r.stage)) return null;
    return { descriptor: r.descriptor, stage: r.stage, updatedAt: Number(r.updatedAt) || 0 };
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
  let record = readRecord(owner);
  if (!record) {
    const restored = restore(owner, kept);
    if (restored) writeRecord(owner, (record = restored));
  }
  if (record && record.stage !== "ready" && (await yadaWalletUtxo(s, record.descriptor))) {
    writeRecord(owner, (record = { ...record, stage: "ready" }));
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
  const record = readRecord(owner);
  if (record?.stage === "ready") throw new Error("Your Yada wallet is already set up.");
  const utxos = await userUtxos(s);
  const total = utxos.reduce(
    (n, u) => n + Number(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0"),
    0,
  );
  if (total < MIN_SETUP_ADA * 1e6) {
    throw new Error(`Setting up needs about ${MIN_SETUP_ADA} test ADA in your wallet (fees and deposits).`);
  }

  // A step sent a moment ago may still be on its way: building again now
  // would spend a fresh seed and strand the first one.
  const settled = !record || Date.now() - (record.updatedAt ?? 0) > PENDING_MS;
  const settingsOnChain = record ? await settingsUtxo(s, record.descriptor) : null;
  if (!settled && (record!.stage === "wallet" || !settingsOnChain)) {
    throw new Error("Your last setup step is still confirming. Wait a minute and try again.");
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
  const descriptor = planYadaWallet({
    networkId: s.env.networkId,
    owner,
    agentKeyHash: deserializeAddress(owner).pubKeyHash,
    treasury: s.treasury ?? owner,
    minswap: MINSWAP_PREPROD,
    settingsSeed: seed.input,
    // Placeholder: step 2 picks the real one.
    walletSeed: seed.input,
  });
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
  const r = readRecord(s.user.owner);
  if (r?.stage !== "ready") throw new Error("Set up your Yada wallet first.");
  return r.descriptor;
}

function toLovelace(ada: unknown): bigint {
  const n = Number(ada);
  if (!(n > 0 && n <= 1_000_000)) throw new Error("Enter an amount of ADA.");
  return BigInt(Math.round(n * 1e6));
}

/** Move ADA from the person's wallet into their Yada wallet. */
export async function depositTx(s: Session, ada: unknown): Promise<string> {
  const d = readyWallet(s);
  const lovelace = toLovelace(ada);
  const walletUtxo = await yadaWalletUtxo(s, d);
  if (!walletUtxo) throw new Error("Your Yada wallet isn't on-chain yet. Wait a minute and try again.");
  return buildForUser(s, depositParts(d, walletUtxo, [{ unit: "lovelace", quantity: lovelace.toString() }]));
}

/** Move ADA from the Yada wallet back to the person (the guard allows only them). */
export async function withdrawTx(s: Session, ada: unknown): Promise<string> {
  const d = readyWallet(s);
  const lovelace = toLovelace(ada);
  if (lovelace >= d.spendLimit) {
    throw new Error(`At most ${Number(d.spendLimit) / 1e6 - 1} ADA can leave per transaction. Withdraw in parts.`);
  }
  const walletUtxo = await yadaWalletUtxo(s, d);
  const settings = await settingsUtxo(s, d);
  if (!walletUtxo || !settings) throw new Error("Your Yada wallet isn't on-chain yet. Wait a minute and try again.");
  return buildForUser(s, sendToOwnerParts(d, { walletUtxo, settingsUtxo: settings, lovelace }));
}

/** Add the browser wallet's signature (a CIP-30 witness set) and submit. */
export async function submitSigned(c: Chain, tx: unknown, witness: unknown) {
  const hex = /^[0-9a-f]+$/i;
  if (typeof tx !== "string" || typeof witness !== "string" || !hex.test(tx) || !hex.test(witness)) {
    throw new Error("Send the transaction and your wallet's signature.");
  }
  const signed = addVKeyWitnessSetToTransaction(tx, witness);
  let txHash: string;
  try {
    txHash = await c.provider.submitTx(signed);
  } catch (e) {
    const raw = e instanceof Error ? e.message : JSON.stringify(e);
    console.error("submit refused:", raw.slice(0, 600));
    const reason = /"error":\[\s*"([^"]{0,200})/.exec(raw)?.[1];
    throw new Error(`The network refused this transaction${reason ? `: ${reason}` : ""}. Try again in a minute.`);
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
