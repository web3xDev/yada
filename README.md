# Yada

**A friendly AI agent for Cardano. Chat to swap, stake and find the best yields.**

Yada turns plain words ("swap 10 ADA to USDM", "where should I stake?") into real Cardano
transactions. The money Yada works with sits in a smart wallet built with the
[Cardano contracts library](https://github.com/cardano-foundation/contracts-library), and an on-chain
guard script decides what Yada's agent key may do with it. Yada can help, but it cannot run off with the funds.

Yada has two doors:

- **For people:** a web app with a chat. Yada prepares each action and shows an offer card; nothing
  moves until the person taps Confirm.
- **For other AI agents:** paid data endpoints (staking pool rankings, live swap quotes) that agents buy
  per request with [x402](https://github.com/x402-foundation/x402) payments on Cardano.

Built for the Cardano DevX Hackathon. The demo runs on the **preprod** test network.

## Team

- Muhammed Alparslan Emanet · GitHub: [@web3xDev](https://github.com/web3xDev) · Website: [web3xdev.computer](https://www.web3xdev.computer/)

## How it works

```
person ──chat──▶ Yada app ──Claude + tools──▶ offer card ──Confirm──▶ transaction
                                                                     │
                     agent key signs ◀───────────────────────────────┘
                            │
             contracts-library smart wallet (holds the funds)
                            │  every spend must pass, on-chain:
                            ├─ yada_guard            (this repo)
                            └─ lovelace_spending_limit (contracts library)
```

The smart wallet's only member is Yada's agent key. On top of the library's multisig check, the wallet
runs two spender scripts on every spend (withdraw-zero pattern):

1. **`yada_guard`** (`on-chain/validators/yada_guard.ak`) lets value leave the wallet only
   - to the owner, or
   - into a Minswap V2 swap order whose canceller and receiver are the owner, whose minimum output is at
     most 1% below the price of the live pool (read as a reference input), with a capped batcher fee, or
   - to Yada's treasury, at most 0.3% of the swap.
2. **`lovelace_spending_limit`** (contracts library) caps how much ADA can leave per transaction (50 ADA).

So a compromised or confused agent can at worst make a fair swap that pays the owner. Paying a stranger,
swapping at a bad price, overcharging the fee or draining the wallet all fail on-chain. The full rules are
in [`spec/yada-guard.md`](spec/yada-guard.md).

Staking does not touch the smart wallet: Yada delegates the owner's own wallet, so their ADA never moves.

### The chat agent

`app/src/agent.ts` runs Claude with four tools: `get_balances`, `prepare_swap`, `find_staking_pools`,
`prepare_stake`. The prepare tools only create an offer; the app shows it and the person confirms
(`POST /api/confirm`). Pool rankings come from Koios (average return on stake over the last epochs,
margin, fixed cost, saturation, blocks made). Yada gives facts, not financial advice.

Without an `ANTHROPIC_API_KEY` the app falls back to a simple keyless mode that understands swaps,
staking and balances, so it can be tried without a key.

### The agent API (x402)

| Route | Returns |
|---|---|
| `GET /api/agent` | Free: the list of paid routes and prices |
| `GET /api/agent/staking?count=5` | Staking pools ranked by recent return |
| `GET /api/agent/quote?ada=10` | Live Minswap quote, ADA to tUSDM |

An unpaid request gets `402 Payment Required` with the price ($0.01 in tUSDM, or 1 ADA). The calling
agent signs a payment to Yada's treasury and retries; Yada's own facilitator verifies it, broadcasts it,
waits for it to be included in a block, then answers. `app/scripts/agent-pays.ts` is a small agent that
does exactly this.

## Run it

Needs [just](https://just.systems), Node.js 20+, [Aiken](https://aiken-lang.org) v1.1.x, and Java for
the Yaci devnet used by the end-to-end test.

```bash
just build      # compile validators, write blueprint/plutus.json, build the off-chain library, typecheck the app
just test       # Aiken tests, off-chain unit tests, app tests, then a local devnet end-to-end test
just frontend   # web app on http://localhost:5173 (landing page /, app /app, agent API /api/agent)
just clean
```

`just frontend` needs a deployed Yada wallet to do real transactions:

```bash
cp off-chain/.env.example off-chain/.env.local     # set MNEMONIC (a preprod test wallet)
just -f off-chain/Justfile setup 60                # deploy settings + wallet, deposit 60 test ADA
cp app/.env.example app/.env.local                 # optional: ANTHROPIC_API_KEY for the full chat
just frontend
```

Other useful targets:

```bash
just -f off-chain/Justfile swap 10        # the agent swaps 10 ADA from the wallet, paid to the owner
just -f off-chain/Justfile send-owner 3   # the agent sends 3 ADA back to the owner
just -f off-chain/Justfile steal 5        # the agent tries to pay a stranger: rejected by yada_guard
just -f app/Justfile agent-pays           # another agent buys data from the running app with x402
```

## Tests

- **Validator tests** (`on-chain/validators/yada_guard.test.ak`): about 20 unit tests and property tests.
  Accepted: fair swaps, token-to-ADA swaps, payments to the owner, fee within the cap. Rejected: thief as
  receiver or refund address, agent as canceller, unfair or zero minimum, too high batcher fee, missing or
  fake pool, fee above the cap, payment to a stranger, token theft, changed wallet state. Property tests check
  that any payment to a stranger fails and that slippage passes inside the window and fails outside it.
- **Off-chain unit tests** (`off-chain/src/yada.test.ts`): quotes, minimums, fees, datums.
- **Devnet end-to-end test** (`off-chain/src/yada.integration.test.ts`, run by `just test`): deploys the
  wallet on a fresh Yaci devnet with stand-in Minswap scripts, then checks that a fair swap and a payment
  to the owner succeed, and that paying a thief (`yada_guard`), spending 60 ADA (`lovelace_spending_limit`)
  and an unfair price (`yada_guard`) are each rejected by the right script.
- **App tests** (`app/test`): the Claude tool loop (mocked), the keyless mode, and the x402 402 response.

## Preprod deployment

Full record: [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json).

| Script | Hash |
|---|---|
| `yada_guard` (spender) | `6bd609dcd90302a51acbc89e68b9eb65e81566ce1c207f4ad82b31ed` |
| `lovelace_spending_limit` (contracts library) | `c67d188edb4d70f009b864049ff8f03bd839cb9e1f735142a9673785` |
| Smart wallet (contracts library) | `03123ea257e2fb736f1794659d9b2e8b075eae478e660cc82f46eeb1` |
| Settings policy (contracts library) | `5a7653573837dad9fd1fb99b0f622fa04943a96a87a7ce0ef27422e5` |

| Address | |
|---|---|
| Smart wallet | `addr_test1wqp3y04z2l30kum0z72xt8vm969swh4wg78xvrxg9arwavgqfdlfs` |
| Settings | `addr_test1wpd8v56h8qma4k0ar7uekrmz97syjsafd2r60nsw7f6z9egjvzepx` |
| Treasury | `addr_test1qqxk6e7cnpk773hdqlnw84ar4wtwqzldwyace9p2kjgqldc0rshzumdu6hnt8t7r0x2algw6vdrhqaq7e4wgkdu95ndqepy83t` |

Transactions:

| What | Transaction |
|---|---|
| Settings launched | [6dd7ff0c…43aa](https://preprod.cardanoscan.io/transaction/6dd7ff0c8ffc526b9a8acd4cb0960fd99a4b165a08feb4d804310e2aa3ca43aa) |
| Wallet minted | [5d4a3e42…fb0a](https://preprod.cardanoscan.io/transaction/5d4a3e4247ef319309b82045f07ba5c5c01e1fcbcd4e89a8e1f8033546b9fb0a) |
| 60 ADA deposited | [2ae60c29…dbed](https://preprod.cardanoscan.io/transaction/2ae60c297cb07a5ec69e58dd6a2eb7f56298f81876b8eb8a7ee666894258dbed) |
| Agent swaps 10 ADA (guard checked) | [dee1fb95…b38d](https://preprod.cardanoscan.io/transaction/dee1fb954d3e068bd791269902b74f2ab8da8d88670b1426f632b0d95cc7b38d) |
| Minswap batcher fills it, owner gets 6.209290 tUSDM | [1bcac17a…40ce](https://preprod.cardanoscan.io/transaction/1bcac17a56a93976c937ece1c91d9019c7ed769b7d0940817877a2118d8540ce) |
| Agent sends 3 ADA back to the owner | [0ccb2c53…7f3f](https://preprod.cardanoscan.io/transaction/0ccb2c536ac04cdb59656d2296ad24ab49e5306fe711f40e923cf205c7357f3f) |
| Another agent pays 1 ADA via x402 for staking data | [56859127…72ed](https://preprod.cardanoscan.io/transaction/56859127ab16997f0ec57d402e3a2e752490f0df2600fdb0e48bc6f7245772ed) |

Minswap V2 on preprod (used by the guard's parameters): order script
`da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a`, pool script
`d6ba9b7509eac866288ff5072d2a18205ac56f744bc82dcd808cb8fe`, pool and LP policy
`d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b`.

## Repository layout

```
yada/
├── on-chain/     Aiken: yada_guard validator, Minswap types and math, tests
├── off-chain/    MeshJS: Yada wallet library, CLI, devnet end-to-end test, deployments/
├── app/          Chat agent (Claude), web app, x402 agent API
├── devnet/       Yaci DevKit local chain for tests
├── blueprint/    CIP-57 blueprint (written by the on-chain build)
└── spec/         Protocol specification
```

The project was generated with [cardano-init](https://github.com/input-output-hk/cardano-init); see
[`AGENTS.md`](AGENTS.md) for how the components connect.

## Business model

- 0.3% per swap, capped in the contract. Staking and data are free for people.
- Other agents pay per request through x402.

## Credits

Yada builds on open-source work:

- [Cardano contracts library](https://github.com/cardano-foundation/contracts-library) (Aiken + MeshJS):
  smart wallet, settings, `lovelace_spending_limit`, withdraw-zero spender pattern
- [Aiken](https://aiken-lang.org), its standard library and [aiken-lang/fuzz](https://github.com/aiken-lang/fuzz)
- [MeshJS](https://meshjs.dev) for transaction building
- [Minswap V2](https://github.com/minswap/minswap-dex-v2): order and pool datum layouts and swap math
- [Koios](https://koios.rest): chain data and pool statistics
- [Yaci DevKit](https://devkit.yaci.xyz): local devnet
- [x402](https://github.com/x402-foundation/x402) (`@x402/core`, `@x402/cardano`): agent payments
- [Claude](https://docs.anthropic.com) via the Anthropic TypeScript SDK: the chat agent
- [cardano-init](https://github.com/input-output-hk/cardano-init): project scaffold

## Disclaimer

Demo software on a test network. Not financial advice.
