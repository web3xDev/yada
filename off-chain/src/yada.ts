import {
  type Asset,
  deserializeAddress,
  guard,
  output,
  type PartEntry,
  type PlutusScript,
  referenceInput,
  resolveScriptHash,
  spend,
  type TxInput,
  type UTxO,
} from "@meshsdk/core";
import {
  type Credential,
  invokeWithdrawalScript,
  launchParts,
  lovelaceSpendingLimitScript,
  SETTINGS_TOKEN_NAME,
  type SettingsParams,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  walletConfigToData,
  walletDatumToData,
  walletDepositParts,
  walletUpdatePermissionsParts,
  type WalletDatum,
  walletMintParts,
  type WalletParams,
  walletSpendRedeemer,
} from "@contracts-library/meshjs";

import { type GuardConfig, scriptHash, yadaGuardScript } from "./guard.js";
import {
  directionFor,
  type MinswapAsset,
  type MinswapDeployment,
  minimumReceive,
  orderDatum,
  type Pool,
  quote,
  yadaFee,
} from "./minswap.js";

// A Yada wallet is a contracts-library smart wallet with one member, guarded
// by two spender scripts. The member is whoever signs spends: Yada's agent
// key (Yada acts on its own), or the owner's own key (the owner signs every
// move in their browser wallet, which is how the public app sets it up). The
// guard is the same either way:
//
//   • yada_guard (ours): funds may only go to the owner, to fair Minswap
//     orders that pay the owner, or to the treasury within the fee cap;
//   • lovelace_spending_limit (contracts-library): at most `spendLimit`
//     lovelace may leave the wallet per transaction.
//
// Everything here returns transaction *parts* (Mesh v2 TxBuilder input): the
// caller chooses the payer, builds, signs and submits. Nothing touches the
// network, so it runs the same in a browser, a server or a test.

/** "YADA" in hex: the asset name of every Yada wallet's NFT. */
export const WALLET_TOKEN_NAME = "59414441";

/** Everything needed to rebuild a Yada wallet's scripts. Safe to publish. */
export type YadaWalletDescriptor = {
  networkId: 0 | 1;
  /** The settings (M-of-N config) the wallet reads: 1-of-1, the agent key. */
  settings: SettingsParams;
  wallet: WalletParams;
  /** Owner, treasury and Minswap parameters of the guard. */
  guard: GuardConfig;
  /** Per-transaction outflow cap, in lovelace. */
  spendLimit: bigint;
  /**
   * Payment key hash of the wallet's only member, the key that signs spends:
   * Yada's agent key, or the owner's own key when the owner signs every move.
   */
  agentKeyHash: string;
};

export type YadaPlanInput = {
  networkId: 0 | 1;
  /** Bech32 address of the owner (admin of the wallet, receives every swap). */
  owner: string;
  agentKeyHash: string;
  treasury: string;
  minswap: MinswapDeployment;
  /** An owner UTxO the settings launch will spend (makes its NFT unique). */
  settingsSeed: TxInput;
  /** A different owner UTxO the wallet mint will spend. */
  walletSeed: TxInput;
  spendLimit?: bigint;
  maxFeeBps?: bigint;
  maxSlippageBps?: bigint;
};

function keyCredential(address: string): Credential {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`Not a key address: ${address}`);
  return { kind: "key", hash: pubKeyHash };
}

/** Describe a new Yada wallet. Pure: nothing is built or sent. */
export function planYadaWallet(p: YadaPlanInput): YadaWalletDescriptor {
  const ownerKey = keyCredential(p.owner);
  const settings: SettingsParams = {
    seedUtxo: p.settingsSeed,
    proposeAuth: ownerKey,
    applyAuth: ownerKey,
    applyDelay: 60_000,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
  const settingsCode = settingsScript(settings);
  return {
    networkId: p.networkId,
    settings,
    wallet: {
      seedUtxo: p.walletSeed,
      settingsPolicy: resolveScriptHash(settingsCode.code, settingsCode.version),
      settingsTokenName: SETTINGS_TOKEN_NAME,
      walletTokenName: WALLET_TOKEN_NAME,
      admin: ownerKey,
    },
    guard: {
      owner: p.owner,
      orderScript: p.minswap.orderScript,
      poolScript: p.minswap.poolScript,
      poolPolicy: p.minswap.poolPolicy,
      treasury: p.treasury,
      maxFeeBps: p.maxFeeBps ?? 30n,
      maxSlippageBps: p.maxSlippageBps ?? 100n,
      maxBatcherFee: p.minswap.batcherFee,
    },
    spendLimit: p.spendLimit ?? 50_000_000n,
    agentKeyHash: p.agentKeyHash,
  };
}

export type YadaScripts = {
  settings: PlutusScript;
  settingsAddress: string;
  wallet: PlutusScript;
  walletHash: string;
  walletAddress: string;
  /** Asset unit of the wallet NFT. */
  walletNft: string;
  guard: PlutusScript;
  guardHash: string;
  limit: PlutusScript;
  limitHash: string;
  /** The wallet datum: both spender scripts, stateless (`0`). */
  datum: WalletDatum;
};

export function yadaScripts(d: YadaWalletDescriptor, guardCode?: string): YadaScripts {
  const settings = settingsScript(d.settings);
  const wallet = smartWalletScript(d.wallet);
  const walletHash = scriptHash(wallet);
  const walletCredential: Credential = { kind: "script", hash: walletHash };
  const guard = yadaGuardScript(
    {
      wallet: walletCredential,
      walletTokenName: d.wallet.walletTokenName,
      config: d.guard,
    },
    guardCode,
  );
  const limit = lovelaceSpendingLimitScript({
    wallet: walletCredential,
    walletTokenName: d.wallet.walletTokenName,
    bound: Number(d.spendLimit),
  });
  const guardHash = scriptHash(guard);
  const limitHash = scriptHash(limit);
  return {
    settings,
    settingsAddress: settingsScriptAddress(settings, d.networkId),
    wallet,
    walletHash,
    walletAddress: smartWalletScriptAddress(wallet, d.networkId),
    walletNft: walletHash + d.wallet.walletTokenName,
    guard,
    guardHash,
    limit,
    limitHash,
    datum: {
      spenders: [
        { scriptHash: guardHash, data: 0 },
        { scriptHash: limitHash, data: 0 },
      ],
      depositors: [],
    },
  };
}

/** Step 1 (owner signs): launch the 1-of-1 settings naming the agent key. */
export function launchSettingsParts(
  d: YadaWalletDescriptor,
  settingsSeed: UTxO,
): PartEntry[] {
  const s = yadaScripts(d);
  return launchParts({
    script: s.settings,
    seedUtxo: settingsSeed,
    datum: {
      current: walletConfigToData({ members: [d.agentKeyHash], threshold: 1 }),
      next: null,
      nextApply: null,
    },
    applyAuth: d.settings.applyAuth,
    networkId: d.networkId,
  });
}

/** Step 2 (owner signs): mint the wallet NFT and register both spenders. */
export function mintWalletParts(
  d: YadaWalletDescriptor,
  walletSeed: UTxO,
  guardCode?: string,
): PartEntry[] {
  const s = yadaScripts(d, guardCode);
  return walletMintParts({
    script: s.wallet,
    walletTokenName: d.wallet.walletTokenName,
    seedUtxo: walletSeed,
    datum: s.datum,
    admin: d.wallet.admin,
    registerScripts: [s.guard, s.limit],
    networkId: d.networkId,
  });
}

/**
 * Owner signs: move the wallet to the guard in the current blueprint, in two
 * transactions (one carrying both guards and the wallet script is over the
 * size limit):
 *
 *   1. `add`: register the current guard and list it next to the old one,
 *      so both run on every spend in between;
 *   2. `remove` (on the wallet UTxO `add` produced): unregister the old guard
 *      and drop it, leaving the usual `[guard, spending limit]`.
 *
 * `oldGuardCode` is the unapplied `yada_guard` code the wallet was set up
 * with: its script must run to unregister.
 */
export function upgradeGuardSteps(d: YadaWalletDescriptor, oldGuardCode: string) {
  const s = yadaScripts(d);
  const old = yadaScripts(d, oldGuardCode);
  if (old.guardHash === s.guardHash) {
    throw new Error("The wallet already uses the current guard.");
  }
  const both: WalletDatum = {
    spenders: [...old.datum.spenders, { scriptHash: s.guardHash, data: 0 }],
    depositors: [],
  };
  return {
    oldGuardHash: old.guardHash,
    newGuardHash: s.guardHash,
    add: (walletUtxo: UTxO): PartEntry[] =>
      walletUpdatePermissionsParts({
        script: s.wallet,
        walletUtxo,
        newDatum: both,
        admin: d.wallet.admin,
        registerScripts: [s.guard],
      }),
    remove: (walletUtxo: UTxO): PartEntry[] =>
      walletUpdatePermissionsParts({
        script: s.wallet,
        walletUtxo,
        newDatum: s.datum,
        admin: d.wallet.admin,
        deregisterScripts: [old.guard],
      }),
  };
}

/** Add funds to the wallet (anyone may pay). */
export function depositParts(
  d: YadaWalletDescriptor,
  walletUtxo: UTxO,
  deposit: Asset[],
  guardCode?: string,
): PartEntry[] {
  const s = yadaScripts(d, guardCode);
  return walletDepositParts({ script: s.wallet, walletUtxo, datum: s.datum, deposit });
}

function maxBig(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

function lovelaceOf(utxo: UTxO): bigint {
  return BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
}

/** The wallet UTxO's value with `lovelace` taken out (the continuation). */
function minusLovelace(utxo: UTxO, lovelace: bigint): Asset[] {
  const left = lovelaceOf(utxo) - lovelace;
  if (left < 2_000_000n) {
    throw new Error("Not enough ADA in the wallet for this (it must keep 2 ADA)");
  }
  return utxo.output.amount.map((a) =>
    a.unit === "lovelace" ? { unit: "lovelace", quantity: left.toString() } : a,
  );
}

type SpendCommon = {
  walletUtxo: UTxO;
  settingsUtxo: UTxO;
};

/** The parts every agent spend shares: signer, both spenders, the wallet input. */
function agentSpendBase(d: YadaWalletDescriptor, s: YadaScripts, p: SpendCommon): PartEntry[] {
  return [
    guard.pubKey({ keyHash: d.agentKeyHash }),
    [s.guard, s.limit].map(invokeWithdrawalScript),
    spend.plutus({
      utxo: p.walletUtxo,
      script: s.wallet,
      redeemer: { data: walletSpendRedeemer() },
    }),
    referenceInput({ utxo: p.settingsUtxo }),
  ];
}

function continuation(s: YadaScripts, walletUtxo: UTxO, out: bigint) {
  return output({
    label: "wallet",
    address: walletUtxo.output.address,
    value: minusLovelace(walletUtxo, out),
    datum: { type: "inline", data: walletDatumToData(s.datum) },
  });
}

/** The agent sends ADA from the wallet back to the owner. */
export function sendToOwnerParts(
  d: YadaWalletDescriptor,
  p: SpendCommon & { lovelace: bigint },
): PartEntry[] {
  const s = yadaScripts(d);
  return [
    ...agentSpendBase(d, s, p),
    output({ address: d.guard.owner, value: [{ unit: "lovelace", quantity: p.lovelace.toString() }] }),
    continuation(s, p.walletUtxo, p.lovelace),
  ];
}

/**
 * The agent sends ADA from the wallet to any address. The guard rejects this
 * unless the address is the owner's: kept for tests and demos of the guard.
 */
export function sendAnywhereParts(
  d: YadaWalletDescriptor,
  p: SpendCommon & { address: string; lovelace: bigint },
): PartEntry[] {
  const s = yadaScripts(d);
  return [
    ...agentSpendBase(d, s, p),
    output({ address: p.address, value: [{ unit: "lovelace", quantity: p.lovelace.toString() }] }),
    continuation(s, p.walletUtxo, p.lovelace),
  ];
}

export type SwapPlan = {
  parts: PartEntry[];
  /** What the pool would pay now. */
  quoted: bigint;
  /** The minimum written into the order. */
  minimumReceive: bigint;
  /** Yada's fee taken from the wallet, in lovelace. */
  fee: bigint;
};

export type SwapInput = SpendCommon & {
  minswap: MinswapDeployment;
  /** The live pool UTxO, read as a reference input by the guard. */
  poolUtxo: UTxO;
  pool: Pool;
  /** LP token name of the pool. */
  lpName: string;
  /** ADA in, in lovelace (Yada swaps ADA to a token). */
  amountIn: bigint;
  slippageBps?: bigint;
  /** Lovelace the treasury output carries (the agent tops up past the fee). */
  treasuryOutput?: bigint;
  /**
   * Pay Yada's fee to the treasury (default true). The fee is below the
   * minimum an output must hold, so the payer tops the treasury output up to
   * 1 ADA: fine when Yada's agent pays, too dear when the owner pays.
   */
  chargeFee?: boolean;
};

/** The agent swaps ADA from the wallet to a token, paid to the owner. */
export function swapAdaParts(d: YadaWalletDescriptor, p: SwapInput): SwapPlan {
  const s = yadaScripts(d);
  const ada: MinswapAsset = { policy: "", name: "" };
  const direction = directionFor(p.pool, ada);
  const quoted = quote(p.pool, direction, p.amountIn);
  const minimum = minimumReceive(quoted, p.slippageBps ?? d.guard.maxSlippageBps);
  const fee = p.chargeFee === false ? 0n : yadaFee(p.amountIn, d.guard.maxFeeBps);
  const owner = deserializeAddress(d.guard.owner);
  const datum = orderDatum({
    ownerKeyHash: owner.pubKeyHash,
    ownerStakeKeyHash: owner.stakeCredentialHash || undefined,
    lpName: p.lpName,
    poolPolicy: p.minswap.poolPolicy,
    direction,
    amountIn: p.amountIn,
    minimumReceive: minimum,
    batcherFee: p.minswap.batcherFee,
  });
  const orderLovelace = p.amountIn + p.minswap.batcherFee + p.minswap.orderDeposit;
  const parts: PartEntry[] = [
    ...agentSpendBase(d, s, p),
    referenceInput({ utxo: p.poolUtxo }),
    output({
      address: p.minswap.orderAddress,
      value: [{ unit: "lovelace", quantity: orderLovelace.toString() }],
      datum: { type: "inline", data: datum },
    }),
    fee > 0n &&
      output({
        address: d.guard.treasury,
        value: [
          {
            unit: "lovelace",
            quantity: maxBig(p.treasuryOutput ?? 1_000_000n, fee).toString(),
          },
        ],
      }),
    continuation(s, p.walletUtxo, orderLovelace + fee),
  ];
  return { parts, quoted, minimumReceive: minimum, fee };
}
