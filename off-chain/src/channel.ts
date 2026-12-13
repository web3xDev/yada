import {
  applyParamsToScript,
  type Data,
  deserializeDatum,
  guard,
  mConStr0,
  mConStr1,
  output,
  type PartEntry,
  type PlutusScript,
  resolveScriptHash,
  serializeAddressObj,
  serializePlutusScript,
  spend,
  type UTxO,
  validity,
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

/** The rest output never holds less than this: Yada tops it up from its own ADA (spec: off-chain checks). */
export const MIN_REST_LOVELACE = 1_500_000n;

type Json = { constructor?: number | bigint; fields?: Json[]; bytes?: string; int?: number | bigint };

const isConstr = (j: Json | undefined, index: number, arity: number): j is Required<Pick<Json, "fields">> & Json =>
  !!j && Number(j.constructor) === index && Array.isArray(j.fields) && j.fields.length === arity;
const bytesOf = (j: Json | undefined, len: number): string | null =>
  j && typeof j.bytes === "string" && j.bytes.length === 2 * len && /^[0-9a-f]*$/i.test(j.bytes) ? j.bytes.toLowerCase() : null;

/** A credential `Constr 0|1 [28 bytes]`, or null. */
function credentialOf(j: Json | undefined): { script: boolean; hash: string } | null {
  if (!j || !Array.isArray(j.fields) || j.fields.length !== 1) return null;
  const c = Number(j.constructor);
  if (c !== 0 && c !== 1) return null;
  const hash = bytesOf(j.fields[0], 28);
  return hash ? { script: c === 1, hash } : null;
}

/**
 * Reads a channel's inline datum (CBOR hex) and applies Yada's off-chain
 * checks on its shape: a 32-byte agent key, an address with 28-byte
 * credentials and no Pointer stake credential. Null when it fails any.
 */
export function parseChannelDatum(cborHex: string, networkId: 0 | 1): ChannelDatum | null {
  let j: Json;
  try {
    j = deserializeDatum<Json>(cborHex);
  } catch {
    return null;
  }
  if (!isConstr(j, 0, 3)) return null;
  const [keyJ, addrJ, expJ] = j.fields;
  const agentKey = bytesOf(keyJ, 32);
  if (!agentKey || !isConstr(addrJ, 0, 2)) return null;
  const payment = credentialOf(addrJ.fields[0]);
  const stakeOpt = addrJ.fields[1];
  if (!payment || !stakeOpt) return null;
  let stake: { script: boolean; hash: string } | null = null;
  if (isConstr(stakeOpt, 0, 1)) {
    // Some(Inline(credential)); Pointer (constructor 1) is refused.
    const inline = stakeOpt.fields[0];
    if (!isConstr(inline, 0, 1)) return null;
    stake = credentialOf(inline.fields[0]);
    if (!stake) return null;
  } else if (!isConstr(stakeOpt, 1, 0)) {
    return null;
  }
  if (expJ?.int === undefined) return null;
  const expires = BigInt(expJ.int);
  if (expires <= 0n) return null;
  const cred = (c: { script: boolean; hash: string }) => ({
    constructor: c.script ? 1 : 0,
    fields: [{ bytes: c.hash }],
  });
  const addressObj = {
    constructor: 0,
    fields: [
      cred(payment),
      stake ? { constructor: 0, fields: [{ constructor: 0, fields: [cred(stake)] }] } : { constructor: 1, fields: [] },
    ],
  };
  let agentAddress: string;
  try {
    agentAddress = serializeAddressObj(addressObj as Parameters<typeof serializeAddressObj>[0], networkId);
  } catch {
    return null;
  }
  return { agentKey, agentAddress, expires };
}

/**
 * The parts of a Claim: Yada spends `utxo` with the agent's voucher for
 * `amount`, and the rest goes back to the agent, tagged with the channel
 * reference (topped up to MIN_REST_LOVELACE when it is smaller). Whatever is
 * left is Yada's: it lands in the payer's change. The payer (Yada's key
 * `yadaKeyHash`) signs and pays the fee. `until` must be before `expires`.
 */
export function claimParts(o: {
  utxo: UTxO;
  script: PlutusScript;
  datum: ChannelDatum;
  amount: bigint;
  signature: string;
  yadaKeyHash: string;
  until: bigint;
}): PartEntry[] {
  const locked = BigInt(o.utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
  if (o.amount <= 0n || o.amount > locked) throw new Error("Claim amount must be above 0 and at most the locked ADA");
  if (o.until > o.datum.expires) throw new Error("A claim must end before the channel expires");
  const rest = locked - o.amount;
  const ref = { txHash: o.utxo.input.txHash, outputIndex: o.utxo.input.outputIndex };
  const parts: PartEntry[] = [
    guard.pubKey({ keyHash: o.yadaKeyHash }),
    validity({ until: o.until }),
    spend.plutus({ utxo: o.utxo, script: o.script, redeemer: { data: claimRedeemer(o.amount, o.signature) } }),
  ];
  if (rest > 0n) {
    const back = rest < MIN_REST_LOVELACE ? MIN_REST_LOVELACE : rest;
    parts.push(
      output({
        address: o.datum.agentAddress,
        value: [{ unit: "lovelace", quantity: back.toString() }],
        datum: { type: "inline", data: channelRefToData(ref) },
      }),
    );
  }
  return parts;
}

/**
 * The parts of an Open: lock `lovelace` at the channel address with the
 * inline datum. No script runs; the payer (the owner's wallet) signs.
 */
export function openParts(o: { address: string; lovelace: bigint; datum: ChannelDatum }): PartEntry[] {
  return [
    output({
      address: o.address,
      value: [{ unit: "lovelace", quantity: o.lovelace.toString() }],
      datum: { type: "inline", data: channelDatumToData(o.datum) },
    }),
  ];
}

/**
 * The parts of a Refund: the whole channel goes back to the owner's address
 * (`datum.agentAddress`), tagged with the channel reference. Two ways:
 * after the deadline (`from` after `expires`), when anyone may send it home
 * and whoever builds it pays the fee; or at any time signed by Yada
 * (`yadaKeyHash`), which gives up anything Yada could still claim (an
 * owner's "stop").
 */
export function refundParts(o: {
  utxo: UTxO;
  script: PlutusScript;
  datum: ChannelDatum;
  from?: bigint;
  yadaKeyHash?: string;
}): PartEntry[] {
  if (o.yadaKeyHash === undefined && (o.from === undefined || o.from <= o.datum.expires)) {
    throw new Error("A refund must start after the channel expires, or be signed by Yada");
  }
  const ref = { txHash: o.utxo.input.txHash, outputIndex: o.utxo.input.outputIndex };
  return [
    ...(o.yadaKeyHash !== undefined ? [guard.pubKey({ keyHash: o.yadaKeyHash })] : []),
    ...(o.from !== undefined ? [validity({ from: o.from })] : []),
    spend.plutus({ utxo: o.utxo, script: o.script, redeemer: { data: refundRedeemer() } }),
    output({
      address: o.datum.agentAddress,
      value: o.utxo.output.amount,
      datum: { type: "inline", data: channelRefToData(ref) },
    }),
  ];
}
