import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type Blueprint, guardCode, hasBundledBlueprint } from "./guard.js";
import { ADA_TUSDM_PREPROD, MINSWAP_PREPROD } from "./minswap.js";
import {
  buildSignSubmit,
  createProvider,
  fetchPool,
  findWalletUtxo,
  loadEnv,
  mnemonicWallet,
  outputAt,
  resolveNetwork,
  walletInfo,
  type YadaEnv,
} from "./node.js";
import {
  depositParts,
  launchSettingsParts,
  mintWalletParts,
  planYadaWallet,
  sendAnywhereParts,
  sendToOwnerParts,
  swapAdaParts,
  upgradeGuardSteps,
  type YadaWalletDescriptor,
  yadaScripts,
} from "./yada.js";

// Command line for a Yada wallet on preprod (or a devnet). The mnemonic's
// account 0 is the owner, account 1 is Yada's agent key, account 2 the
// treasury unless YADA_TREASURY is set.
//
//   npx tsx src/cli.ts status
//   npx tsx src/cli.ts setup <depositAda>     owner: settings + wallet + deposit
//   npx tsx src/cli.ts swap <ada>             agent: ADA → tUSDM for the owner
//   npx tsx src/cli.ts send-owner <ada>       agent: ADA back to the owner
//   npx tsx src/cli.ts steal <ada>            agent: try to pay a stranger (rejected)
//   npx tsx src/cli.ts upgrade-guard <old-plutus.json>
//                                             owner: move the wallet to the guard in
//                                             the current blueprint (the old blueprint
//                                             is the one the wallet was set up with)

const here = dirname(fileURLToPath(import.meta.url));
const deploymentFile = (network: string) => resolve(here, "..", "deployments", `${network}.json`);

const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `${x}n` : x), 2);
const parse = (s: string) =>
  JSON.parse(s, (_k, x) => (typeof x === "string" && /^-?\d+n$/.test(x) ? BigInt(x.slice(0, -1)) : x));

type Deployment = {
  descriptor: YadaWalletDescriptor;
  addresses: Record<string, string>;
  scriptHashes: Record<string, string>;
  transactions: Record<string, string>;
};

function requireEnv(): YadaEnv {
  if (!hasBundledBlueprint()) throw new Error("No blueprint bundled: run `just build` first.");
  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing configuration: ${env.missing.join(", ")} (see .env.example)`);
  return env.env;
}

async function context() {
  const env = requireEnv();
  const provider = createProvider(env.provider);
  const network = await resolveNetwork(env, provider);
  const owner = await mnemonicWallet(env, provider, 0);
  const agent = await mnemonicWallet(env, provider, 1);
  const treasury = env.treasury ?? (await walletInfo(await mnemonicWallet(env, provider, 2))).address;
  return { env, provider, network, owner, agent, treasury };
}

const link = (network: string, hash: string) =>
  network === "mainnet"
    ? `https://cardanoscan.io/transaction/${hash}`
    : `https://${network}.cardanoscan.io/transaction/${hash}`;

function load(network: string): Deployment {
  const file = deploymentFile(network);
  if (!existsSync(file)) throw new Error(`No deployment at ${file}: run setup first.`);
  return parse(readFileSync(file, "utf-8"));
}

function save(network: string, d: Deployment) {
  const file = deploymentFile(network);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, json(d) + "\n");
}

async function setup(depositAda: string) {
  const { env, provider, network, owner, agent, treasury } = await context();
  const O = await walletInfo(owner);
  const A = await walletInfo(agent);
  const utxos = (await provider.fetchAddressUTxOs(O.address)).sort((a, b) =>
    Number(BigInt(a.output.amount[0].quantity) - BigInt(b.output.amount[0].quantity)),
  );
  const pureAda = utxos.filter((u) => u.output.amount.length === 1);
  if (pureAda.length < 3) throw new Error("The owner needs at least 3 ADA-only UTxOs (two seeds + fees).");
  const [settingsSeed, walletSeed] = pureAda;
  const d = planYadaWallet({
    networkId: env.networkId,
    owner: O.address,
    agentKeyHash: A.keyHash,
    treasury,
    minswap: MINSWAP_PREPROD,
    settingsSeed: settingsSeed.input,
    walletSeed: walletSeed.input,
  });
  const s = yadaScripts(d);
  const tx: Record<string, string> = {};
  tx.settings = await buildSignSubmit(network, provider, launchSettingsParts(d, settingsSeed), owner);
  console.log("settings ", link(env.network, tx.settings));
  tx.mint = await buildSignSubmit(network, provider, mintWalletParts(d, walletSeed), owner);
  console.log("mint     ", link(env.network, tx.mint));
  const walletUtxo = await outputAt(provider, tx.mint, s.walletAddress);
  const lovelace = BigInt(Math.round(Number(depositAda) * 1e6)).toString();
  tx.deposit = await buildSignSubmit(
    network,
    provider,
    depositParts(d, walletUtxo, [{ unit: "lovelace", quantity: lovelace }]),
    owner,
  );
  console.log("deposit  ", link(env.network, tx.deposit));
  save(env.network, {
    descriptor: d,
    addresses: {
      owner: O.address,
      agent: A.address,
      treasury,
      settings: s.settingsAddress,
      wallet: s.walletAddress,
    },
    scriptHashes: {
      yadaGuard: s.guardHash,
      lovelaceSpendingLimit: s.limitHash,
      smartWallet: s.walletHash,
      settingsPolicy: d.wallet.settingsPolicy,
    },
    transactions: tx,
  });
  console.log(`Saved ${deploymentFile(env.network)}`);
}

async function agentContext() {
  const c = await context();
  const dep = load(c.env.network);
  const d = dep.descriptor;
  const s = yadaScripts(d);
  const walletUtxo = await findWalletUtxo(c.provider, s.walletAddress, s.walletNft);
  const settingsUtxo = await outputAt(c.provider, dep.transactions.settings, s.settingsAddress);
  return { ...c, dep, d, s, walletUtxo, settingsUtxo };
}

async function record(network: string, dep: Deployment, key: string, hash: string) {
  dep.transactions[key] = hash;
  save(network, dep);
  console.log(`${key}: ${link(network, hash)}`);
}

async function swap(ada: string) {
  const c = await agentContext();
  const { utxo: poolUtxo, pool } = await fetchPool(c.provider, ADA_TUSDM_PREPROD, MINSWAP_PREPROD.poolPolicy);
  const plan = swapAdaParts(c.d, {
    walletUtxo: c.walletUtxo,
    settingsUtxo: c.settingsUtxo,
    minswap: MINSWAP_PREPROD,
    poolUtxo,
    pool,
    lpName: ADA_TUSDM_PREPROD.lpName,
    amountIn: BigInt(Math.round(Number(ada) * 1e6)),
  });
  console.log(`quote ${Number(plan.quoted) / 1e6} tUSDM, minimum ${Number(plan.minimumReceive) / 1e6}, fee ${Number(plan.fee) / 1e6} ADA`);
  const hash = await buildSignSubmit(c.network, c.provider, plan.parts, c.agent);
  await record(c.env.network, c.dep, `swap_${Date.now()}`, hash);
}

async function sendOwner(ada: string) {
  const c = await agentContext();
  const parts = sendToOwnerParts(c.d, {
    walletUtxo: c.walletUtxo,
    settingsUtxo: c.settingsUtxo,
    lovelace: BigInt(Math.round(Number(ada) * 1e6)),
  });
  const hash = await buildSignSubmit(c.network, c.provider, parts, c.agent);
  await record(c.env.network, c.dep, `send_owner_${Date.now()}`, hash);
}

async function steal(ada: string) {
  const c = await agentContext();
  const stranger = (await walletInfo(await mnemonicWallet(c.env, c.provider, 3))).address;
  const parts = sendAnywhereParts(c.d, {
    walletUtxo: c.walletUtxo,
    settingsUtxo: c.settingsUtxo,
    address: stranger,
    lovelace: BigInt(Math.round(Number(ada) * 1e6)),
  });
  try {
    await buildSignSubmit(c.network, c.provider, parts, c.agent);
    console.log("UNEXPECTED: the payment went through");
    process.exitCode = 1;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    console.log(`Rejected, as it should be: ${msg.slice(0, 200)}`);
    console.log(`(yada_guard is ${c.s.guardHash})`);
  }
}

async function upgradeGuard(oldBlueprintPath: string) {
  const { env, provider, network, owner } = await context();
  const dep = load(env.network);
  const d = dep.descriptor;
  const oldBlueprint = JSON.parse(readFileSync(oldBlueprintPath, "utf-8")) as Blueprint;
  const oldCode = guardCode(oldBlueprint);
  const old = yadaScripts(d, oldCode);
  if (old.guardHash !== dep.scriptHashes.yadaGuard) {
    throw new Error(
      `${oldBlueprintPath} gives guard ${old.guardHash}, but the wallet uses ${dep.scriptHashes.yadaGuard}.`,
    );
  }
  const s = yadaScripts(d);
  const steps = upgradeGuardSteps(d, oldCode);
  console.log(`guard ${steps.oldGuardHash} -> ${steps.newGuardHash}`);
  let walletUtxo = await findWalletUtxo(provider, s.walletAddress, s.walletNft);
  const add = await buildSignSubmit(network, provider, steps.add(walletUtxo), owner);
  console.log("add new guard    ", link(env.network, add));
  walletUtxo = await outputAt(provider, add, s.walletAddress);
  const remove = await buildSignSubmit(network, provider, steps.remove(walletUtxo), owner);
  console.log("remove old guard ", link(env.network, remove));
  const at = Date.now();
  save(env.network, {
    ...dep,
    scriptHashes: { ...dep.scriptHashes, yadaGuard: s.guardHash },
    transactions: {
      ...dep.transactions,
      [`upgrade_guard_add_${at}`]: add,
      [`upgrade_guard_remove_${at}`]: remove,
    },
  });
  console.log(`Saved ${deploymentFile(env.network)}`);
}

async function status() {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled. Build it first: just build");
    return;
  }
  const env = loadEnv();
  if (!env.ok) {
    console.log("To send transactions, set (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
    return;
  }
  const file = deploymentFile(env.env.network);
  console.log(`Network ${env.env.network} via ${env.env.provider.kind}.`);
  if (existsSync(file)) {
    const dep = load(env.env.network);
    console.log(json({ addresses: dep.addresses, scriptHashes: dep.scriptHashes }));
  } else {
    console.log("No Yada wallet yet: npx tsx src/cli.ts setup <depositAda>");
  }
}

const [command = "status", arg = "10"] = process.argv.slice(2);
const commands: Record<string, () => Promise<void>> = {
  status,
  setup: () => setup(arg),
  swap: () => swap(arg),
  "send-owner": () => sendOwner(arg),
  steal: () => steal(arg),
  "upgrade-guard": () => upgradeGuard(arg),
};
const run = commands[command];
if (!run) {
  console.error(`Unknown command ${command}. One of: ${Object.keys(commands).join(", ")}`);
  process.exit(1);
}
run().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
