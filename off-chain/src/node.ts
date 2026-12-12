import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  deserializeAddress,
  type IFetcher,
  type ISubmitter,
  KoiosProvider,
  MeshWallet,
  type NetworkInput,
  type PartEntry,
  TxBuilder,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";

import {
  type JsonData,
  type MinswapAsset,
  type Pool,
  POOL_NFT_NAME,
  type PoolRef,
  parsePoolDatum,
  sameAsset,
} from "./minswap.js";

// Node-only helpers: configuration from the environment, a provider, the
// owner and agent wallets, and build → sign → submit. Frontends import the
// package root instead and use a CIP-30 wallet.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

/**
 * How this project reaches the chain, driven by the shared ../.env (the
 * cardano-init connection seam):
 *
 *   • INDEXER_URL set      → a local devnet (Yaci DevKit's Blockfrost-style API)
 *   • DEMETER_API_KEY set  → Demeter's Blockfrost-compatible API (recommended)
 *   • neither              → Koios, the public fallback (no key needed); with
 *                            KOIOS_API_KEY set, its token goes along as a Bearer
 *                            header for Koios's higher rate limits
 */
export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; url: string }
  | { kind: "koios"; network: Network; token?: string };

export type ChainProvider = IFetcher & ISubmitter;

export type YadaEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
  /** Mnemonic of the test wallet: account 0 is the owner, account 1 the agent. */
  mnemonic: string[];
  /** Where Yada's fee goes; defaults to the owner (a self-hosted Yada). */
  treasury?: string;
};

export type EnvResult = { ok: true; env: YadaEnv } | { ok: false; missing: string[] };

/**
 * Read the configuration. `requireMnemonic: false` is for servers that only
 * read the chain and build transactions for others to sign (no keys of their
 * own); `mnemonic` is then empty when MNEMONIC is unset.
 */
export function loadEnv(
  envFiles = ["../.env", ".env.local", ".env"],
  opts: { requireMnemonic?: boolean } = {},
): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }
  const network = (process.env.CARDANO_NETWORK ?? "preprod") as Network;
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
  const demeterKey = (process.env.DEMETER_API_KEY ?? "").trim();
  const koiosKey = (process.env.KOIOS_API_KEY ?? "").trim();
  const mnemonic = (process.env.MNEMONIC ?? "").trim();
  const missing: string[] = [];
  if (!(network in NETWORK_IDS)) missing.push("CARDANO_NETWORK (preview|preprod|mainnet)");
  if (!mnemonic && opts.requireMnemonic !== false) missing.push("MNEMONIC");
  if (missing.length > 0) return { ok: false, missing };

  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else if (demeterKey) {
    provider = { kind: "blockfrost", url: demeterUrl(network, demeterKey) };
  } else {
    provider = { kind: "koios", network, token: koiosKey || undefined };
  }
  return {
    ok: true,
    env: {
      network,
      networkId: NETWORK_IDS[network],
      provider,
      mnemonic: mnemonic ? mnemonic.split(/\s+/) : [],
      treasury: (process.env.YADA_TREASURY ?? "").trim() || undefined,
    },
  };
}

export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    return config.adminUrl ? new YaciProvider(config.url, config.adminUrl) : new YaciProvider(config.url);
  }
  if (config.kind === "blockfrost") return new BlockfrostProvider(config.url);
  const koiosNetwork = config.network === "mainnet" ? "api" : config.network;
  return config.token ? new KoiosProvider(koiosNetwork, config.token) : new KoiosProvider(koiosNetwork);
}

/**
 * The network to build for: a public network by name, or a devnet described
 * by its own slot clock (it restarts with a new genesis).
 */
export async function resolveNetwork(env: YadaEnv, provider: ChainProvider): Promise<NetworkInput> {
  if (!(provider instanceof YaciProvider)) return env.network;
  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // Yaci Store serves no genesis: keep 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet returned no latest block to derive its slot timing");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

/** A mnemonic-backed wallet on `accountIndex` (0 = owner, 1 = agent). */
export async function mnemonicWallet(
  env: YadaEnv,
  provider: ChainProvider,
  accountIndex: number,
  accountType: "payment" | "stake" = "payment",
): Promise<MeshWallet> {
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    accountIndex,
    accountType,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();
  return wallet;
}

export async function walletInfo(wallet: MeshWallet) {
  const address = await wallet.getChangeAddress();
  const d = deserializeAddress(address);
  return { address, keyHash: d.pubKeyHash, stakeKeyHash: d.stakeCredentialHash };
}

/** Build `parts` paid by `payer`, sign with `signers` (the payer first), submit. */
export async function buildSignSubmit(
  network: NetworkInput,
  provider: ChainProvider,
  parts: PartEntry[],
  payer: MeshWallet,
  signers: MeshWallet[] = [payer],
): Promise<string> {
  const builder = new TxBuilder({ network, provider });
  const changeAddress = await payer.getChangeAddress();
  // Read the payer's UTxOs from the provider, not the wallet's 10 s cache, so
  // a transaction built right after another never spends its inputs again.
  const utxos = await provider.fetchAddressUTxOs(changeAddress);
  const { tx } = await builder.build(parts, { payer: { changeAddress, utxos } });
  let signed = tx;
  for (const signer of signers) signed = await signer.signTx(signed, signers.length > 1);
  const hash = await provider.submitTx(signed);
  await confirmed(provider, hash);
  return hash;
}

/** Wait until the indexer has `txHash` (so its inputs read as spent). */
export async function confirmed(provider: ChainProvider, txHash: string, tries = 120): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      const utxos = await provider.fetchUTxOs(txHash);
      if (utxos.length > 0) return;
    } catch {
      // not indexed yet
    }
    await wait(2000);
  }
  throw new Error(`Transaction ${txHash} was not confirmed in time`);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait until `txHash` has an output at `address` (seen by the indexer). */
export async function outputAt(
  provider: ChainProvider,
  txHash: string,
  address: string,
  tries = 90,
): Promise<UTxO> {
  for (let i = 0; i < tries; i++) {
    try {
      const utxos = await provider.fetchUTxOs(txHash);
      const found = utxos.find((u) => u.output.address === address);
      if (found) return found;
    } catch {
      // not indexed yet
    }
    await wait(2000);
  }
  throw new Error(`No output at ${address} from ${txHash}`);
}

/** The wallet's NFT-bearing UTxO. */
export async function findWalletUtxo(provider: ChainProvider, address: string, nft: string): Promise<UTxO> {
  const utxos = await provider.fetchAddressUTxOs(address);
  const found = utxos.find((u) => u.output.amount.some((a) => a.unit === nft));
  if (!found) throw new Error(`No wallet UTxO holding ${nft} at ${address}`);
  return found;
}

/** The live pool UTxO for `ref`, with its parsed datum. */
export async function fetchPool(
  provider: ChainProvider,
  ref: PoolRef,
  poolPolicy: string,
): Promise<{ utxo: UTxO; pool: Pool }> {
  const utxos = await provider.fetchAddressUTxOs(ref.address);
  // Several pools can hold this LP token: its own pool, and any pool that
  // trades the LP token itself. Take the one whose pair is ADA and ref.token.
  const candidates = utxos.filter(
    (u) =>
      u.output.plutusData &&
      u.output.amount.some((a) => a.unit === poolPolicy + POOL_NFT_NAME) &&
      u.output.amount.some((a) => a.unit === poolPolicy + ref.lpName),
  );
  const ada: MinswapAsset = { policy: "", name: "" };
  for (const utxo of candidates) {
    const pool = parsePoolDatum(await datumJson(provider, utxo));
    const pair = [pool.assetA, pool.assetB];
    if (pair.some((x) => sameAsset(x, ada)) && pair.some((x) => sameAsset(x, ref.token))) return { utxo, pool };
  }
  throw new Error(`Pool not found: no ADA/${ref.symbol} pool with this LP token`);
}

/** Decode a UTxO's inline datum to JSON Plutus data. */
async function datumJson(_provider: ChainProvider, utxo: UTxO): Promise<JsonData> {
  const { deserializeDatum } = await import("@meshsdk/core");
  return toJsonData(deserializeDatum(utxo.output.plutusData!));
}

// Mesh decodes datums to its own JSON-like form; normalise it to the
// indexer JSON shape `parsePoolDatum` reads.
function toJsonData(v: any): JsonData {
  if (v && typeof v === "object") {
    if ("constructor" in v && "fields" in v) {
      return { constructor: Number(v.constructor), fields: v.fields.map(toJsonData) };
    }
    if ("int" in v) return { int: String(v.int) };
    if ("bytes" in v) return { bytes: v.bytes };
    if ("list" in v) return { list: v.list.map(toJsonData) };
    if ("map" in v) return { map: v.map.map((e: any) => ({ k: toJsonData(e.k), v: toJsonData(e.v) })) };
  }
  throw new Error("Unreadable datum");
}

/** On a devnet, fund `address` from the faucet. No-op elsewhere. */
export async function topupOnDevnet(provider: ChainProvider, address: string, ada: string): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
