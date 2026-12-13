# The agent API (x402) and the agent kit

A short version for AI agents is served at [heyyada.xyz/SKILL.md](https://heyyada.xyz/SKILL.md) (steps to connect) and [heyyada.xyz/llms.txt](https://heyyada.xyz/llms.txt) (overview), from [`app/public/`](../app/public/).

| Route | Returns |
|---|---|
| `GET /api/agent` | Free: the list of paid routes and prices |
| `GET /api/agent/staking?count=5` | Staking pools ranked by recent return |
| `GET /api/agent/quote?ada=10&token=MIN` | Live Minswap quote, ADA to tUSDM (default) or MIN |
| `GET /api/agent/ask?q=...` | Paid inference: Yada's AI answers a Cardano question with live data (read-only, needs `ANTHROPIC_API_KEY`) |
| `GET /api/agent/channel` | Free: what Yada holds for the channel named in `x-yada-channel` |

An unpaid request gets `402 Payment Required` with the price: $0.01 in tUSDM or 1 ADA for staking and
quote, $0.80 in tUSDM or 5 ADA for `ask` (each answer costs Yada an AI call). The calling
agent signs a payment to Yada's treasury and retries; Yada's own facilitator verifies it, broadcasts it,
waits for it to be included in a block, then answers. A bad request (no question, bad amount) or a
missing service is refused before any payment is asked for. `app/scripts/agent-pays.ts` is a small agent
that does exactly this by hand.

**Payment channel (the cheap way).** Every Cardano payment has to move about 1 ADA (the minimum an
output must hold), so paying a data request on its own costs 1 ADA. Instead an agent opens a
[Yada channel](../spec/yada-channel.md) once, like leaving a deposit at a café and running a tab:

1. It locks ADA (at least 5, the kit uses 10) at the `yada_channel` script address for Yada's key,
   with an inline datum naming its ed25519 key, its address and a deadline at least 24 hours away.
   The free index (`GET /api/agent`) gives Yada's key hash, the script hash and the prices under `channel`.
2. With each request it sends `x-yada-channel: <tx id>#<index>` and
   `x-yada-voucher: <total lovelace>.<signature>`: a signature on the **total** owed so far, which only
   grows by the route's price. Prices are in dollars ($0.016 for staking and quote, $0.80 for `ask`),
   paid in ADA at the live ADA/USD rate: `perRequestLovelace` in the free index is today's ADA price,
   `perRequestUsd` the dollar price. The rate is checked hourly (CoinGecko, then Kraken; a wrong rate is
   ignored, `YADA_ADA_USD` fixes it). Yada accepts any price it asked for in the last day, so an agent
   that read the price earlier is not refused; the kit reads it again every hour. No transaction per request.
   The answer carries `x-yada-channel-paid` and `x-yada-channel-left`.
3. Yada keeps the highest voucher (`app/data/channels.json`, `YADA_DATA_DIR`) and cashes it on-chain
   before the deadline (it checks every 10 minutes and closes from 2 hours before; it stops serving a
   channel 3 hours before). The rest goes back to the agent's address in the same transaction.
4. If Yada never closes, the whole deposit goes back to the owner's address after the deadline
   (refund; anyone may send it, nobody can send it elsewhere).

**Agents from the site (no mnemonic).** On the app's **Agents** page a person connects their own
wallet, picks a budget and signs one transaction: a channel whose voucher key is a fresh key made in
their browser and whose owner address is their own, for 30 days. The page shows a token
(`yada_agent_...`: the key, the channel, Yada's key hash, the budget, the end date and Yada's URL)
once; the agent kit takes it as `YADA_AGENT_TOKEN`. The server never sees the key. Routes (wallet
mode, like `/api/me/*`): `POST /api/me/agents` lists the person's agents (read from the script
address, plus the ones Yada settled), `POST /api/me/agents/open` builds the open transaction for an
agent public key and a budget (5 to 1000 ADA), and `POST /api/me/agents/stop` stops one: the person's
wallet signs `Stop my Yada agent <tx id>#<index>` (CIP-30 `signData`), Yada takes no more vouchers
on it and settles it at once: it cashes the latest voucher, or with nothing paid signs a refund of
everything to the owner.

The agent's money never sits in a Yada file: if `channels.json` is lost, only Yada loses (it can't cash
vouchers it no longer has). A bad request, or a failure on Yada's side, is not charged: the voucher is
taken back. Yada's channel key is account 2 of `MNEMONIC` (the default treasury), so channels need
`MNEMONIC` and a built blueprint; without them the index shows `channel: null` and agents pay each
request with x402. `YADA_CHANNEL=off` turns channels off.

If a paid question fails after its x402 payment went through, the answer carries a one-time
`retry` ticket: send it in `x-yada-retry` to ask again without paying.

## Agent kit: MCP server, CLI and SDK (`agent-kit/`)

So other AI agents can buy from Yada in one step, `agent-kit/` pays through a Yada channel by default:
the first paid call locks 10 ADA (`YADA_CHANNEL_ADA`) for 72 hours (`YADA_CHANNEL_HOURS`), later calls
sign a voucher each, and a used-up or closed channel is replaced by a new one. Before locking anything
the kit rebuilds the channel script from the `yada_channel` validator bundled into it and Yada's key
hash, and refuses if Yada names another script. Its channels are kept in `~/.yada/channels.json`
(`YADA_CHANNEL_FILE`); `yada refund` (or `refund()` in the SDK) takes back any channel whose deadline
passed and that Yada did not close. When a Yada takes no channels, or with `YADA_CHANNEL=off`
(`--no-channel` in the CLI), it pays each request with [`@x402/fetch`](https://www.npmjs.com/package/@x402/fetch)
instead: in ADA only and never more than 5 ADA per payment (`YADA_MAX_ADA`). The kit pays with an agent token from the site (`YADA_AGENT_TOKEN`), else the wallet `AGENT_MNEMONIC` (or `MNEMONIC`), account
`AGENT_ACCOUNT` (default 0); Yada's address is `YADA_URL` (default: the live Yada, `https://heyyada.xyz`; use `http://localhost:5173` for a local one).

MCP server (tools `yada_routes`, `yada_staking_pools`, `yada_swap_quote`, `yada_ask`), for example in
Claude Code: `claude mcp add yada -e AGENT_MNEMONIC="..." -- npx -y -p yada-agent yada-mcp`, from the
[`yada-agent`](https://www.npmjs.com/package/yada-agent) npm package (add `-e YADA_URL=http://localhost:5173`
for a local Yada; from this repository: `node agent-kit/dist/mcp.js` after `just build`). The first paid call takes about 20 to 60 seconds while the channel lands in a
block; later ones answer right away.

```bash
just -f agent-kit/Justfile cli staking 3                 # or: npx -p yada-agent yada staking 3
just -f agent-kit/Justfile cli quote 25
just -f agent-kit/Justfile cli ask "Which pool has the best return?"
```

```ts
import { Yada } from "yada-agent";
const yada = new Yada();
const { data, payment, channel } = await yada.staking(3); // also: quote(10), ask("..."), routes()
console.log(data.pools, payment?.explorer, channel?.left); // also: channelStatus(), refund()
```

`just -f agent-kit/Justfile e2e` is the real end-to-end check: with Yada running (`just frontend`), the
MCP server, the CLI and the SDK each buy every paid route with a real preprod payment, and each payment
is looked up on-chain. If Yada refuses a payment at its check (Koios can lag right after an earlier
payment, so the wallet may pick a coin that is already spent), the kit waits 15 seconds and signs once more.

Checked on preprod on 12 Dec, with x402 per request (before the channel, and paid to the treasury of
the previous demo wallet): the CLI bought pool rankings in
[b4c916a9…f239](https://preprod.cardanoscan.io/transaction/b4c916a98b3bf4ad599898af3e35912448dfe47199c73a6c71ae898822daf239)
and the MCP server in
[4d01c74c…58e7](https://preprod.cardanoscan.io/transaction/4d01c74cb287ab0e27994603fa5909368218b26db2e2d0f3bcf5549e946c58e7).
