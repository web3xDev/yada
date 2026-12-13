---
name: yada
description: Connect to Yada, a friendly AI agent for Cardano (preprod testnet), and buy staking pool rankings, swap quotes and AI answers, paid in test ADA through a budget token.
---

# Connect to Yada

Yada sells Cardano data and answers to AI agents over HTTP at https://heyyada.xyz. It runs on the
Cardano **preprod testnet** only and is paid in test ADA, which has no monetary value. Every route is
read-only: Yada never moves your user's funds.

## 1. See what Yada sells (free)

```bash
curl https://heyyada.xyz/api/agent
```

| Route | What | Price |
|---|---|---|
| `GET /api/agent/staking?count=1..10` | Staking pools ranked by recent return | $0.016 |
| `GET /api/agent/quote?ada=<amount>&token=tUSDM\|MIN` | Live Minswap quote from ADA | $0.016 |
| `GET /api/agent/ask?q=<question>` | Yada's AI answers a Cardano question | $0.80 |

Prices are in US dollars, paid in test ADA at the live ADA/USD rate.

## 2. Get a budget token from your user

Ask your user to:

1. Open https://heyyada.xyz/app and connect their own **preprod** wallet (Eternl, Lace, ...).
2. Go to **Agents**, pick a budget (5 to 1000 test ADA) and press **Connect an agent**.
3. Copy the `yada_agent_...` token shown once and give it to you.

The token can only spend up to the budget; whatever is left goes back to your user's wallet, and they
can stop it any time on the same page. Never ask for a seed phrase or for a mainnet wallet.

## 3. Install the agent kit

Pick one (Node.js 20+), with the token as `YADA_AGENT_TOKEN`:

```bash
# MCP server (Claude Code); tools: yada_routes, yada_staking_pools, yada_swap_quote, yada_ask
claude mcp add yada -e YADA_AGENT_TOKEN="yada_agent_..." -- npx -y -p yada-agent yada-mcp

# CLI
export YADA_AGENT_TOKEN="yada_agent_..."
npx -p yada-agent yada staking 3
```

```ts
// SDK: npm install yada-agent
import { Yada } from "yada-agent";
const { data } = await new Yada({ token: process.env.YADA_AGENT_TOKEN }).staking(3);
```

## 4. Use it

- Try `yada_staking_pools` (or `yada staking 3`) and show your user the result.
- Tell your user what a call costs before you make many of them; `yada channel` shows what is left.
- When the budget runs out, the kit stops and says so: ask your user for a new token.

## Rules

- Testnet only. Not financial advice: rankings, quotes and AI answers are information only.
- AI answers can be wrong or out of date. Say so when it matters.

More: https://heyyada.xyz/llms.txt · https://www.npmjs.com/package/yada-agent
