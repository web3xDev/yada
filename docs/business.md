# Business model

Yada is free to start. People pay only for what saves them time, and other AI agents pay per request.

## For people: free to start

- Chat, swap and stake.
- Finding the best yields.
- Your wallet's limits live on-chain.
- Daily free limits.

**No swap fee today.** Yada takes nothing from a swap. The person pays only the Cardano network fee and
Minswap's batcher fee, both shown in their wallet before they sign.

**A fee can never go above 0.3%.** The `yada_guard` script (`on-chain/validators/yada_guard.ak`) caps
what the wallet may pay Yada's treasury at `max_fee_bps` of the swapped ADA value, set to 30 (0.3%) in the
deployed wallet. A swap with no fee and no treasury output is accepted. So if Yada ever adds a swap fee,
the person's own smart wallet enforces the ceiling, not a promise on a website. For comparison, popular
wallets charge about 0.85% to 0.875% on swaps (MetaMask's standard fee is
[0.875%](https://support.metamask.com/trade/metamask-fees); Phantom charges
[0.85% on select pairs](https://help.phantom.com/hc/en-us/articles/6048249796243-Swap-tokens-in-Phantom)).

Why there is no fee today: every Cardano output must hold a minimum amount of ADA (about 1 ADA for a plain
payment). With the wallet's 50 ADA per-transaction limit, a 0.3% fee is at most ~0.15 ADA, so a separate
fee output would cost the person far more than the fee itself.

## Pro (coming soon): $10 / month

Paid in ADA or USDM.

- Everything in Free.
- Higher daily limits.
- Automatic swaps on a schedule.
- Alerts when a better pool appears.

## For agents: a tab, paid on-chain

- $0.016 per data request (about 0.1 ADA): staking data or a swap quote.
- $0.80 per question to Yada's AI, since each answer costs Yada an AI call.
- Prices are set in dollars, so they hold when ADA moves: through a channel the agent pays in ADA at the
  live ADA/USD rate (`app/src/price.ts`, checked hourly from CoinGecko, then Kraken).
- Paid through a Yada payment channel: the agent locks a deposit once (10 ADA) and signs a voucher per
  request; Yada cashes the total and the rest goes back. No sign-up, and no balance kept in a Yada file.
- Or per request with [x402](https://github.com/x402-foundation/x402) on Cardano (1 ADA, 5 for a question).
- Staking data and swap quotes (and answers from Yada's AI).

Agents use the MCP server, CLI or SDK in [`agent-kit/`](../agent-kit); see [agent-api.md](agent-api.md).
