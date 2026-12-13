import { mConStr0, mConStr1, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { channelAddress, channelDatumToData, channelScript, parseChannelDatum, refundParts, voucherMessage } from "./channel.js";

describe("voucherMessage", () => {
  it("matches the on-chain test vector byte for byte", () => {
    const bytes = voucherMessage({ txHash: "a1".repeat(32), outputIndex: 0 }, 3_000_000n);
    expect(Buffer.from(bytes).toString("hex")).toBe(
      "594144412d4348414e4e454c2d5631" + "a1".repeat(32) + "00000000" + "00000000002dc6c0",
    );
  });

  it("rejects amounts the script would never accept", () => {
    const ref = { txHash: "a1".repeat(32), outputIndex: 0 };
    expect(() => voucherMessage(ref, 0n)).toThrow();
    expect(() => voucherMessage(ref, -1n)).toThrow();
    expect(() => voucherMessage(ref, 2n ** 64n)).toThrow();
  });
});

describe("parseChannelDatum", () => {
  const agentKey = "ab".repeat(32);
  const base =
    "addr_test1qqxk6e7cnpk773hdqlnw84ar4wtwqzldwyace9p2kjgqldc0rshzumdu6hnt8t7r0x2algw6vdrhqaq7e4wgkdu95ndqepy83t";
  const enterprise = "addr_test1vqxk6e7cnpk778hdqlnw84ar4wtwqzldwyace9p2kjgqldcmrx7ag";
  const cbor = (d: Parameters<typeof channelDatumToData>[0]) => serializeData(channelDatumToData(d));

  it("reads back what the agent wrote, for base and enterprise addresses", () => {
    for (const agentAddress of [base, enterprise]) {
      const d = { agentKey, agentAddress, expires: 1_900_000_000_000n };
      expect(parseChannelDatum(cbor(d), 0)).toEqual(d);
    }
  });

  it("refuses a short agent key, a pointer stake credential and junk", () => {
    expect(parseChannelDatum(cbor({ agentKey: "ab".repeat(28), agentAddress: base, expires: 1n }), 0)).toBeNull();
    const pointer = mConStr0([
      agentKey,
      mConStr0([mConStr0(["11".repeat(28)]), mConStr0([mConStr1([1, 2, 3])])]),
      1_900_000_000_000n,
    ]);
    expect(parseChannelDatum(serializeData(pointer), 0)).toBeNull();
    expect(parseChannelDatum("d87980", 0)).toBeNull();
    expect(parseChannelDatum("zz", 0)).toBeNull();
  });
});

describe("refundParts", () => {
  const owner = "addr_test1vqxk6e7cnpk778hdqlnw84ar4wtwqzldwyace9p2kjgqldcmrx7ag";
  const datum = { agentKey: "ab".repeat(32), agentAddress: owner, expires: 1_000_000n };
  const script = channelScript("0a".repeat(28));
  const utxo = {
    input: { txHash: "a1".repeat(32), outputIndex: 0 },
    output: { address: channelAddress(script, 0), amount: [{ unit: "lovelace", quantity: "10000000" }] },
  };

  it("sends the whole channel to the owner, tagged, after the deadline", () => {
    const parts = refundParts({ utxo, script, datum, from: 1_000_001n });
    const out = JSON.stringify(parts, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    expect(out).toContain(owner);
    expect(out).toContain("10000000");
    expect(out).toContain("a1".repeat(32));
  });

  it("refuses a refund that could start at or before the deadline, unless Yada signs", () => {
    expect(() => refundParts({ utxo, script, datum, from: 1_000_000n })).toThrow();
    expect(() => refundParts({ utxo, script, datum })).toThrow();
    expect(refundParts({ utxo, script, datum, yadaKeyHash: "0a".repeat(28) })).toHaveLength(3);
  });
});
