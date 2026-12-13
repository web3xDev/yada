<p align="center">
  <img src="assets/banner.jpg" alt="Yada: Say it. Yada does it." width="100%">
</p>

# Yada

**A friendly AI agent for Cardano. Chat to swap, stake and find the best yields.**

Using Cardano usually means knowing about pools, slippage, datums and batcher fees before you can do
anything. Yada takes that friction away. Say "swap 10 ADA to USDM" or "where should I stake?" and Yada
finds the pool, checks the live price, builds the transaction and shows it on a plain offer card. You tap
"Confirm and sign" in your own browser wallet (Eternl, Lace, ...), and that's it.

It is safe by design. The money sits in the person's own smart wallet, built with the
[Cardano contracts library](https://github.com/cardano-foundation/contracts-library), and an on-chain
guard script decides what may leave it. Even a signed move must pass the guard. Yada can help, but it
cannot run off with the funds.

**Yada is not just a chatbot.** To help people, it reads live chain data (staking returns, Minswap
prices) and reasons over it with AI. Other AI agents need exactly that, so Yada sells it to them: ranked
staking pools and live swap quotes for 0.1 ADA each, and answers from Yada's AI for 5 ADA (about $0.80).
Agents pay on Cardano itself, through a payment channel (lock a deposit once, sign a voucher per request)
or per request with [x402](https://github.com/x402-foundation/x402) (1 ADA a data request), using the
`yada-agent` SDK, CLI or MCP server. One engine, two sides: people use it for free, agents pay for it.

Built for the Cardano DevX Hackathon. Runs on the **preprod** test network.

## Business model

- **For people: free.** Chat, swap and stake, with no swap fee today. The guard caps any future swap fee
  on-chain at 0.3%.
- **Pro (coming soon):** $10 a month, paid in ADA or USDM, for scheduled swaps and better-pool alerts.
- **For agents:** a Yada payment channel on Cardano (10 ADA deposit, the rest comes back): about 0.1 ADA
  per data request, 5 ADA (about $0.80) per AI question; or x402 per request.

Details: [docs/business.md](docs/business.md).

## Team

- Muhammed Alparslan Emanet · GitHub: [@web3xDev](https://github.com/web3xDev) · Website: [web3xdev.computer](https://www.web3xdev.computer/)

## Architecture

Yada started as a hackathon chat demo and grew into a set of parts that each stand on their own: two
on-chain validators, a server that never holds a person's key, a payment channel and an x402 door for
other agents, and an npm kit those agents use.

```
  PEOPLE                                        OTHER AI AGENTS
  browser wallet (CIP-30)                       yada-agent: SDK · CLI · MCP server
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
| **Payment channel** | `yada_channel`, a one-way channel: an agent locks ADA once and signs a voucher for its running total with each request (0.1 ADA, below Cardano's ~1 ADA minimum output). Yada cashes the latest voucher before the deadline; if it never does, the agent takes everything back. | [`yada_channel.ak`](on-chain/validators/yada_channel.ak) · [`app/src/channel.ts`](app/src/channel.ts) · [spec](spec/yada-channel.md) |
| **x402 on Cardano** | Pay-per-request with [x402](https://github.com/x402-foundation/x402). Yada runs its own Cardano facilitator in process (verify, broadcast, wait for a block) over Koios. AI answers settle first; if one then fails, the agent gets a one-time retry ticket. | [`app/src/x402.ts`](app/src/x402.ts) · [docs](docs/agent-api.md) |
| **Agent kit** | The `yada-agent` npm package: SDK, CLI (`yada`) and MCP server (`yada-mcp`). Before locking ADA it rebuilds Yada's channel script from the validator bundled into it and refuses if the hash differs, so an agent never has to trust the address Yada names. | [`agent-kit/`](agent-kit/) · [README](agent-kit/README.md) |
| **On-topic chat guard** | Three layers in code, not only in the prompt: input checks with no AI call, a small pre-check model, and output checks. | [`app/src/guard.ts`](app/src/guard.ts) · [docs](docs/hosting.md) |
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
request with x402. The agent kit does both, from code, the `yada` CLI, or
`yada-mcp` in Claude and other MCP clients. Routes, prices and timing: [docs/agent-api.md](docs/agent-api.md).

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

| Address | |
|---|---|
| Smart wallet | `addr_test1wplescrku362udl8g0fadlmtxpdqtlfln0m3jkqqxm5fxngxpy3mg` |
| Settings | `addr_test1wzfn2zx62y308ndrhgkjqgxlqrh53m07kh78prv8xel4xjctzudzk` |
| Treasury | `addr_test1qqw4symkuk0lr9heegank5mk87u2s9ve6t4jr9ujr96a5v99qnku3szfl7tskhzdk9zz7hm6e5qf2g63jk3cg9ky2gxs3yclxm` |

`yada_channel` needs no deployment transaction: its address follows from the validator and Yada's key.
The free index `GET /api/agent` publishes Yada's key hash and the script hash.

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

- **Validators** (Aiken): 31 unit and property tests for `yada_guard`, 38 for `yada_channel`, plus 12 in
  `on-chain/lib/yada/`.
- **Devnet end-to-end:** deploys the wallet on a fresh Yaci devnet; a fair swap and a payment to the owner
  pass, while paying a thief, spending 60 ADA and an unfair price are each rejected by the right script.
- **Off-chain, app and agent kit:** unit tests for quotes and datums, the chat tool loop and on-topic guard,
  x402 payments, the payment channel (vouchers, replays, closing), and the SDK, CLI and MCP server.
- **Channel on a devnet:** real channels are opened, Yada closes one with the latest signed voucher and
  the rest goes back, another is refunded after its deadline, and cheating transactions are rejected.

## Repository layout

```
yada/
├── on-chain/     Aiken: yada_guard and yada_channel validators, Minswap types and math, tests
├── off-chain/    MeshJS: Yada wallet library, CLI, devnet end-to-end test, deployments/
├── app/          Next.js: web app (src/app), API, chat agent and guard, agent API (x402 + channel)
├── agent-kit/    yada-agent on npm: SDK, CLI (yada) and MCP server (yada-mcp) for agents that pay Yada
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
see [NOTICE](NOTICE). This covers every part of the repository, including the `yada-agent` SDK, CLI
and MCP server in `agent-kit/`. The open-source projects listed under *Credits* keep their own licenses.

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
- **Third-party services.** Yada relies on outside services such as Minswap, Koios, Anthropic and
  block explorers. We do not control them and are not responsible for their uptime, data or results.
- **No warranty.** Yada is provided "as is", without warranty of any kind, under the
  [Apache License 2.0](LICENSE). Use it at your own risk.
