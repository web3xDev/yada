# The agent API (x402) and the agent kit

| Route | Returns |
|---|---|
| `GET /api/agent` | Free: the list of paid routes and prices |
| `GET /api/agent/staking?count=5` | Staking pools ranked by recent return |
| `GET /api/agent/quote?ada=10&token=MIN` | Live Minswap quote, ADA to tUSDM (default) or MIN |
| `GET /api/agent/ask?q=...` | Paid inference: Yada's AI answers a Cardano question with live data (read-only, needs `ANTHROPIC_API_KEY`) |
| `GET /api/agent/credits` | Paid (10 ADA): a pack of 100 prepaid credits, answered as a token |
| `GET /api/agent/credits/balance` | Free: prepaid credits left on the token in `x-yada-credits` |

An unpaid request gets `402 Payment Required` with the price: $0.01 in tUSDM or 1 ADA for staking and
quote, $0.80 in tUSDM or 5 ADA for `ask` (each answer costs Yada an AI call). The calling
agent signs a payment to Yada's treasury and retries; Yada's own facilitator verifies it, broadcasts it,
waits for it to be included in a block, then answers. A bad request (no question, bad amount) or a
missing service is refused before any payment is asked for. `app/scripts/agent-pays.ts` is a small agent
that does exactly this by hand.

**Prepaid credits.** Every Cardano payment has to move about 1 ADA (the minimum an output must hold),
so paying a data request on its own costs 1 ADA. Instead an agent can buy a pack once:
`GET /api/agent/credits` costs 10 ADA through the same x402 flow and answers
`{ token, credits: 100 }`. The agent then sends the token in the `x-yada-credits` header with any paid
route; each request takes its credits and needs no payment of its own, and the answer carries
`x-yada-credits-left`. Staking and quote take 1 credit (about 0.1 ADA); `ask` takes 50 (about $0.80), so a pack holds two questions, or one question and fifty data requests.
The free index lists this under `credits.perRequest`. A token with fewer credits left than a route takes
is left alone and the route asks for payment.
A bad request or a failure on Yada's side does not take a credit. When the credits run out, the route
answers the usual 402 again. Yada stores only a hash of each token (`app/data/credits.json`,
`YADA_DATA_DIR`); `YADA_CREDITS_PER_PACK` changes the pack size. The agent must trust Yada to honour the
token; a trustless version of the same idea is a one-way payment channel (for example
[Konduit](https://github.com/cardano-lightning) from the Cardano Lightning work, or Hydra), a natural
next step once those are ready for x402.

## Agent kit: SDK, CLI and MCP server (`agent-kit/`)

So other AI agents can buy from Yada in one step, `agent-kit/` wraps the agent API with
[`@x402/fetch`](https://www.npmjs.com/package/@x402/fetch): on a 402 it signs the Cardano payment,
retries, and returns the data with the payment's transaction. It uses prepaid credits by default: the
first paid call buys a pack (10 ADA for 100 credits), later calls spend their credits (1, or 50 for `ask`), and the token is
kept in `~/.yada/credits.json` (`YADA_CREDITS_FILE`); `YADA_CREDITS=off` (or `--no-credits` in the CLI)
pays every request on its own instead. It pays in ADA only and never more than 10 ADA per payment
(`YADA_MAX_ADA`). The wallet is `AGENT_MNEMONIC` (or `MNEMONIC`), account
`AGENT_ACCOUNT` (default 0); Yada's address is `YADA_URL` (default `http://localhost:5173`).

```ts
import { Yada } from "yada-agent";
const yada = new Yada();
const { data, payment, credits } = await yada.staking(3); // also: quote(10), ask("..."), routes()
console.log(data.pools, payment?.explorer, credits?.left); // credits: buyCredits(), creditsLeft()
```

```bash
just -f agent-kit/Justfile cli staking 3                 # or: yada staking 3 (after npm link)
just -f agent-kit/Justfile cli quote 25
just -f agent-kit/Justfile cli ask "Which pool has the best return?"
```

MCP server (tools `yada_routes`, `yada_staking_pools`, `yada_swap_quote`, `yada_ask`), for example in
Claude Code: `claude mcp add yada -e YADA_URL=http://localhost:5173 -e AGENT_MNEMONIC="..." -- node agent-kit/dist/mcp.js`
(after `just build`). A paid call takes about 20 to 60 seconds while the payment lands in a block.

`just -f agent-kit/Justfile e2e` is the real end-to-end check: with Yada running (`just frontend`), the
SDK, the CLI and the MCP server each buy every paid route with a real preprod payment, and each payment
is looked up on-chain. If Yada refuses a payment at its check (Koios can lag right after an earlier
payment, so the wallet may pick a coin that is already spent), the kit waits 15 seconds and signs once more.

Checked on preprod: the CLI bought pool rankings in
[b4c916a9…f239](https://preprod.cardanoscan.io/transaction/b4c916a98b3bf4ad599898af3e35912448dfe47199c73a6c71ae898822daf239)
and the MCP server in
[4d01c74c…58e7](https://preprod.cardanoscan.io/transaction/4d01c74cb287ab0e27994603fa5909368218b26db2e2d0f3bcf5549e946c58e7).
