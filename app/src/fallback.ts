import { balances, proposeStake, proposeSwap, type Session } from "./chain";
import type { ChatReply, ChatTurn } from "./agent";
import { bestStakingPools, type Network } from "./data";

// Keyless mode: when the server has no ANTHROPIC_API_KEY, Yada still answers
// the three core requests with simple pattern matching, so the app can be
// tried locally without an API key. Same tools, same Confirm flow; no LLM.

export async function simpleChat(c: Session, history: ChatTurn[]): Promise<ChatReply> {
  const text = (history.filter((t) => t.role === "user").at(-1)?.content ?? "").toLowerCase();

  const swap = /(swap|buy|convert|trade|takas|çevir)\D*(\d+(?:[.,]\d+)?)/.exec(text);
  if (swap) {
    const ada = Number(swap[2].replace(",", "."));
    // "Swap 10 ADA to MIN" buys MIN; anything else buys tUSDM, the default.
    const p = await proposeSwap(c, ada, /\bmin\b/.test(text) ? "MIN" : null);
    if (p.kind !== "swap") throw new Error("unexpected");
    return {
      reply: `${ada} ADA gets about ${p.quote.toFixed(2)} ${p.symbol} right now (at least ${p.minimum.toFixed(2)}). Tap Confirm if it looks right.`,
      proposals: [p],
    };
  }

  const stakeTo = /(pool1[0-9a-z]{50,})/.exec(text);
  if (stakeTo) {
    const p = await proposeStake(c, stakeTo[1], null);
    const stays = c.user.kind === "demo" ? "The ADA stays in the shared test wallet." : "Your ADA stays in your wallet.";
    return { reply: `Here's the staking offer. ${stays} Tap Confirm if it looks right.`, proposals: [p] };
  }

  if (/(stake|staking|pool|yield|earn|getiri|faiz)/.test(text)) {
    const pools = await bestStakingPools(c.env.network as Network, 3);
    if (pools.length === 0) return { reply: "I couldn't read pool data right now. Try again in a minute.", proposals: [] };
    const best = pools[0];
    const lines = pools
      .map((p) => `${p.ticker ?? p.poolId.slice(0, 12) + "…"}: ${p.avgRosPct}% a year lately, ${Math.round(p.margin * 100)}% margin, ${p.saturationPct}% full`)
      .join("\n");
    const p = await proposeStake(c, best.poolId, best.ticker);
    return {
      reply: `Top pools by recent return (Koios data, last epochs):\n${lines}\nI've prepared staking with the first one. Tap Confirm if you'd like it.`,
      proposals: [p],
    };
  }

  if (/(balance|how much|bakiye|ne kadar)/.test(text)) {
    const b = await balances(c);
    const yada = b.yadaWallet
      ? `Your Yada wallet holds ${b.yadaWallet.ada} ADA (up to ${b.yadaWallet.perTxLimitAda} ADA per transaction).`
      : "You don't have a Yada wallet yet.";
    return {
      reply: `${yada} ${c.user.kind === "demo" ? "The shared test wallet" : "Your own wallet"}: ${b.owner.ada.toFixed(2)} ADA and ${b.owner.tokens.map((t) => `${t.amount} ${t.symbol}`).join(", ")}.`,
      proposals: [],
    };
  }

  return {
    reply: 'Try "Swap 10 ADA to USDM", "Swap 10 ADA to MIN", "Find me the best place to stake" or "What\'s my balance?". (This server runs without an AI key, so I only understand these for now.)',
    proposals: [],
  };
}
