import {
  applyParamsToScript,
  type Data,
  mConStr0,
  mConStr1,
  type PlutusScript,
  resolveScriptHash,
  serializePlutusScript,
} from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";
import { type Blueprint, findValidator } from "./guard.js";

// Bindings for the on-chain `yada_channel` script: a one-way payment channel
// from an agent to Yada (spec: ../spec/yada-channel.md). The agent locks ADA,
// signs cumulative vouchers off-chain, Yada closes with the latest one before
// the deadline; after it the agent can take everything back.

/** The prefix of every voucher message (must match on-chain `voucher_prefix`). */
export const VOUCHER_PREFIX = "YADA-CHANNEL-V1";

/** A channel UTxO's reference: its identity. */
export type ChannelRef = { txHash: string; outputIndex: number };

/** The channel datum (mirrors on-chain `ChannelDatum`). */
export type ChannelDatum = {
  /** The agent's 32-byte ed25519 public key, hex. */
  agentKey: string;
  /** Bech32 address the rest goes to on close. */
  agentAddress: string;
  /** Deadline, POSIX milliseconds. */
  expires: bigint;
};

/** The unapplied `yada_channel` code from the bundled blueprint. */
export function channelCode(blueprint: Blueprint | null = bundledBlueprint): string {
  if (blueprint === null) {
    throw new Error("No blueprint was bundled into this build. Build the on-chain component first.");
  }
  return findValidator(blueprint, "yada_channel.spend");
}

/** The channel script for Yada's payee key hash. */
export function channelScript(yadaKeyHash: string, code: string = channelCode()): PlutusScript {
  return { code: applyParamsToScript(code, [yadaKeyHash], "Mesh"), version: "V3" };
}

export function channelAddress(script: PlutusScript, networkId: 0 | 1, stakeKeyHash?: string): string {
  return serializePlutusScript(script, stakeKeyHash, networkId).address;
}

export function channelHash(script: PlutusScript): string {
  return resolveScriptHash(script.code, script.version);
}

export function channelDatumToData(d: ChannelDatum): Data {
  return mConStr0([d.agentKey, addressToData(d.agentAddress), d.expires]);
}

/** The tag the agent's rest output carries: the channel reference as inline datum. */
export function channelRefToData(r: ChannelRef): Data {
  return mConStr0([r.txHash, r.outputIndex]);
}

export function claimRedeemer(amount: bigint, signatureHex: string): Data {
  return mConStr0([amount, signatureHex]);
}

export function refundRedeemer(): Data {
  return mConStr1([]);
}

/**
 * The exact bytes the agent signs (ed25519) for a voucher: prefix (15) ++
 * channel tx id (32) ++ output index (4, big endian) ++ amount (8, big endian).
 */
export function voucherMessage(channel: ChannelRef, amount: bigint): Uint8Array {
  if (!/^[0-9a-f]{64}$/i.test(channel.txHash)) throw new Error("txHash must be 32 bytes hex");
  if (!Number.isInteger(channel.outputIndex) || channel.outputIndex < 0 || channel.outputIndex > 0xffffffff) {
    throw new Error("outputIndex out of range");
  }
  if (amount <= 0n || amount > 0xffffffffffffffffn) throw new Error("amount out of range");
  const out = new Uint8Array(15 + 32 + 4 + 8);
  out.set(new TextEncoder().encode(VOUCHER_PREFIX), 0);
  for (let i = 0; i < 32; i++) out[15 + i] = parseInt(channel.txHash.slice(2 * i, 2 * i + 2), 16);
  const view = new DataView(out.buffer);
  view.setUint32(47, channel.outputIndex, false);
  view.setBigUint64(51, amount, false);
  return out;
}
