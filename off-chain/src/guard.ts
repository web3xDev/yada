import {
  applyParamsToScript,
  type Data,
  mConStr0,
  type PlutusScript,
  resolveScriptHash,
} from "@meshsdk/core";
import {
  addressToData,
  type Credential,
  credentialToData,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";

// Bindings for the on-chain `yada_guard` spender script. Its compiled code
// comes from the CIP-57 blueprint (../blueprint/plutus.json), bundled into
// this library at build time (see scripts/bundle-blueprint.mjs).

/** Shape of the CIP-57 blueprint produced by `aiken build`. */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** Find a validator's compiled code by its `<validator>.<purpose>` suffix. */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/** The unapplied `yada_guard` code from the bundled blueprint. */
export function guardCode(blueprint: Blueprint | null = bundledBlueprint): string {
  if (blueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(`just build` writes ../blueprint/plutus.json), then rebuild off-chain.",
    );
  }
  return findValidator(blueprint, "yada_guard.withdraw");
}

/** The guard's per-wallet configuration (mirrors on-chain `GuardConfig`). */
export type GuardConfig = {
  /** Bech32 address that owns the funds and receives every swap. */
  owner: string;
  orderScript: string;
  poolScript: string;
  poolPolicy: string;
  /** Bech32 address of Yada's treasury. */
  treasury: string;
  /** Fee cap in basis points of the swapped ADA value (30 = 0.3%). */
  maxFeeBps: bigint;
  maxSlippageBps: bigint;
  maxBatcherFee: bigint;
};

export type GuardParams = {
  /** The smart wallet's payment credential. */
  wallet: Credential;
  /** Hex asset name of the wallet NFT. */
  walletTokenName: string;
  config: GuardConfig;
};

export function guardConfigToData(c: GuardConfig): Data {
  return mConStr0([
    addressToData(c.owner),
    c.orderScript,
    c.poolScript,
    c.poolPolicy,
    addressToData(c.treasury),
    c.maxFeeBps,
    c.maxSlippageBps,
    c.maxBatcherFee,
  ]);
}

/** The `yada_guard` script applied to one wallet's parameters. */
export function yadaGuardScript(
  params: GuardParams,
  code: string = guardCode(),
): PlutusScript {
  return {
    code: applyParamsToScript(
      code,
      [
        credentialToData(params.wallet),
        params.walletTokenName,
        guardConfigToData(params.config),
      ],
      "Mesh",
    ),
    version: "V3",
  };
}

export function scriptHash(script: PlutusScript): string {
  return resolveScriptHash(script.code, script.version);
}
