import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MeshWallet } from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";

// "Stop" on the site is allowed only with the owner's own wallet signature
// over a message naming that one agent.

vi.mock("../src/chain", () => ({ getChain: () => null, buildForUser: async () => "" }));
process.env.YADA_DATA_DIR = mkdtempSync(join(tmpdir(), "yada-agents-"));
const channel = await import("../src/channel");
const { stopAgent, stopMessage } = await import("../src/agents");

channel.useBackend({
  networkId: 0,
  keyHash: "11".repeat(28),
  scriptHash: "5c".repeat(28),
  address: "addr_test1wpw9chzut3w9chzut3w9chzut3w9chzut3w9chzut3w9chqzhh58g",
  fetchUtxo: async () => null,
  claim: async () => "",
  refund: async () => "",
  fetchAll: async () => [],
});

async function wallet() {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  return { w, address: await w.getChangeAddress() };
}
const hex = (s: string) => Buffer.from(s, "utf-8").toString("hex");
const session = (owner: string) => ({ user: { owner } }) as never;

describe("stopAgent", () => {
  const ch = `${"ab".repeat(32)}#0`;

  it("accepts the owner's signature over this agent's stop message", async () => {
    const { w, address } = await wallet();
    const signed = await w.signData(hex(stopMessage(ch)), address);
    // Past the signature check, the channel itself is looked up (none here).
    await expect(stopAgent(session(address), ch, signed)).rejects.toThrow("can't see this agent");
  });

  it("refuses another wallet's signature, or one for another agent", async () => {
    const owner = await wallet();
    const thief = await wallet();
    const theirs = await thief.w.signData(hex(stopMessage(ch)), thief.address);
    await expect(stopAgent(session(owner.address), ch, theirs)).rejects.toThrow("isn't from this wallet");
    const other = await owner.w.signData(hex(stopMessage(`${"cd".repeat(32)}#0`)), owner.address);
    await expect(stopAgent(session(owner.address), ch, other)).rejects.toThrow("isn't from this wallet");
    await expect(stopAgent(session(owner.address), ch, null)).rejects.toThrow("Sign the stop");
  });
});
