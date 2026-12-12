import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import { type MeshWallet, type NetworkInput, type PartEntry, TxBuilder, type UTxO } from "@meshsdk/core";
import {
  ADA,
  delegateParts,
  directionFor,
  MINSWAP_PREPROD,
  minimumReceive,
  quote,
  SWAP_POOLS_PREPROD,
  SWAP_SYMBOLS,
  swapAdaParts,
  swapPool,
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
  resolveNetwork,
  walletInfo,
  type YadaEnv,
} from "yada-off-chain/node";

import { type Network, stakeStatus } from "./data";
import { UserError } from "./errors";

// Two ways to use Yada:
//
//   • wallet mode (the product): the person connects their own browser wallet
//     (Eternl, Lace…). Their Yada wallet's owner AND only member is their own
//     key, so every move needs their signature. The server only prepares
//     unsigned transactions; it holds no key of theirs.
//   • demo mode: one shared Yada wallet on preprod (created by the off-chain
//     `setup` command) whose keys come from MNEMONIC; the server signs, so
//     anyone can try Yada without a wallet. Only when MNEMONIC is set.

type Deployment = {
  descriptor: YadaWalletDescriptor;
  addresses: Record<string, string>;
  scriptHashes: Record<string, string>;
  transactions: Record<string, string>;
};

export const parseJson = (s: string) =>
  JSON.parse(s, (_k, x) => (typeof x === "string" && /^-?\d+n$/.test(x) ? BigInt(x.slice(0, -1)) : x));
export const toJson = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `${x}n` : x));

/** Whose money a request is about. */
export type User = {
  kind: "demo" | "wallet";
  /** Bech32 address that owns the Yada wallet and receives every swap. */
  owner: string;
  /** Stake address, if the wallet has one. */
  reward: string | null;
  /** Where the person's coins are (their wallet's used addresses). */
  addresses: string[];
  /** Their Yada wallet, once set up. */
  descriptor: YadaWalletDescriptor | null;
};

export type Demo = { owner: MeshWallet; ownerStake: MeshWallet; agent: MeshWallet; user: User };

export type Chain = {
  env: YadaEnv;
  provider: ChainProvider;
  network: NetworkInput;
  /** The shared demo wallet, when this server has MNEMONIC and a deployment. */
  demo: Demo | null;
  /** Where Yada's fees go (YADA_TREASURY, else the demo deployment's). */
  treasury: string | null;
};

/** A chain connection plus the person it acts for. */
export type Session = Chain & { user: User };

let chain: Promise<Chain> | null = null;

/** Connect once; null only when the network setting is invalid. */
export function getChain(): Promise<Chain> | null {
  if (chain) return chain;
  const loaded = loadEnv(["../.env", ".env.local", ".env", "../off-chain/.env.local"], { requireMnemonic: false });
  if (!loaded.ok) return null;
  const env = loaded.env;
  const file = process.env.YADA_DEPLOYMENT ?? resolve("..", "off-chain", "deployments", `${env.network}.json`);
  const deployment = existsSync(/*turbopackIgnore: true*/ file) ? (parseJson(readFileSync(/*turbopackIgnore: true*/ file, "utf-8")) as Deployment) : null;
  chain = (async () => {
    const provider = createProvider(env.provider);
    const network = await resolveNetwork(env, provider);
    let demo: Demo | null = null;
    if (env.mnemonic.length > 0 && deployment) {
      const owner = await mnemonicWallet(env, provider, 0);
      const ownerStake = await mnemonicWallet(env, provider, 0, "stake");
      const agent = await mnemonicWallet(env, provider, 1);
      const address = (await walletInfo(owner)).address;
      demo = {
        owner,
        ownerStake,
        agent,
        user: {
          kind: "demo",
          owner: address,
          reward: (await ownerStake.getRewardAddresses())[0] ?? null,
          addresses: [address],
          descriptor: deployment.descriptor,
        },
      };
    }
    return {
      env,
      provider,
      network,
      demo,
      treasury: env.treasury ?? deployment?.descriptor.guard.treasury ?? null,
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

/** The person's coins, across their addresses. */
export async function userUtxos(s: Session): Promise<UTxO[]> {
  const lists = await Promise.all(s.user.addresses.map((a) => s.provider.fetchAddressUTxOs(a).catch(() => [])));
  const seen = new Set<string>();
  return lists.flat().filter((u) => {
    const key = `${u.input.txHash}#${u.input.outputIndex}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The Yada wallet's UTxO, or null when it is not on-chain (yet). */
export async function yadaWalletUtxo(s: Session, d: YadaWalletDescriptor): Promise<UTxO | null> {
  const sc = yadaScripts(d);
  return findWalletUtxo(s.provider, sc.walletAddress, sc.walletNft).catch(() => null);
}

/** The settings UTxO a wallet spend reads, or null when not on-chain (yet). */
export async function settingsUtxo(s: Session, d: YadaWalletDescriptor): Promise<UTxO | null> {
  const sc = yadaScripts(d);
  const nft = d.wallet.settingsPolicy + d.wallet.settingsTokenName;
  return findWalletUtxo(s.provider, sc.settingsAddress, nft).catch(() => null);
}

export type Balances = {
  network: string;
  yadaWallet: { address: string; ada: number; perTxLimitAda: number } | null;
  owner: { address: string; ada: number; tokens: { symbol: string; amount: number }[] };
  staking: { delegatedTo: string | null; rewardsAda: number };
};

export async function balances(s: Session): Promise<Balances> {
  const d = s.user.descriptor;
  const walletUtxo = d ? await yadaWalletUtxo(s, d) : null;
  let ownerAda = 0n;
  const held = SWAP_POOLS_PREPROD.map(() => 0n);
  for (const u of await userUtxos(s)) {
    ownerAda += lovelace(u.output.amount);
    SWAP_POOLS_PREPROD.forEach((ref, i) => {
      const unit = ref.token.policy + ref.token.name;
      held[i] += BigInt(u.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
    });
  }
  const stake = s.user.reward
    ? await stakeStatus(s.env.network as Network, s.user.reward).catch(() => null)
    : null;
  return {
    network: s.env.network,
    yadaWallet:
      d && walletUtxo
        ? {
            address: walletUtxo.output.address,
            ada: Number(lovelace(walletUtxo.output.amount)) / 1e6,
            perTxLimitAda: Number(d.spendLimit) / 1e6,
          }
        : null,
    owner: {
      address: s.user.owner,
      ada: Number(ownerAda) / 1e6,
      tokens: SWAP_POOLS_PREPROD.map((ref, i) => ({ symbol: ref.symbol, amount: Number(held[i]) / 1e6 })),
    },
    staking: { delegatedTo: stake?.poolId ?? null, rewardsAda: stake?.rewardsAda ?? 0 },
  };
}

// ---------------------------------------------------------------- proposals

type ProposalBase = { id: string; createdAt: number; mode: User["kind"]; owner: string };

/** An action Yada has prepared and the person must confirm. */
export type Proposal =
  | (ProposalBase & {
      kind: "swap";
      adaIn: number;
      symbol: string;
      quote: number;
      minimum: number;
    })
  | (ProposalBase & {
      kind: "stake";
      poolId: string;
      ticker: string | null;
      needsRegistration: boolean;
    });

const proposals = new Map<string, Proposal>();
const PROPOSAL_TTL_MS = 5 * 60_000;

function remember(p: Proposal): Proposal {
  for (const [id, old] of proposals) {
    if (Date.now() - old.createdAt > PROPOSAL_TTL_MS) proposals.delete(id);
  }
  proposals.set(p.id, p);
  return p;
}

const NO_WALLET = "You don't have a Yada wallet yet. Set one up with the button at the top, then add some ADA.";

/** Prepare a swap of `adaIn` ADA from the Yada wallet to `token` (tUSDM by default). */
export async function proposeSwap(s: Session, adaIn: number, token?: string | null): Promise<Proposal> {
  const d = s.user.descriptor;
  if (!d) throw new UserError(NO_WALLET);
  const ref = swapPool(token);
  if (!ref) throw new UserError(`Yada swaps ADA to ${SWAP_SYMBOLS.join(" or ")} only.`);
  if (!(adaIn >= 1)) throw new UserError("Swap at least 1 ADA.");
  const limit = Number(d.spendLimit) / 1e6 - 4.5;
  if (adaIn > limit) throw new UserError(`This wallet's on-chain limit allows at most ${limit} ADA per swap.`);
  const { pool } = await fetchPool(s.provider, ref, MINSWAP_PREPROD.poolPolicy);
  const amountIn = BigInt(Math.round(adaIn * 1e6));
  const quoted = quote(pool, directionFor(pool, ADA), amountIn);
  return remember({
    id: randomUUID(),
    kind: "swap",
    mode: s.user.kind,
    owner: s.user.owner,
    adaIn,
    symbol: ref.symbol,
    quote: Number(quoted) / 1e6,
    minimum: Number(minimumReceive(quoted, d.guard.maxSlippageBps)) / 1e6,
    createdAt: Date.now(),
  });
}

export async function proposeStake(s: Session, poolId: string, ticker: string | null): Promise<Proposal> {
  if (!/^pool1[0-9a-z]{50,}$/.test(poolId)) throw new UserError("Not a pool id.");
  if (!s.user.reward) throw new UserError("Your wallet has no staking address, so it can't stake.");
  const status = await stakeStatus(s.env.network as Network, s.user.reward);
  return remember({
    id: randomUUID(),
    kind: "stake",
    mode: s.user.kind,
    owner: s.user.owner,
    poolId,
    ticker,
    needsRegistration: !status.registered,
    createdAt: Date.now(),
  });
}

export function getProposal(id: string): Proposal | undefined {
  return proposals.get(id);
}

function takeProposal(id: string, mode: User["kind"], owner: string): Proposal {
  const p = proposals.get(id);
  if (!p || Date.now() - p.createdAt > PROPOSAL_TTL_MS) throw new UserError("This offer expired. Ask again.");
  if (p.mode !== mode || p.owner !== owner) throw new UserError("This offer was made for another wallet. Ask again.");
  proposals.delete(id);
  return p;
}

/** The transaction parts of a swap or stake proposal for `s.user`. */
async function proposalParts(s: Session, p: Proposal): Promise<PartEntry[]> {
  if (p.kind === "stake") {
    // Delegation from the person's own wallet: their ADA never moves.
    return delegateParts(s.user.reward!, p.poolId, !p.needsRegistration);
  }
  const d = s.user.descriptor;
  if (!d) throw new UserError(NO_WALLET);
  const walletUtxo = await yadaWalletUtxo(s, d);
  const settings = await settingsUtxo(s, d);
  if (!walletUtxo || !settings) throw new UserError("Your Yada wallet isn't on-chain yet. Wait a minute and try again.");
  const ref = swapPool(p.symbol);
  if (!ref) throw new UserError("This offer is for a token Yada no longer swaps. Ask again.");
  const { utxo: poolUtxo, pool } = await fetchPool(s.provider, ref, MINSWAP_PREPROD.poolPolicy);
  return swapAdaParts(d, {
    walletUtxo,
    settingsUtxo: settings,
    minswap: MINSWAP_PREPROD,
    poolUtxo,
    pool,
    lpName: ref.lpName,
    amountIn: BigInt(Math.round(p.adaIn * 1e6)),
    // Yada charges no swap fee: no treasury output, whose ~1 ADA minimum would
    // cost far more than a 0.3% fee on a swap of at most ~45 ADA. The guard
    // still caps any future fee at max_fee_bps on-chain.
    chargeFee: false,
  }).parts;
}

/** Build `parts`, paid by the person, unsigned (their wallet signs). */
export async function buildForUser(s: Session, parts: PartEntry[]): Promise<string> {
  const utxos = await userUtxos(s);
  if (utxos.length === 0) throw new UserError("Your wallet is empty. Get test ADA from the preprod faucet first.");
  const builder = new TxBuilder({ network: s.network, provider: s.provider });
  const { tx } = await builder.build(parts, { payer: { changeAddress: s.user.owner, utxos } });
  return tx;
}

/** Wallet mode: the unsigned transaction for a confirmed proposal. */
export async function proposalTx(s: Session, id: string): Promise<string> {
  const p = takeProposal(id, "wallet", s.user.owner);
  return buildForUser(s, await proposalParts(s, p));
}

let busy = false;

/** Demo mode: carry out a confirmed proposal. One at a time: the demo wallet is shared. */
export async function execute(c: Chain, id: string): Promise<{ txHash: string; link: string }> {
  const demo = c.demo;
  if (!demo) throw new UserError("This server has no demo wallet. Connect your own wallet instead.", 503);
  if (busy) throw new UserError("Yada is finishing another transaction. Try again in a minute.", 409);
  const p = takeProposal(id, "demo", demo.user.owner);
  busy = true;
  try {
    const s: Session = { ...c, user: demo.user };
    const parts = await proposalParts(s, p);
    // Swap: the agent key signs, the Yada guard checks it all on-chain.
    // Stake: the owner signs (payment + stake key).
    const hash =
      p.kind === "swap"
        ? await buildSignSubmit(c.network, c.provider, parts, demo.agent)
        : await buildSignSubmit(c.network, c.provider, parts, demo.owner, [demo.owner, demo.ownerStake]);
    return { txHash: hash, link: txLink(c.env.network, hash) };
  } finally {
    busy = false;
  }
}
