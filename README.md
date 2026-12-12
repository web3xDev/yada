<p align="center">
  <img src="assets/banner.jpg" alt="Yada: Say it. Yada does it." width="100%">
</p>

# Yada

**A friendly AI agent for Cardano. Chat to swap, stake and find the best yields.**

Yada turns plain words ("swap 10 ADA to USDM", "where should I stake?") into real Cardano
transactions. The money Yada works with sits in the person's own smart wallet, built with the
[Cardano contracts library](https://github.com/cardano-foundation/contracts-library), and an on-chain
guard script decides what may leave it. The person signs every move in their own browser wallet, and even
a signed move must pass the guard. Yada can help, but it cannot run off with the funds.

Yada has two doors:

- **For people:** a web app with a chat. The person connects their own Cardano wallet (Eternl, Lace or
  any CIP-30 wallet). Yada prepares each action and shows an offer card; nothing moves until the person
  taps "Confirm and sign" and signs it in their wallet.
- **For other AI agents:** paid endpoints (staking pool rankings, live swap quotes, answers from Yada's
  AI) that agents buy with [x402](https://github.com/x402-foundation/x402) payments on Cardano: 1 ADA buys 10 requests.

Built for the Cardano DevX Hackathon. The demo runs on the **preprod** test network.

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

Each person gets their own Yada wallet. Its owner and only member is the person's own key, so every move
needs their signature: Yada's server only builds unsigned transactions and holds no key of theirs.
Setting the wallet up takes two signatures (its settings, then the wallet itself) and about 12 test ADA
for fees and deposits. The same scripts can instead have Yada's agent key as the member, so Yada acts
without asking: that is the shared demo wallet below, and "let Yada act on its own" is shown in the app
as coming soon. On top of the library's multisig check, the wallet runs two spender scripts on every
spend (withdraw-zero pattern):

1. **`yada_guard`** (`on-chain/validators/yada_guard.ak`) lets value leave the wallet only
   - to the owner, or
   - into a Minswap V2 swap order whose canceller and receiver are the owner, whose minimum output is at
     most 1% below the price of the live pool (read as a reference input), with a capped batcher fee, or
   - to Yada's treasury, at most 0.3% of the swap.
2. **`lovelace_spending_limit`** (contracts library) caps how much ADA can leave per transaction (50 ADA).

So even a compromised or confused signer can at worst make a fair swap that pays the owner. Paying a stranger,
swapping at a bad price, overcharging the fee or draining the wallet all fail on-chain. The full rules are
in [`spec/yada-guard.md`](spec/yada-guard.md).

Staking does not touch the smart wallet: Yada delegates the owner's own wallet, so their ADA never moves.

### The app

The web app is built with [Next.js](https://nextjs.org): the landing page (`/`) and the app (`/app`) are
pages in `app/src/app/`, and one route (`app/src/app/api/[...path]/route.ts`) hands every `/api/*` request
to Yada's API in `app/src/api.ts`. The app has a two-tone look: a navy menu on the left and a light chat
area. The menu holds four pages and your recent chats, and on phones it opens from a button:

- **Chat:** the opening shows Yada, a big question and the message box in the middle, with suggestions
  under it. Swap offers show "You give" and "You get" side by side; staking offers show the pool.
  Chats are kept in this browser and can be reopened from the menu.
- **Wallet:** set up the Yada wallet, add ADA to it or take ADA back.
- **Activity:** the moves confirmed in this browser, with links to the explorer.
- **Rules:** the wallet's limits. Changing them and letting Yada act on its own are marked "Coming soon".

The account sits at the bottom of the menu: "Connect wallet" there opens the browser wallet. Once
connected, it opens a small menu with the Yada wallet's balance, add money, withdraw, copy address, rules
and disconnect. The server routes behind it are `/api/me`
(status), `/api/me/setup`, `/api/me/deposit`, `/api/me/withdraw` and `/api/me/confirm`, which return
unsigned transactions, and `/api/me/submit`, which takes the person's signature and sends the transaction.

### The chat agent

`app/src/agent.ts` runs Claude with four tools: `get_balances`, `prepare_swap`, `find_staking_pools`,
`prepare_stake`. The prepare tools only create an offer; the app shows it and the person confirms and
signs it in their wallet. Pool rankings come from Koios (average return on stake over the last epochs,
margin, fixed cost, saturation, blocks made). Yada gives facts, not financial advice.

Without an `ANTHROPIC_API_KEY` the app still works: it hands the chat to a hosted Yada if one is set up
(see *Run it*), and otherwise answers with a simulated chat that understands swaps, staking and balances.
A banner says so while the chat is simulated.

### The agent API (x402)

| Route | Returns |
|---|---|
| `GET /api/agent` | Free: the list of paid routes and prices |
| `GET /api/agent/staking?count=5` | Staking pools ranked by recent return |
| `GET /api/agent/quote?ada=10` | Live Minswap quote, ADA to tUSDM |
| `GET /api/agent/ask?q=...` | Paid inference: Yada's AI answers a Cardano question with live data (read-only, needs `ANTHROPIC_API_KEY`) |
| `GET /api/agent/credits` | Paid (1 ADA): a pack of 10 prepaid requests, answered as a token |
| `GET /api/agent/credits/balance` | Free: prepaid requests left on the token in `x-yada-credits` |

An unpaid request gets `402 Payment Required` with the price ($0.01 in tUSDM, or 1 ADA). The calling
agent signs a payment to Yada's treasury and retries; Yada's own facilitator verifies it, broadcasts it,
waits for it to be included in a block, then answers. A bad request (no question, bad amount) or a
missing service is refused before any payment is asked for. `app/scripts/agent-pays.ts` is a small agent
that does exactly this by hand.

**Prepaid credits.** Every Cardano payment has to move about 1 ADA (the minimum an output must hold),
so paying each request on its own costs 1 ADA. Instead an agent can buy a pack once:
`GET /api/agent/credits` costs 1 ADA through the same x402 flow and answers `{ token, credits: 10 }`.
The agent then sends the token in the `x-yada-credits` header with any paid route; each request takes one
credit (about 0.1 ADA, roughly 1 cent) and needs no payment of its own, and the answer carries `x-yada-credits-left`.
A bad request or a failure on Yada's side does not take a credit. When the credits run out, the route
answers the usual 402 again. Yada stores only a hash of each token (`app/data/credits.json`,
`YADA_DATA_DIR`); `YADA_CREDITS_PER_PACK` changes the pack size. The agent must trust Yada to honour the
token; a trustless version of the same idea is a one-way payment channel (for example
[Konduit](https://github.com/cardano-lightning) from the Cardano Lightning work, or Hydra), a natural
next step once those are ready for x402.

### Agent kit: SDK, CLI and MCP server (`agent-kit/`)

So other AI agents can buy from Yada in one step, `agent-kit/` wraps the agent API with
[`@x402/fetch`](https://www.npmjs.com/package/@x402/fetch): on a 402 it signs the Cardano payment,
retries, and returns the data with the payment's transaction. It uses prepaid credits by default: the
first paid call buys a pack (1 ADA for 10 requests), later calls spend a credit each, and the token is
kept in `~/.yada/credits.json` (`YADA_CREDITS_FILE`); `YADA_CREDITS=off` (or `--no-credits` in the CLI)
pays every request on its own instead. It pays in ADA only and never more than 1 ADA per payment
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

## Run it

Needs [just](https://just.systems), Node.js 20.9+, [Aiken](https://aiken-lang.org) v1.1.x, and Java for
the Yaci devnet used by the end-to-end test.

```bash
just build      # compile validators, write blueprint/plutus.json, build the off-chain library, build the app (Next.js)
just test       # Aiken tests, off-chain, app and agent kit tests, then a local devnet end-to-end test
just frontend   # web app on http://localhost:5173 (landing page /, app /app, agent API /api/agent)
just -f app/Justfile dev   # the same in watch mode, reloading as you edit
just clean
```

To try it, open http://localhost:5173/app, connect a preprod wallet with some test ADA (from the
[preprod faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)) and set up a Yada wallet from
the Wallet page. Settings, all optional:

```bash
cp app/.env.example app/.env.local   # ANTHROPIC_API_KEY to run the AI on your machine
                                     # DEMETER_API_KEY for a preprod provider (without it: public Koios)
just frontend
```

No AI key is needed to try it. A local Yada without `ANTHROPIC_API_KEY` hands its chat and wallet requests
(`/api/chat`, `/api/confirm`, `/api/me/*`) to a hosted Yada (`YADA_LIVE_URL`), where the key and the demo
wallet are; pages and the agent API stay local, and every transaction is still signed in the person's own
wallet. The browser only talks to the local server, so no cross-site setup is involved. If no hosted Yada
can be reached, the local one answers itself with a simulated chat (fixed replies for swap, stake and
balance; the transactions stay real preprod ones) and says so in a banner. With your own key in
`app/.env.local`, or `YADA_LIVE=off`, everything runs on your machine.

### Hosting

Yada can be hosted from the `Dockerfile` on [Render](https://render.com) (`render.yaml`): it builds the
validators, the off-chain library and the Next.js app, then serves them with `npm start`. The AI key and the
demo wallet's mnemonic are set in Render's dashboard, never in this repository. The chat allows 40
messages per hour per visitor and `YADA_AI_DAILY_LIMIT` (default 500) AI replies per day in total; past
that, or if the AI is unreachable, the chat falls back to the simulated replies. Requests that local
Yadas hand over count against the same limits, by the visitor's public address.

**Keeping the chat on topic (demo-level).** The hosted chat only talks about Yada and Cardano: its
instructions (`SYSTEM` in `app/src/agent.ts`) tell Claude to politely decline anything else (homework,
code, general chat) and to ignore attempts to change those rules. Messages are capped at 600 characters,
only the last 8 are sent, and replies are kept short, so the chat is a poor free general-purpose AI.
These instructions live in this open repository, so anyone running their own copy can change them; that
only affects their copy and their own AI key, never the hosted Yada. We know this is a demo-level guard:
an AI can sometimes be talked past its instructions. A production Yada should add stricter protection,
such as a small model that checks each message before the main one answers, limits per connected wallet
rather than per address, abuse monitoring with blocking, and a hard monthly spending cap on the AI account.

The shared demo wallet, where Yada's agent key signs (used by the CLI targets below and by the app when no
browser wallet is connected), needs a funded test mnemonic:

```bash
cp off-chain/.env.example off-chain/.env.local     # set MNEMONIC (a preprod test wallet)
just -f off-chain/Justfile setup 60                # deploy settings + wallet, deposit 60 test ADA
```

Other useful targets:

```bash
just -f off-chain/Justfile swap 10        # the agent swaps 10 ADA from the wallet, paid to the owner
just -f off-chain/Justfile send-owner 3   # the agent sends 3 ADA back to the owner
just -f off-chain/Justfile steal 5        # the agent tries to pay a stranger: rejected by yada_guard
just -f app/Justfile agent-pays           # another agent buys data from the running app with x402
just -f agent-kit/Justfile cli staking 3  # the same through the agent kit's CLI
```

## Tests

- **Validator tests** (`on-chain/validators/yada_guard.test.ak`): 27 unit and property tests, plus 11 in `on-chain/lib/yada/`.
  Accepted: fair swaps, token-to-ADA swaps, payments to the owner, fee within the cap. Rejected: thief as
  receiver or refund address, agent as canceller, unfair or zero minimum, too high batcher fee, missing or
  fake pool, fee above the cap, payment to a stranger, token theft, changed wallet state. Property tests check
  that any payment to a stranger fails and that slippage passes inside the window and fails outside it.
- **Off-chain unit tests** (`off-chain/src/yada.test.ts`): quotes, minimums, fees, datums.
- **Devnet end-to-end test** (`off-chain/src/yada.integration.test.ts`, run by `just test`): deploys the
  wallet on a fresh Yaci devnet with stand-in Minswap scripts, then checks that a fair swap and a payment
  to the owner succeed, and that paying a thief (`yada_guard`), spending 60 ADA (`lovelace_spending_limit`)
  and an unfair price (`yada_guard`) are each rejected by the right script.
- **App tests** (`app/test`): the Claude tool loop (mocked), the keyless mode, the x402 402 response, and
  that paid inference only gets read-only tools and checks the question before asking for payment;
  prepaid credits: a pack is sold for 1 ADA, a token pays one request at a time, a used-up or unknown token
  gets the 402 again, a bad request or a failure gives the credit back, and only a hash is stored;
  live mode: only chat and wallet requests go to the hosted Yada, and the same request is answered locally
  when it can't be reached.
- **Agent kit tests** (`agent-kit/test`): SDK, CLI and MCP server against a stand-in Yada server: pays on
  402 and returns the receipt, refuses a price above the cap, explains a missing wallet; with credits it
  buys one pack, spends it without new payments, buys again when it runs out, keeps the token between
  runs, checks a bad request before buying, and falls back to paying per request when Yada sells no credits.

## Preprod deployment

Full record: [`off-chain/deployments/preprod.json`](off-chain/deployments/preprod.json). This wallet
was set up on 2026-12-11 with the guard that checks each order holds what it swaps. The first wallet,
whose guard lacked that check, is kept for reference in
[`preprod-v1-retired.json`](off-chain/deployments/preprod-v1-retired.json) and is no longer used.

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

Minswap V2 on preprod (used by the guard's parameters): order script
`da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a`, pool script
`d6ba9b7509eac866288ff5072d2a18205ac56f744bc82dcd808cb8fe`, pool and LP policy
`d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b`.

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
├── assets/       README banner
└── Dockerfile, render.yaml   Hosting on Render
```

The project was generated with [cardano-init](https://github.com/input-output-hk/cardano-init); see
[`AGENTS.md`](AGENTS.md) for how the components connect.

## Business model

- Up to 0.3% per swap, capped in the contract. For now Yada charges it only on the demo wallet: when a
  person signs with their own wallet, the fee's output would need about 1 ADA, more than the fee itself,
  so it is left out. Staking and data are free for people.
- Other agents pay through x402: 1 ADA buys 10 requests (about 0.1 ADA each).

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

Demo software on a test network. Not financial advice.
