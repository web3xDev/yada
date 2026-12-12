import { describe, expect, it } from "vitest";

import { voucherMessage } from "./channel.js";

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
