// The agent's side of the Yada channel (spec: ../spec/yada-channel.md).
//
// In café terms: the agent leaves a deposit at the counter once (locks ADA in
// the yada_channel script), then hands over a signed slip with each request:
// "my total so far is X". Yada cashes the last slip before the deadline and
// the rest comes back; if Yada never does, the agent takes it all back after
// the deadline (refund). The agent never signs for more than it used.
//
// This file holds the parts that touch keys and the chain: the voucher bytes,
// checking Yada's channel address against the bundled validator, and a wallet
// (from the agent's mnemonic) that opens, signs and refunds.
import { blake2b } from "@noble/hashes/blake2.js";
import {
  Address,
  Assets,
  type Chain,
  Client,
  Data,
  Ed25519Signature,
  InlineDatum,
  KeyHash,
  PlutusV3,
  preprod,
  PrivateKey,
  ScriptHash,
  TransactionHash,
  UPLC,
  UTxO,
  VKey,
} from "@evolution-sdk/evolution";
import { addressFromSeed, keysFromSeed } from "@evolution-sdk/evolution/sdk/wallet/Derivation";

import { channelCode } from "./channel-code.generated.js";

export const VOUCHER_PREFIX = "YADA-CHANNEL-V1";

/** A channel output's reference: its identity. */
export type ChannelRef = { txHash: string; outputIndex: number };

export const refString = (r: ChannelRef) => `${r.txHash}#${r.outputIndex}`;

/**
 * The exact bytes signed for a voucher: prefix (15) ++ channel tx id (32) ++
 * output index (4, big endian) ++ total amount in lovelace (8, big endian).
 */
export function voucherMessage(channel: ChannelRef, amount: bigint): Uint8Array {
  if (!/^[0-9a-f]{64}$/i.test(channel.txHash)) throw new Error("txHash must be 32 bytes hex");
  if (!Number.isInteger(channel.outputIndex) || channel.outputIndex < 0 || channel.outputIndex > 0xffffffff) {
    throw new Error("outputIndex out of range");
  }
  if (amount <= 0n || amount > 0xffffffffffffffffn) throw new Error("amount out of range");
  const out = new Uint8Array(15 + 32 + 4 + 8);
  out.set(new TextEncoder().encode(VOUCHER_PREFIX), 0);
  out.set(Buffer.from(channel.txHash, "hex"), 15);
  const view = new DataView(out.buffer);
  view.setUint32(47, channel.outputIndex, false);
  view.setBigUint64(51, amount, false);
  return out;
}

/** Strips one CBOR byte-string wrapper (major type 2) from `hex`. */
function unwrapCborBytes(hex: string): string {
  const b = Buffer.from(hex, "hex");
  const ai = b[0] & 0x1f;
  if (b[0] >> 5 !== 2) throw new Error("not a CBOR byte string");
  const skip = ai < 24 ? 1 : ai === 24 ? 2 : ai === 25 ? 3 : ai === 26 ? 5 : 9;
  return b.subarray(skip).toString("hex");
}

/**
 * The yada_channel script for Yada's key, from the validator bundled into this
 * package. Null when it was built without a blueprint (then no channels).
 */
export function channelScriptFor(yadaKeyHash: string): { script: PlutusV3.PlutusV3; scriptHash: string } | null {
  if (!channelCode) return null;
  if (!/^[0-9a-f]{56}$/i.test(yadaKeyHash)) throw new Error("Yada's key hash must be 28 bytes hex");
  const applied = UPLC.applyParamsToScript(channelCode, [Data.bytearray(yadaKeyHash.toLowerCase())]);
  const script = new PlutusV3.PlutusV3({ bytes: Buffer.from(unwrapCborBytes(applied), "hex") });
  return { script, scriptHash: ScriptHash.toHex(ScriptHash.fromScript(script)) };
}

/** Plutus `Address` data for a key address (base with a key stake credential, or enterprise). */
function addressData(bech32: string): Data.Data {
  const raw = Buffer.from(Address.toHex(Address.fromBech32(bech32)), "hex");
  const type = raw[0] >> 4;
  const cred = (bytes: Buffer) => Data.constr(0n, [Data.bytearray(bytes.toString("hex"))]);
  if (type === 0 && raw.length === 57) {
    // Some(Inline(VerificationKey stake))
    const stake = Data.constr(0n, [Data.constr(0n, [cred(raw.subarray(29, 57))])]);
    return Data.constr(0n, [cred(raw.subarray(1, 29)), stake]);
  }
  if (type === 6 && raw.length === 29) return Data.constr(0n, [cred(raw.subarray(1, 29)), Data.constr(1n, [])]);
  throw new Error("The agent's address must be a key address (base or enterprise)");
}

/** The inline datum the agent opens a channel with (CBOR hex). */
export function channelDatumHex(d: { agentKey: string; agentAddress: string; expires: bigint }): string {
  return Data.toCBORHex(Data.constr(0n, [Data.bytearray(d.agentKey), addressData(d.agentAddress), Data.int(d.expires)]));
}

/** The address of `scriptHash` (no stake part) on `networkId`. */
export function scriptAddress(scriptHash: string, networkId: number): string {
  const header = (0x70 | (networkId & 0x0f)).toString(16).padStart(2, "0");
  return Address.toBech32(Address.fromHex(header + scriptHash));
}

/** What the SDK needs from the agent's wallet to use channels. Tests replace it. */
export interface ChannelWallet {
  /** Where the rest comes back. */
  readonly address: string;
  /** The ed25519 public key (32 bytes hex) that signs vouchers. */
  readonly publicKey: string;
  signVoucher(ref: ChannelRef, amount: bigint): string;
  /** Locks `lovelace` at `address` with `datumHex`; resolves once on-chain, with the channel's reference. */
  open(address: string, lovelace: bigint, datumHex: string): Promise<ChannelRef>;
  /**
   * Takes back an expired channel this wallet opened with `lovelace` and
   * deadline `expires`. Resolves with the transaction id.
   */
  refund(ref: ChannelRef, script: PlutusV3.PlutusV3, expires: bigint, lovelace: bigint): Promise<string>;
}

export type WalletConfig = {
  mnemonic: string;
  accountIndex?: number;
  /** Koios (default, preprod) or a Blockfrost-style URL (e.g. a Yaci devnet). */
  koiosUrl?: string;
  blockfrostUrl?: string;
  /** The chain's slot settings; default preprod. */
  chain?: Chain;
};

/** A ChannelWallet from the agent's mnemonic: its payment key signs vouchers and transactions. */
export function seedChannelWallet(cfg: WalletConfig): ChannelWallet {
  const mnemonic = cfg.mnemonic.trim().replace(/\s+/g, " ").toLowerCase();
  const chain = cfg.chain ?? preprod;
  const opts = { accountIndex: cfg.accountIndex ?? 0, networkId: chain.id };
  const key = PrivateKey.fromBech32(keysFromSeed(mnemonic, opts).paymentKey);
  const vkey = PrivateKey.toPublicKey(key);
  const publicKey = VKey.toHex(vkey);
  const keyHash = Buffer.from(blake2b(Buffer.from(publicKey, "hex"), { dkLen: 28 })).toString("hex");
  const address = Address.toBech32(addressFromSeed(mnemonic, opts).address);
  const assembly = Client.make(chain);
  const client = (
    cfg.blockfrostUrl
      ? assembly.withBlockfrost({ baseUrl: cfg.blockfrostUrl })
      : assembly.withKoios({ baseUrl: cfg.koiosUrl ?? "https://preprod.koios.rest/api/v1" })
  ).withSeed({ mnemonic, accountIndex: opts.accountIndex });

  const wait = async (hash: string): Promise<void> => {
    await client.awaitTx(TransactionHash.fromHex(hash), 3000, 300_000);
  };

  return {
    address,
    publicKey,
    signVoucher: (ref, amount) => Ed25519Signature.toHex(PrivateKey.sign(key, voucherMessage(ref, amount))),
    async open(to, lovelace, datumHex) {
      const tx = await client
        .newTx()
        .payToAddress({
          address: Address.fromBech32(to),
          assets: Assets.fromLovelace(lovelace),
          datum: new InlineDatum.InlineDatum({ data: Data.fromCBORHex(datumHex) }),
        })
        .build();
      const hash = TransactionHash.toHex(await (await tx.sign()).submit());
      await wait(hash);
      // The channel output: the one at the script address.
      const body = (await tx.toTransaction()).body;
      const outputIndex = body.outputs.findIndex((o) => Address.toBech32(o.address) === to);
      if (outputIndex < 0) throw new Error("The open transaction has no channel output");
      return { txHash: hash, outputIndex };
    },
    async refund(ref, script, expires, lovelace) {
      // The channel output is fully known (we opened it): rebuild it rather
      // than read it back. If it was already spent, the node refuses the
      // transaction (its input is gone).
      const utxo = new UTxO.UTxO({
        transactionId: TransactionHash.fromHex(ref.txHash),
        index: BigInt(ref.outputIndex),
        address: Address.fromBech32(scriptAddress(ScriptHash.toHex(ScriptHash.fromScript(script)), chain.id)),
        assets: Assets.fromLovelace(lovelace),
        datumOption: new InlineDatum.InlineDatum({
          data: Data.fromCBORHex(channelDatumHex({ agentKey: publicKey, agentAddress: address, expires })),
        }),
      });
      const tx = await client
        .newTx()
        .collectFrom({ inputs: [utxo], redeemer: Data.constr(1n, []) })
        .attachScript({ script })
        .addSigner({ keyHash: KeyHash.fromHex(keyHash) })
        // Valid only after the deadline (one slot later, to be strictly after it).
        .setValidity({ from: expires + 1000n })
        .build();
      const hash = TransactionHash.toHex(await (await tx.sign()).submit());
      await wait(hash);
      return hash;
    },
  };
}
