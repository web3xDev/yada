import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import type { MeshWallet, NetworkInput } from "@meshsdk/core";
import {
  ADA_TUSDM_PREPROD,
  delegateParts,
  MINSWAP_PREPROD,
  minimumReceive,
  quote,
  swapAdaParts,
  yadaFee,
  type YadaWalletDescriptor,
  yadaScripts,
} from "yada-off-chain";
import {
  buildSignSubmit,
  type ChainProvider,
  createProvider,
  fetchPool,
  findWalletUtxo,
  loadEnv,
  mnemonicWallet,
  outputAt,
  resolveNetwork,
  walletInfo,
  type YadaEnv,
} from "yada-off-chain/node";

import { type Network, stakeStatus } from "./data.js";

// The demo deployment: one Yada wallet on preprod (created by the off-chain
// `setup` command), whose owner and agent keys come from MNEMONIC. In the
// product each user owns their wallet and signs owner actions in their own
// browser wallet; here the server signs for the demo owner so anyone can try
// it without one.

type Deployment = {
  descriptor: YadaWalletDescriptor;
  addresses: Record<string, string>;
  scriptHashes: Record<string, string>;
  transactions: Record<string, string>;
};

const parse = (s: string) =>
  JSON.parse(s, (_k, x) => (typeof x === "string" && /^-?\d+n$/.test(x) ? BigInt(x.slice(0, -1)) : x));

export type Chain = {
  env: YadaEnv;
  provider: ChainProvider;
  network: NetworkInput;
  owner: MeshWallet;
  ownerStake: MeshWallet;
  agent: MeshWallet;
  deployment: Deployment;
};

let chain: Promise<Chain> | null = null;

/** Connect once; null when MNEMONIC or the deployment is missing. */
export function getChain(): Promise<Chain> | null {
  if (chain) return chain;
  const env = loadEnv(["../.env", ".env.local", ".env", "../off-chain/.env.local"]);
  if (!env.ok) return null;
  const file =
    process.env.YADA_DEPLOYMENT ?? resolve("..", "off-chain", "deployments", `${env.env.network}.json`);
  if (!existsSync(file)) return null;
  const deployment = parse(readFileSync(file, "utf-8")) as Deployment;
  chain = (async () => {
    const provider = createProvider(env.env.provider);
    const network = await resolveNetwork(env.env, provider);
    return {
      env: env.env,
      provider,
      network,
      owner: await mnemonicWallet(env.env, provider, 0),
      ownerStake: await mnemonicWallet(env.env, provider, 0, "stake"),
      agent: await mnemonicWallet(env.env, provider, 1),
      deployment,
    };
  })();
  chain.catch(() => {
    chain = null;
  });
  return chain;
}

export const txLink = (network: string, hash: string) =>
  network === "mainnet"
    ? `https://cardanoscan.io/transaction/${hash}`
    : `https://${network}.cardanoscan.io/transaction/${hash}`;

function lovelace(amount: { unit: string; quantity: string }[]): bigint {
  return BigInt(amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
}

export type Balances = {
  network: string;
  yadaWallet: { address: string; ada: number; perTxLimitAda: number };
  owner: { address: string; ada: number; tokens: { symbol: string; amount: number }[] };
  staking: { delegatedTo: string | null; rewardsAda: number };
};

export async function balances(c: Chain): Promise<Balances> {
  const s = yadaScripts(c.deployment.descriptor);
  const walletUtxo = await findWalletUtxo(c.provider, s.walletAddress, s.walletNft);
  const ownerInfo = await walletInfo(c.owner);
  const ownerUtxos = await c.provider.fetchAddressUTxOs(ownerInfo.address);
  const token = ADA_TUSDM_PREPROD.token.policy + ADA_TUSDM_PREPROD.token.name;
  let ownerAda = 0n;
  let usdm = 0n;
  for (const u of ownerUtxos) {
    ownerAda += lovelace(u.output.amount);
    usdm += BigInt(u.output.amount.find((a) => a.unit === token)?.quantity ?? "0");
  }
  const reward = (await c.ownerStake.getRewardAddresses())[0];
  const stake = await stakeStatus(c.env.network as Network, reward).catch(() => null);
  return {
    network: c.env.network,
    yadaWallet: {
      address: s.walletAddress,
      ada: Number(lovelace(walletUtxo.output.amount)) / 1e6,
      perTxLimitAda: Number(c.deployment.descriptor.spendLimit) / 1e6,
    },
    owner: {
      address: ownerInfo.address,
      ada: Number(ownerAda) / 1e6,
      tokens: [{ symbol: ADA_TUSDM_PREPROD.symbol, amount: Number(usdm) / 1e6 }],
    },
    staking: { delegatedTo: stake?.poolId ?? null, rewardsAda: stake?.rewardsAda ?? 0 },
  };
}

// ---------------------------------------------------------------- proposals

/** An action Yada has prepared and the person must confirm. */
export type Proposal =
  | {
      id: string;
      kind: "swap";
      adaIn: number;
      symbol: string;
      quote: number;
      minimum: number;
      feeAda: number;
      createdAt: number;
    }
  | {
      id: string;
      kind: "stake";
      poolId: string;
      ticker: string | null;
      needsRegistration: boolean;
      createdAt: number;
    };

const proposals = new Map<string, Proposal>();
const PROPOSAL_TTL_MS = 5 * 60_000;

function remember(p: Proposal): Proposal {
  for (const [id, old] of proposals) {
    if (Date.now() - old.createdAt > PROPOSAL_TTL_MS) proposals.delete(id);
  }
  proposals.set(p.id, p);
  return p;
}

export async function proposeSwap(c: Chain, adaIn: number): Promise<Proposal> {
  if (!(adaIn >= 1)) throw new Error("Swap at least 1 ADA.");
  const limit = Number(c.deployment.descriptor.spendLimit) / 1e6 - 4.5;
  if (adaIn > limit) throw new Error(`This wallet's on-chain limit allows at most ${limit} ADA per swap.`);
  const { pool } = await fetchPool(c.provider, ADA_TUSDM_PREPROD, MINSWAP_PREPROD.poolPolicy);
  const amountIn = BigInt(Math.round(adaIn * 1e6));
  const quoted = quote(pool, "AToB", amountIn);
  return remember({
    id: randomUUID(),
    kind: "swap",
    adaIn,
    symbol: ADA_TUSDM_PREPROD.symbol,
    quote: Number(quoted) / 1e6,
    minimum: Number(minimumReceive(quoted, c.deployment.descriptor.guard.maxSlippageBps)) / 1e6,
    feeAda: Number(yadaFee(amountIn, c.deployment.descriptor.guard.maxFeeBps)) / 1e6,
    createdAt: Date.now(),
  });
}

export async function proposeStake(c: Chain, poolId: string, ticker: string | null): Promise<Proposal> {
  if (!/^pool1[0-9a-z]{50,}$/.test(poolId)) throw new Error("Not a pool id.");
  const reward = (await c.ownerStake.getRewardAddresses())[0];
  const status = await stakeStatus(c.env.network as Network, reward);
  return remember({
    id: randomUUID(),
    kind: "stake",
    poolId,
    ticker,
    needsRegistration: !status.registered,
    createdAt: Date.now(),
  });
}

export function getProposal(id: string): Proposal | undefined {
  return proposals.get(id);
}

let busy = false;

/** Carry out a confirmed proposal. One at a time: the demo wallet is shared. */
export async function execute(c: Chain, id: string): Promise<{ txHash: string; link: string }> {
  const p = proposals.get(id);
  if (!p || Date.now() - p.createdAt > PROPOSAL_TTL_MS) throw new Error("This offer expired. Ask again.");
  if (busy) throw new Error("Yada is finishing another transaction. Try again in a minute.");
  busy = true;
  proposals.delete(id);
  try {
    let hash: string;
    if (p.kind === "swap") {
      const d = c.deployment.descriptor;
      const s = yadaScripts(d);
      const walletUtxo = await findWalletUtxo(c.provider, s.walletAddress, s.walletNft);
      const settingsUtxo = await outputAt(c.provider, c.deployment.transactions.settings, s.settingsAddress);
      const { utxo: poolUtxo, pool } = await fetchPool(c.provider, ADA_TUSDM_PREPROD, MINSWAP_PREPROD.poolPolicy);
      const plan = swapAdaParts(d, {
        walletUtxo,
        settingsUtxo,
        minswap: MINSWAP_PREPROD,
        poolUtxo,
        pool,
        lpName: ADA_TUSDM_PREPROD.lpName,
        amountIn: BigInt(Math.round(p.adaIn * 1e6)),
      });
      // The agent key signs; the Yada guard checks it all on-chain.
      hash = await buildSignSubmit(c.network, c.provider, plan.parts, c.agent);
    } else {
      const reward = (await c.ownerStake.getRewardAddresses())[0];
      // The owner signs (payment + stake key): delegation never moves funds.
      hash = await buildSignSubmit(
        c.network,
        c.provider,
        delegateParts(reward, p.poolId, !p.needsRegistration),
        c.owner,
        [c.owner, c.ownerStake],
      );
    }
    return { txHash: hash, link: txLink(c.env.network, hash) };
  } finally {
    busy = false;
  }
}
