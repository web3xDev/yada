import { ADA, directionFor, MINSWAP_PREPROD, minimumReceive, quote, SWAP_SYMBOLS, swapPool } from "yada-off-chain";
import { fetchPool } from "yada-off-chain/node";

import { getChain } from "./chain";
import { UserError } from "./errors";

/** Live Minswap V2 quote for swapping `ada` ADA to `token` (tUSDM by default) on preprod. */
export async function swapQuote(ada: number, token?: string | null) {
  if (!(ada > 0 && ada <= 1_000_000)) throw new UserError("ada must be a positive number");
  const ref = swapPool(token);
  if (!ref) throw new UserError(`Yada swaps ADA to ${SWAP_SYMBOLS.join(" or ")} only.`);
  const pending = getChain();
  if (!pending) throw new UserError("Chain access is not configured on this server.", 503);
  const c = await pending;
  const { pool } = await fetchPool(c.provider, ref, MINSWAP_PREPROD.poolPolicy);
  const amountIn = BigInt(Math.round(ada * 1e6));
  const out = quote(pool, directionFor(pool, ADA), amountIn);
  return {
    network: "preprod",
    pool: `Minswap V2 ADA/${ref.symbol}`,
    adaIn: ada,
    expectedOut: Number(out) / 1e6,
    minimumOutAt1PctSlippage: Number(minimumReceive(out, 100n)) / 1e6,
    symbol: ref.symbol,
  };
}
