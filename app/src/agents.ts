// "Connect an agent" on the site: a person gives an AI agent a budget from
// their own wallet, without handing it a mnemonic (spec: ../spec/yada-channel.md,
// "Agents from the site").
//
// In café terms: the person leaves a deposit at the counter in their own
// name and gives their agent a slip book. The agent can only sign slips
// ("my total so far is X") up to the deposit; whatever is left always comes
// back to the person, never to the agent.
//
// 1. The browser makes a fresh agent key. Only its public half comes here.
// 2. This server builds the open transaction (a yada_channel whose voucher key
//    is that agent key and whose owner is the person's own address); the
//    person's wallet signs it.
// 3. The browser shows a token (the agent key + the channel) to paste into
//    the agent's MCP/CLI/SDK config. The server never sees it.
// 4. "Stop": the person signs a short message with their wallet and Yada
//    settles the channel now; the rest goes back to them.
import { checkSignature, resolveTxHash } from "@meshsdk/core";
import { getTransactionOutputs } from "@meshsdk/core-cst";
import { openParts } from "yada-off-chain";

import { buildForUser, type Session } from "./chain";
import { channelBackend, MIN_LOCK_LOVELACE, type OwnedChannel, ownerChannels, stopChannel, timings } from "./channel";
import { UserError } from "./errors";

/** How long an agent from the site runs. Yada settles it before then. */
export const AGENT_DAYS = 30;
/** The most one agent may be given, in ADA (a test-network demo). */
export const MAX_BUDGET_ADA = 1000;

/** The message the owner signs to stop an agent: it names that one channel only. */
export const stopMessage = (channel: string) => `Stop my Yada agent ${channel}`;

async function backend() {
  const b = await channelBackend();
  if (!b) throw new UserError("This Yada does not accept agents yet.", 503);
  return b;
}

/**
 * The unsigned open transaction for a new agent with `ada` of budget, whose
 * vouchers `agentKey` (32-byte ed25519 public key, hex) signs.
 */
export async function openAgentTx(s: Session, agentKey: unknown, ada: unknown) {
  if (typeof agentKey !== "string" || !/^[0-9a-f]{64}$/i.test(agentKey)) throw new UserError("Send the agent's public key.");
  const n = Number(ada);
  const min = Number(MIN_LOCK_LOVELACE) / 1e6;
  if (!(n >= min && n <= MAX_BUDGET_ADA)) throw new UserError(`Pick a budget between ${min} and ${MAX_BUDGET_ADA} ADA.`);
  const b = await backend();
  const lovelace = BigInt(Math.round(n * 1e6));
  // Whole minutes, so the token and the datum say exactly the same time.
  const expires = BigInt(Math.floor((Date.now() + AGENT_DAYS * 86_400_000) / 60_000) * 60_000);
  const datum = { agentKey: agentKey.toLowerCase(), agentAddress: s.user.owner, expires };
  const tx = await buildForUser(s, openParts({ address: b.address, lovelace, datum }));
  const outputIndex = getTransactionOutputs(tx).findIndex(
    (o) => o.output.address === b.address && o.output.amount.find((a) => a.unit === "lovelace")?.quantity === lovelace.toString(),
  );
  if (outputIndex < 0) throw new Error("the open transaction has no channel output");
  return {
    tx,
    channel: `${resolveTxHash(tx)}#${outputIndex}`,
    locked: lovelace.toString(),
    expires: Number(expires),
    yadaKeyHash: b.keyHash,
    stopServingMinutes: timings().stopServingMinutes,
  };
}

/** The person's agents: on-chain now, and the ones already settled. */
export async function listAgents(s: Session): Promise<{ agents: OwnedChannel[]; yadaKeyHash: string | null }> {
  const b = await channelBackend();
  return { agents: b ? await ownerChannels(s.user.owner) : [], yadaKeyHash: b?.keyHash ?? null };
}

/**
 * Stops one agent. `signed` is the CIP-30 signData answer ({ key, signature })
 * of the person's wallet over stopMessage(channel), with their own address.
 */
export async function stopAgent(s: Session, channel: unknown, signed: unknown): Promise<OwnedChannel> {
  if (typeof channel !== "string" || channel.length > 80) throw new UserError("Unknown agent.");
  const sig = signed as { key?: unknown; signature?: unknown } | null;
  if (typeof sig?.key !== "string" || typeof sig?.signature !== "string" || sig.key.length > 400 || sig.signature.length > 2000) {
    throw new UserError("Sign the stop in your wallet first.");
  }
  const message = Buffer.from(stopMessage(channel), "utf-8").toString("hex");
  let ok = false;
  try {
    ok = await checkSignature(message, { key: sig.key, signature: sig.signature }, s.user.owner);
  } catch {
    ok = false;
  }
  if (!ok) throw new UserError("That signature isn't from this wallet.", 401);
  await backend();
  return stopChannel(s.user.owner, channel);
}
