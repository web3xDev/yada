<p align="center">
  <img src="assets/banner.jpg" alt="Yada: Say it. Yada does it." width="100%">
</p>

# Yada

**A friendly AI agent for Cardano. Chat to swap, stake and find the best yields.**

Yada turns plain words ("swap 10 ADA to USDM", "swap 10 ADA to MIN", "where should I stake?") into real Cardano
transactions. The money sits in the person's own smart wallet, built with the
[Cardano contracts library](https://github.com/cardano-foundation/contracts-library), and an on-chain
guard script decides what may leave it. The person signs every move in their own browser wallet, and even
a signed move must pass the guard. Yada can help, but it cannot run off with the funds.

Yada has two doors:

- **For people:** a web app with a chat. Connect any CIP-30 wallet (Eternl, Lace, ...); Yada shows an
  offer card and nothing moves until you tap "Confirm and sign" and sign it in your wallet.
- **For other AI agents:** paid endpoints (staking pool rankings, live swap quotes, answers from Yada's
  AI) bought with [x402](https://github.com/x402-foundation/x402) payments on Cardano: 10 ADA buys 100 credits; a data request takes 1, a question to Yada's AI 30 (about $0.50).

Built for the Cardano DevX Hackathon. Runs on the **preprod** test network.

## Team

- Muhammed Alparslan Emanet · GitHub: [@web3xDev](https://github.com/web3xDev) · Website: [web3xdev.computer](https://www.web3xdev.computer/)

## How it works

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

Each person gets their own Yada wallet, and its only member is their own key: Yada's server only builds
unsigned transactions and holds no key of theirs. Every spend must pass two scripts:

1. **`yada_guard`** (`on-chain/validators/yada_guard.ak`) lets value leave only to the owner, into a
   fair Minswap V2 swap that pays the owner (at most 1% below the live pool price), or as a Yada fee.
   Yada charges no swap fee today; the guard caps any future fee on-chain at 0.3% of the swap.
2. **`lovelace_spending_limit`** (contracts library) caps ADA leaving per transaction (50 ADA).

So a compromised signer can only make swaps that pay the owner, within the per-transaction cap.

**Known limit (found 12 Dec, not yet fixed on-chain):** the guard checks the price against the first
genuine Minswap pool that holds the order's LP token, but it does not check that this pool's pair matches
the order. On preprod there is already a genuine pool that trades the ADA/MIN *LP token* itself. A
compromised signer could point the guard at such a pool and pass a swap with an unfair minimum. The owner
still gets the proceeds and losses stay within the 50 ADA cap, but the "at most 1% below the live price"
promise does not hold in that case. Yada's own off-chain code picks the right pool (checks the pair). The
on-chain fix is to derive the LP token name from the pool's pair and compare. Staking does not touch the
smart wallet: Yada delegates the owner's own wallet. Full rules: [`spec/yada-guard.md`](spec/yada-guard.md).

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

Full record: [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json). Retired first
wallet and Minswap script hashes: [docs/deployment.md](docs/deployment.md).

| Script | Hash |
|---|---|
| `yada_guard` (spender) | `d7d3d27e0b741b7ea1993db68111bfbc26967e82bae488aad8c1c76d` |
| `lovelace_spending_limit` (contracts library) | `ec4f5ce53861c60c420cc8285e5a0aac9e8602e81dce4ba29339b334` |
| Smart wallet (contracts library) | `13dedf600c9875ecb2b9cf836ef5e9fbe5e707fbd7071c5e3c6eeb64` |
| Settings policy (contracts library) | `bf9bd06d6f67d323c32a951fe48144c28c16f32e557b78f4c1ad1b10` |

| Address | |
|---|---|
| Smart wallet | `addr_test1wqfaahmqpjv8tm9jh88cxmh4a8a7tec8l0tsw8z783hwkeq60j75m` |
| Settings | `addr_test1wzleh5rddanaxg7r9223leypgnpgc9hn9e2hk785cxk3kyq6czwer` |
| Treasury | `addr_test1qrwzx8cq2cv9fpcz3lwxg74ms8krds2l3maurnd8qmtc4ms9txxsc2x5t35utu62jv7cz2flk5t3sqyq47mung32gvrskccfrh` |

Transactions:

| What | Transaction |
|---|---|
| Settings launched | [46d77efc…1839](https://preprod.cardanoscan.io/transaction/46d77efc82ae46e5061f4b081cbafeb6c6c9299b549f9a6b6e9b7e5026361839) |
| Wallet minted | [f8f8d235…20c0](https://preprod.cardanoscan.io/transaction/f8f8d235a34caa5a24f37d7dc9fe6caed86dc8caa2f07675f33c97f03f6120c0) |
| 50 ADA deposited | [81439487…48a6](https://preprod.cardanoscan.io/transaction/81439487346e3d92803e2bab35b1cf216c9d0e18967b1c580138d4aeeb0e48a6) |
| Agent sends 2 ADA back to the owner | [31539cfe…9fad](https://preprod.cardanoscan.io/transaction/31539cfe77783284a90e3a64ec5e669e48514946577f79b0e3087105d5259fad) |
| Agent tries to pay a stranger 2 ADA | rejected by `yada_guard` (`d7d3d27e…`), not submitted |
| Agent swaps 10 ADA for tUSDM (guard checked) | [5aecce08…7773](https://preprod.cardanoscan.io/transaction/5aecce0899b83cd3bb37dc739842875c6e92bbf2325a60039666bec356917773) |

## Tests

`just test` runs everything, including the devnet end-to-end test. Details: [docs/tests.md](docs/tests.md).

- **Validators** (Aiken): 27 unit and property tests for `yada_guard`, plus 11 in `on-chain/lib/yada/`.
- **Devnet end-to-end:** deploys the wallet on a fresh Yaci devnet; a fair swap and a payment to the owner
  pass, while paying a thief, spending 60 ADA and an unfair price are each rejected by the right script.
- **Off-chain, app and agent kit:** unit tests for quotes and datums, the chat tool loop, x402 payments,
  prepaid credits, and the SDK, CLI and MCP server.

## Keeping the chat on topic (demo-level)

The hosted chat only talks about Yada and Cardano and politely declines anything else; messages are short
and capped. This is a demo-level guard: an AI can sometimes be talked past its instructions. A production
Yada would add a separate checker model, per-wallet limits and a hard spending cap.
Details: [docs/hosting.md](docs/hosting.md).

## Repository layout

```
yada/
├── on-chain/     Aiken: yada_guard validator, Minswap types and math, tests
├── off-chain/    MeshJS: Yada wallet library, CLI, devnet end-to-end test, deployments/
├── app/          Next.js: web app (src/app), API and chat agent (src), x402 agent API
├── agent-kit/    SDK, CLI (yada) and MCP server (yada-mcp) for agents that pay Yada
├── devnet/       Yaci DevKit local chain for tests
├── blueprint/    CIP-57 blueprint (written by the on-chain build)
├── spec/         Protocol specification
├── docs/         Longer guides linked from this README
├── assets/       README banner
└── Dockerfile, render.yaml   Hosting (live demo on Railway)
```

The project was generated with [cardano-init](https://github.com/input-output-hk/cardano-init); see
[`AGENTS.md`](AGENTS.md) for how the components connect.

## Business model

- **For people: free.** Chat, swap and stake, with no swap fee today. The guard caps any future swap fee
  on-chain at 0.3%.
- **Pro (coming soon):** $5 a month, paid in ADA or USDM, for scheduled swaps and better-pool alerts.
- **For agents:** x402 on Cardano, 10 ADA buys 100 credits: about 0.1 ADA per data request, 3 ADA (about $0.50) per AI question.

Details: [docs/business.md](docs/business.md).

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
