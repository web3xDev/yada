<p align="center">
  <img src="app/public/img/og.jpg" alt="Yada: a friendly AI agent for Cardano. Humans chat to swap and stake; agents pay via x402, MCP, CLI and SDK." width="100%">
</p>

# Yada

**A friendly AI agent for Cardano. Chat to swap, stake and find the best yields.**

**Try it live: [heyyada.xyz](https://heyyada.xyz)** · Pitch deck: [docs/yada-pitch.pdf](docs/yada-pitch.pdf) · Intro video (80 s): [docs/yada-intro.mp4](docs/yada-intro.mp4)

**Cardano, without the hard parts.** Pools, slippage, datums, batcher fees: Yada handles them. Just say
"swap 10 ADA to USDM" or "where should I stake?". Yada finds the route, builds the transaction, and you
sign it in your own wallet (Eternl, Lace, ...). Your funds stay in your own smart wallet, built with the
[Cardano contracts library](https://github.com/cardano-foundation/contracts-library) and guarded
on-chain, so even Yada can only send them back to you or into a fair swap.

**More than a chatbot.** Behind the chat is an engine that reads live Cardano data and reasons over it
with AI. Yada sells that engine to other AI agents: staking rankings, live swap quotes and AI answers,
paid per request on Cardano through a payment channel or [x402](https://github.com/x402-foundation/x402),
with the `yada-agent` MCP server, CLI or SDK. People start using Yada for free; agents pay for its data
and inference.

Built for the Cardano DevX Hackathon. Runs on the **preprod** test network.

## Business model

- **For people: free to start.** Chat, swap and stake, within daily free limits, with no swap fee today. The guard caps any future swap fee
  on-chain at 0.3%.
- **Pro (coming soon):** $10 a month, paid in ADA or USDM, for higher daily limits, scheduled swaps and better-pool alerts.
- **For agents:** prices in dollars: $0.016 per data request, $0.80 per AI question, paid in ADA at the
  live ADA/USD rate through a Yada payment channel (10 ADA deposit, the rest comes back); or x402 per
  request, in USDM or ADA.

Details: [docs/business.md](docs/business.md). Pitch deck (users, architecture, revenue model, costs and break-even; source in [docs/pitch/](docs/pitch/)):
[docs/yada-pitch.pdf](docs/yada-pitch.pdf).

## Team

- Muhammed Alparslan Emanet · GitHub: [@web3xDev](https://github.com/web3xDev) · Website: [web3xdev.computer](https://www.web3xdev.computer/)

## Architecture

Yada started as a hackathon chat demo and grew into a set of parts that each stand on their own: two
on-chain validators, a server that never holds a person's key, a payment channel and an x402 door for
other agents, and an npm kit those agents use.

```
  PEOPLE                                        OTHER AI AGENTS
  browser wallet (CIP-30)                       yada-agent: MCP server · CLI · SDK
    │ chat              ▲ signs                   │ voucher or x402        ▲ data, answers
    ▼                   │                         ▼                        │
  ┌─────────────────────┴──────── Yada app (Next.js) ──────────────────────┴─┐
  │ chat agent: Claude + tools, on-topic guard     agent API: /api/agent/*   │
  │ builds unsigned transactions only              own x402 facilitator,     │
  │                                                keeps the latest voucher  │
  └──────┬───────────────────────────────────────────────────┬───────────────┘
         ▼ on-chain                                          ▼ on-chain
  person's smart wallet (contracts library)           yada_channel
  every spend passes yada_guard                       the agent's deposit: Yada cashes the
  and lovelace_spending_limit                         latest voucher, the rest goes back
```

| Part | What it does | Code · details |
|---|---|---|
| **Guarded smart wallet** | Funds sit in a [contracts-library](https://github.com/cardano-foundation/contracts-library) smart wallet. `yada_guard` lets value leave only to the owner, into a fair Minswap V2 swap that pays the owner, or as a fee capped at 0.3%. "Fair" is checked on-chain against the live pool, read as a reference input (at most 1% below its price), so no oracle is needed. `lovelace_spending_limit` caps ADA leaving per transaction (50 ADA). | [`on-chain/`](on-chain/) · [spec](spec/yada-guard.md) |
| **Non-custodial server** | The person's own wallet is the owner and only member of their Yada wallet. The server only builds unsigned transactions; the browser wallet signs. Even a signed move must pass the guard. (The shared demo wallet is the one exception: the server signs it, see [hosting](docs/hosting.md).) | [`app/src/user.ts`](app/src/user.ts) · [docs](docs/app.md) |
| **Payment channel** | `yada_channel`, a one-way channel: an agent locks ADA once and signs a voucher for its running total with each request (about 0.1 ADA, below Cardano's ~1 ADA minimum output; priced in dollars at the live ADA rate). Yada cashes the latest voucher before the deadline; if it never does, the agent takes everything back. | [`yada_channel.ak`](on-chain/validators/yada_channel.ak) · [`app/src/channel.ts`](app/src/channel.ts) · [spec](spec/yada-channel.md) |
| **x402 on Cardano** | Pay-per-request with [x402](https://github.com/x402-foundation/x402). Yada runs its own Cardano facilitator in process (verify, broadcast, wait for a block) over Koios. AI answers settle first; if one then fails, the agent gets a one-time retry ticket. | [`app/src/x402.ts`](app/src/x402.ts) · [docs](docs/agent-api.md) |
| **Agent kit** | The `yada-agent` npm package: MCP server (`yada-mcp`), CLI (`yada`) and SDK. Before locking ADA it rebuilds Yada's channel script from the validator bundled into it and refuses if the hash differs, so an agent never has to trust the address Yada names. | [`agent-kit/`](agent-kit/) · [README](agent-kit/README.md) · [npm](https://www.npmjs.com/package/yada-agent) |
| **Agent budget tokens** | On the Agents page a person gives an agent a budget (5 to 1,000 ADA, 30 days) without handing it a mnemonic. The browser makes a fresh agent key, the person's wallet signs the channel open once, and the agent gets a `yada_agent_…` token as `YADA_AGENT_TOKEN`. The server never sees that key. Leftover ADA can only go back to the owner's address (a contract rule). Stop is a CIP-30 signed message. | [`app/src/agents.ts`](app/src/agents.ts) · [spec](spec/yada-channel.md) |
| **USD prices for agents** | Agent prices are set in dollars and charged in ADA at the live rate (CoinGecko, then Kraken), refreshed hourly, with a fallback rate if neither answers. | [`app/src/price.ts`](app/src/price.ts) |
| **On-topic chat guard** | Three layers in code, not only in the prompt: input checks with no AI call, a small pre-check model, and output checks. | [`app/src/guard.ts`](app/src/guard.ts) · [docs](docs/hosting.md) |
| **Free plan limits** | Per UTC day: 10 AI messages for a guest, 30 with a wallet, 40 per IP address, 10 transactions, and a $5 AI spend cap for the whole server. Past the cap, the chat runs without AI until the next day. | [`app/src/limits.ts`](app/src/limits.ts) · [docs](docs/hosting.md) |
| **Runs with zero keys** | Without `ANTHROPIC_API_KEY`, a local copy forwards chat and wallet requests to the hosted Yada (`YADA_LIVE_URL`), or falls back to a simulated chat; chain data comes from public Koios. Anyone can try it with no keys, and the AI cost stays on the server. | [`app/src/live.ts`](app/src/live.ts) · [docs](docs/hosting.md) |
| **Devnet end-to-end tests** | CI starts a fresh Yaci devnet, deploys the wallet and shows that paying a thief, spending 60 ADA and an unfair price are each rejected by the right script; it also opens, closes and refunds real channels. | [`devnet/`](devnet/) · [docs](docs/tests.md) |

The on-chain code reaches the rest only through a CIP-57 blueprint (`blueprint/plutus.json`, written by
the on-chain build), local endpoints only through `.env`, and agents reach the app only over HTTP
([`AGENTS.md`](AGENTS.md)). Every validator has a Markdown spec in [`spec/`](spec/) that the code is
reviewed against.

### For people: the guarded wallet

```
person ──chat──▶ Yada app ──Claude + tools──▶ offer card ──Confirm and sign──▶ unsigned transaction
                                                                              │
              person's own browser wallet signs ◀─────────────────────────────┘
                            │
             contracts-library smart wallet (holds the funds)
                            │  every spend must pass, on-chain:
                            ├─ yada_guard            (this repo)
                            └─ lovelace_spending_limit (contracts library)
```

So a compromised signer can only make swaps that pay the owner, within the per-transaction cap. Yada
charges no swap fee today; the guard caps any future fee on-chain. Staking does not touch the smart
wallet: Yada delegates the owner's own wallet.

### For agents: a tab, paid on-chain

An agent opens a channel once (like leaving a deposit at a café and running a tab), then pays each
request with a signed voucher instead of a transaction. Agents that don't want a channel pay each
request with x402. The agent kit does both, from
`yada-mcp` in Claude and other MCP clients, the `yada` CLI, or code. Routes, prices and timing: [docs/agent-api.md](docs/agent-api.md). For AI agents reading the site: [heyyada.xyz/SKILL.md](https://heyyada.xyz/SKILL.md) and [heyyada.xyz/llms.txt](https://heyyada.xyz/llms.txt) ([source](app/public/)).

```bash
# token from "Connect an agent" in the Yada app; package: yada-agent on npm
claude mcp add yada -e YADA_AGENT_TOKEN="yada_agent_..." -- npx -y -p yada-agent yada-mcp
```

More detail: [the web app and chat agent](docs/app.md) · [agent API and agent kit](docs/agent-api.md) ·
[hosting and demo wallet](docs/hosting.md) · [tests](docs/tests.md).

## Run it

Needs [just](https://just.systems), Node.js 20.9+, [Aiken](https://aiken-lang.org) v1.1.x, and Java for
the Yaci devnet used by the end-to-end test.

```bash
just build      # compile validators, write blueprint/plutus.json, build off-chain library and app
just test       # Aiken tests, off-chain, app and agent kit tests, then a local devnet end-to-end test
just frontend   # web app on http://localhost:5173 against preprod (landing /, app /app, agent API /api/agent)
just clean
```

No AI key is needed: without one, the local app hands the chat to the hosted Yada, or answers with a
simulated chat (with a banner). See [docs/hosting.md](docs/hosting.md).

Open http://localhost:5173/app, connect a preprod wallet with test ADA (from the
[preprod faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)) and set up a Yada wallet on the
Wallet page.

**Settings (all optional).** Each part has a `.env.example`: [`.env.example`](.env.example) (shared,
network), [`app/.env.example`](app/.env.example) and [`off-chain/.env.example`](off-chain/.env.example).

```bash
cp app/.env.example app/.env.local   # DEMETER_API_KEY: preprod provider key (recommended; without it: public Koios)
                                     # KOIOS_API_KEY: alternative, a Koios key for higher rate limits
                                     # ANTHROPIC_API_KEY: run the AI on your machine
```

**Preprod provider.** [Demeter](https://demeter.run) is the recommended provider: put its preprod key in
`DEMETER_API_KEY`. As an alternative, a free [Koios](https://koios.rest) API key in `KOIOS_API_KEY` is sent
as a Bearer token to `preprod.koios.rest`. With neither, Yada uses Koios's public tier, so it still runs.

## Preprod deployment

Full record: [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json). Minswap script
hashes: [docs/deployment.md](docs/deployment.md).

| Script | Hash |
|---|---|
| `yada_guard` (spender) | `c23aceb98e0118e95d3bd1a587bc4aa22d913d39c708ba87866f5ed2` |
| `lovelace_spending_limit` (contracts library) | `0e1b72dcc41f055a028385fedee24f8decdbde9d4bbd11fb95a5d80f` |
| Smart wallet (contracts library) | `7f986076e474ae37e743d3d6ff6b305a05fd3f9bf719580036e8934d` |
| Settings policy (contracts library) | `933508da5122f3cda3ba2d2020df00ef48edfeb5fc708d87367f534b` |
| `yada_channel` (agent payment channel) | `480687f7da984d50d658ac98eba192e138df7a332756d3a18cb1f4e6` |

| Policy ID | Token |
|---|---|
| `7f986076e474ae37e743d3d6ff6b305a05fd3f9bf719580036e8934d` | Wallet token `YADA` (smart wallet), minted in [846f2092…72c2](https://preprod.cardanoscan.io/transaction/846f209270e0887f6ad1cbae6bac89043d0ddd38e7e468ed7185cc05f86072c2) |
| `933508da5122f3cda3ba2d2020df00ef48edfeb5fc708d87367f534b` | Settings token `settings`, minted in [a70e3600…a243](https://preprod.cardanoscan.io/transaction/a70e3600bd6fccd1226f3c63f8d75dd6e81c10866fa05372acc6fd11dccba243) |

| Address | |
|---|---|
| Smart wallet | `addr_test1wplescrku362udl8g0fadlmtxpdqtlfln0m3jkqqxm5fxngxpy3mg` |
| Settings | `addr_test1wzfn2zx62y308ndrhgkjqgxlqrh53m07kh78prv8xel4xjctzudzk` |
| Payment channel (`yada_channel`) | `addr_test1wpyqdplhm2vy65xktzkf36apjtsn3hm6xvn4d5ap3jclfesa2t6jc` |
| Treasury | `addr_test1qqw4symkuk0lr9heegank5mk87u2s9ve6t4jr9ujr96a5v99qnku3szfl7tskhzdk9zz7hm6e5qf2g63jk3cg9ky2gxs3yclxm` |

`yada_channel` needs no deployment transaction: its address follows from the validator and Yada's key.
The hash and address above are the validator applied to Yada's channel key
`1d581376e59ff196f9ca3b3b53763fb8a81599d2eb2197921975da30` (the treasury's key). The free index
`GET /api/agent` publishes the key hash and script hash the running Yada uses.

Transactions:

| What | Transaction |
|---|---|
| Settings launched | [a70e3600…a243](https://preprod.cardanoscan.io/transaction/a70e3600bd6fccd1226f3c63f8d75dd6e81c10866fa05372acc6fd11dccba243) |
| Wallet minted | [846f2092…72c2](https://preprod.cardanoscan.io/transaction/846f209270e0887f6ad1cbae6bac89043d0ddd38e7e468ed7185cc05f86072c2) |
| 50 ADA deposited | [c4532a91…2033](https://preprod.cardanoscan.io/transaction/c4532a91762c1e2b5edba13ac3258fe7c8e456f33062922dc9245c14d39d2033) |
| Agent swaps 5 ADA for tUSDM (guard checked) | [bda40881…4919](https://preprod.cardanoscan.io/transaction/bda4088121e338ba0d2c6ec636f73a1f11c7a9105b20a3eb6b7d46af36024919) |
| Agent sends 2 ADA back to the owner | [66872e2c…4be1](https://preprod.cardanoscan.io/transaction/66872e2c3f45a165e7acc9936aeaa12c73483648092a1424e689686e210a4be1) |
| Agent tries to pay a stranger 2 ADA | rejected by `yada_guard` (`c23aceb9…`), not submitted |

## Tests

`just test` runs everything, including the devnet end-to-end test. Details: [docs/tests.md](docs/tests.md).

- **Validators** (Aiken): 31 unit and property tests for `yada_guard`, 44 for `yada_channel`, plus 12 in
  `on-chain/lib/yada/`.
- **Devnet end-to-end:** deploys the wallet on a fresh Yaci devnet; a fair swap and a payment to the owner
  pass, while paying a thief, spending 60 ADA and an unfair price are each rejected by the right script.
- **Off-chain, app and agent kit:** unit tests for quotes and datums, the chat tool loop and on-topic guard,
  x402 payments, the payment channel (vouchers, replays, closing), and the MCP server, CLI and SDK.
- **Channel on a devnet:** real channels are opened, Yada closes one with the latest signed voucher and
  the rest goes back, another is refunded after its deadline, and cheating transactions are rejected.

## Repository layout

```
yada/
├── on-chain/     Aiken: yada_guard and yada_channel validators, Minswap types and math, tests
├── off-chain/    MeshJS: Yada wallet library, CLI, devnet end-to-end test, deployments/
├── app/          Next.js: web app (src/app), API, chat agent and guard, agent API (x402 + channel)
├── agent-kit/    yada-agent on npm: MCP server (yada-mcp), CLI (yada) and SDK for agents that pay Yada
├── devnet/       Yaci DevKit local chain for tests
├── blueprint/    CIP-57 blueprint (written by the on-chain build)
├── spec/         Protocol specification
├── docs/         Longer guides linked from this README
├── assets/       README banner
└── Dockerfile, render.yaml   Hosting (live demo on Railway)
```

The project was generated with [cardano-init](https://github.com/input-output-hk/cardano-init); see
[`AGENTS.md`](AGENTS.md) for how the components connect.

## Credits

Yada builds on open-source work:

- [Cardano contracts library](https://github.com/cardano-foundation/contracts-library) (Aiken + MeshJS):
  smart wallet, settings, `lovelace_spending_limit`, withdraw-zero spender pattern
- [Aiken](https://aiken-lang.org), its standard library and [aiken-lang/fuzz](https://github.com/aiken-lang/fuzz)
- [MeshJS](https://meshjs.dev) for transaction building
- [Minswap V2](https://github.com/minswap/minswap-dex-v2): order and pool datum layouts and swap math
  (Yada mirrors only the public on-chain data layouts and the constant-product formula; no Minswap
  code is copied)
- [Koios](https://koios.rest): chain data and pool statistics
- [Yaci DevKit](https://devkit.yaci.xyz): local devnet
- [x402](https://github.com/x402-foundation/x402) (`@x402/core`, `@x402/cardano`): agent payments
- [Claude](https://docs.anthropic.com) via the Anthropic TypeScript SDK: the chat agent
- [Next.js](https://nextjs.org) and React: the web server behind the app and the API
- [cardano-init](https://github.com/input-output-hk/cardano-init): project scaffold

## License

Yada is licensed under the [Apache License 2.0](LICENSE). Copyright 2026 Muhammed Alparslan Emanet;
see [NOTICE](NOTICE). This covers every part of the repository, including the `yada-agent` MCP server, CLI
and SDK in `agent-kit/`. The open-source projects listed under *Credits* keep their own licenses.

## Disclaimer

Yada is a hackathon demo. Please read this before you use it.

- **Test network only.** Yada runs only on Cardano's preprod test network. The test ADA and tokens it
  uses have no real value.
- **Not advice.** Nothing Yada says is financial, investment, tax or legal advice. Prices, yields and
  pool data are for information only and may be late or wrong.
- **AI can make mistakes.** Yada's answers come from an AI model. Always check the amounts, addresses
  and fees in your wallet before you sign.
- **You sign in your own wallet.** Yada never holds your keys. Every transaction from your wallet is
  shown to you and signed by you. A signed transaction cannot be undone.
- **Shared demo vault.** The demo vault is one shared test wallet used by everyone trying the app. Its
  agent key can only spend within limits set by a smart contract. Never send anything of value to it.
- **Limited abuse protection.** The chat guard and the free plan's limits reduce misuse but are not
  complete protection. See [Known limits and next steps](docs/hosting.md#known-limits-and-next-steps).
- **Third-party services.** Yada relies on outside services such as Minswap, Koios, Anthropic and
  block explorers. We do not control them and are not responsible for their uptime, data or results.
- **No warranty.** Yada is provided "as is", without warranty of any kind, under the
  [Apache License 2.0](LICENSE). Use it at your own risk.
