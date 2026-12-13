# yada-agent

[![npm](https://img.shields.io/npm/v/yada-agent)](https://www.npmjs.com/package/yada-agent)

Let your AI agent buy data and answers from [Yada](https://yada-production-84acdd8a.up.railway.app),
an AI assistant for Cardano, and pay for them on-chain by itself.

One package, three ways to use it:

- **MCP server**: `yada-mcp`, so Claude (or any MCP client) can call Yada as tools.
- **CLI**: `yada staking 3` in a terminal.
- **SDK**: `import { Yada } from "yada-agent"` in your own TypeScript/JavaScript code.

> [!WARNING]
> **Please read before you use it.**
>
> - **Testnet only.** Everything runs on the Cardano **preprod testnet** and pays with **test ADA,
>   which has no monetary value**. Never use a wallet that holds real (mainnet) funds. Get free
>   test ADA from the [Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).
> - **Not financial advice.** Staking rankings, swap quotes and AI answers are information only.
>   Nothing Yada returns is financial, investment or tax advice. Do your own research.
> - **AI can make mistakes.** Yada's answers come from an AI model and can be wrong, out of date
>   or incomplete. Check anything important yourself before you rely on it or sign a transaction.
> - **Experimental software, use at your own risk.** This is a hackathon project. It is provided
>   "as is", **without warranty of any kind** (see [LICENSE](LICENSE)). The authors are not liable
>   for any loss.
> - **Your wallet, your keys.** The easiest and safest way is an **agent token** from the Yada site
>   (no mnemonic at all, see below). If you use a mnemonic instead, the kit signs payments with it:
>   use a separate, throwaway preprod wallet just for this, and never share or commit its mnemonic.

## What Yada sells

| What | MCP tool | CLI | SDK | Price |
|---|---|---|---|---|
| List of routes and prices | `yada_routes` | `yada routes` | `routes()` | free |
| Best staking pools by recent return | `yada_staking_pools` | `yada staking 3` | `staking(count)` | $0.016 in test ADA |
| Live Minswap quote, ADA to tUSDM or MIN | `yada_swap_quote` | `yada quote 25 MIN` | `quote(ada, token)` | $0.016 in test ADA |
| Ask Yada's AI a Cardano question | `yada_ask` | `yada ask "..."` | `ask(question)` | $0.80 in test ADA |

Prices are for the payment channel (the default, see below). They are set in dollars and paid in
test ADA at Yada's live ADA rate (about 0.1 ADA and 5 ADA at $0.16 an ADA); `yada routes` shows
today's ADA prices. Without a channel, each request costs 1 test ADA (5 for `ask`). All routes are read-only: Yada never moves your funds for you.

## Install

Needs Node.js 20 or newer.

```bash
# Try it without installing
npx -p yada-agent yada routes

# Or install the MCP server and CLI globally
npm install -g yada-agent

# Or add the SDK to your project
npm install yada-agent
```

From this repository instead of npm (needs [Aiken](https://aiken-lang.org) and [just](https://just.systems)
for the channel validator the kit bundles):

```bash
git clone https://github.com/web3xDev/yada && cd yada
just -f on-chain/Justfile build      # writes blueprint/plutus.json
cd agent-kit && npm install && npm run build
node dist/cli.js routes
claude mcp add yada -e YADA_AGENT_TOKEN="yada_agent_..." -- node "$PWD/dist/mcp.js"
```

## Give your agent a budget

Free calls (`routes`, `channel`) need nothing. Paid calls need a way to pay. Pick one.

### Option A: an agent token from the Yada site (recommended, no mnemonic)

1. Open the [Yada app](https://yada-production-84acdd8a.up.railway.app/app), connect your own
   **preprod** wallet (Eternl, Lace, ...) and go to **Agents**.
2. Pick a budget (for example 20 test ADA) and press **Connect an agent**. Your wallet signs one
   transaction that locks the budget for 30 days. The agent's key is made in your browser; Yada's
   server never sees it.
3. Copy the token the page shows (once) and give it to the kit as `YADA_AGENT_TOKEN`:

```bash
YADA_AGENT_TOKEN="yada_agent_..."
```

What the token can and can't do:

- It can only sign payment vouchers for Yada, up to the budget. It can't move your wallet's funds.
- Whatever the agent doesn't spend always goes back to **your** wallet, never to the agent. Even if
  the token leaks, nobody can take more than the budget.
- **Stop** it any time on the same page (your wallet signs a short message): Yada settles at once and
  the rest comes back to you. After 30 days it ends on its own.
- When the budget runs out, the kit stops and says so; connect a new agent on the site.

### Option B: a wallet of the agent's own (mnemonic)

You need a **preprod** wallet with some test ADA
(about 15 is plenty: 10 for the channel deposit plus fees).

1. Create a new wallet in a Cardano wallet app (for example Eternl or Lace), switch it to **preprod**,
   and write down its 24-word mnemonic.
2. Send it test ADA from the [faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).
3. Give the mnemonic to the kit as `AGENT_MNEMONIC`, either in your shell or in a `.env` file in the
   folder you run it from:

```bash
AGENT_MNEMONIC="word1 word2 ... word24"
```

## Quick start

### MCP server (Claude and other MCP clients)

The `yada-mcp` command runs an MCP server on stdio with the tools `yada_routes`,
`yada_staking_pools`, `yada_swap_quote` and `yada_ask`.

**Claude Code:**

```bash
claude mcp add yada -e YADA_AGENT_TOKEN="yada_agent_..." -- npx -y -p yada-agent yada-mcp
# or, with a wallet of its own:
claude mcp add yada -e AGENT_MNEMONIC="word1 ... word24" -- npx -y -p yada-agent yada-mcp
```

**Claude Desktop** (Settings → Developer → Edit Config, in `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "yada": {
      "command": "npx",
      "args": ["-y", "-p", "yada-agent", "yada-mcp"],
      "env": { "YADA_AGENT_TOKEN": "yada_agent_..." }
    }
  }
}
```

(With a mnemonic instead, put `"AGENT_MNEMONIC": "word1 ... word24"` in `env`.)

Restart Claude, then ask something like *"Use Yada to find the 3 best staking pools."* With a
mnemonic, the first paid call takes about 20 to 60 seconds while the channel deposit lands in a block;
later calls (and every call with a token) answer right away.

### CLI

```bash
yada routes                       # what Yada sells (free)
yada staking 3                    # top 3 staking pools
yada quote 25 MIN                 # quote for 25 ADA to MIN
yada ask "Is it a good time to stake?"
yada call /api/agent/staking count=3
yada channel                      # your channel: deposit, paid, left (free)
yada refund                       # take back expired channels
yada help
```

Flags: `--url <url>`, `--max-ada <n>`, `--json` (print only JSON), `--no-channel` (pay this request
on its own with x402).

### SDK

```ts
import { Yada } from "yada-agent";

const yada = new Yada(); // reads YADA_AGENT_TOKEN (or AGENT_MNEMONIC) and YADA_URL from the environment

const { data, payment, channel } = await yada.staking(3);
console.log(data);               // the pools
console.log(payment?.explorer);  // the on-chain transaction made by this call, if any
console.log(channel?.left);      // lovelace left in your channel

await yada.quote(10, "MIN");
await yada.ask("Which pool has the best return right now?");
await yada.routes();             // free
await yada.channelStatus();      // free: deposit, paid so far, left, deadline
await yada.refund();             // take back expired channels Yada did not close
```

Every paid method returns `{ data, payment, channel }`. Options can also be passed in code:

```ts
new Yada({ token: "yada_agent_..." });
new Yada({ mnemonic: "...", baseUrl: "https://...", channelAda: 10, channelHours: 72 });
```

## How payment works

### Payment channel (default)

Think of a tab at a café: you leave a deposit once, then sign a slip for each order, and settle at
the end.

1. **Deposit.** On the first paid call, the kit locks **10 test ADA** in Yada's channel script on
   Cardano preprod, for **72 hours**. This is the only on-chain transaction you make up front.
   Before locking anything, the kit rebuilds the channel script from the validator bundled in this
   package and refuses if Yada points to a different script.
2. **Signed vouchers.** Each request then sends a voucher signed by your key that says "my total so
   far is X". No transaction per request, so a request costs only its price ($0.016, $0.80 for `ask`, in test ADA at the live rate).
   If a request fails on Yada's side, it is not charged.
3. **Yada closes.** Before the deadline Yada cashes the latest voucher on-chain. In the same
   transaction the rest of your deposit goes back to your wallet.
4. **Refund after expiry.** If Yada never closes, you take the **whole deposit** back after the
   deadline with `yada refund` (or `refund()` in the SDK). Yada can never take more than the latest
   voucher you signed.

When a channel is used up, closed or close to its deadline, the next paid call opens a new one. The
kit remembers its channels in `~/.yada/channels.json`; keep that file, `refund` needs it.

With an agent token the channel is the one your wallet opened on the Yada site: the voucher key is
the token's, but the deposit and its rest belong to your wallet. The kit never opens or refunds a
channel then. A refund after the deadline always pays your wallet, and anyone may send it; **Stop**
on the site makes Yada settle it at once.

### x402 per request (fallback)

If Yada takes no channels, or you turn them off (`YADA_CHANNEL=off`, or `--no-channel` in the CLI),
each request is paid on its own with [x402](https://www.x402.org) (HTTP `402 Payment Required`): the
kit signs a payment of 1 test ADA (5 for `ask`), Yada checks it and waits for it to land in a block,
then answers. The kit never pays more than `YADA_MAX_ADA` (default 5) for one request.

## Configuration

All settings are environment variables (a `.env` or `.env.local` file in the current folder works too).
SDK options of the same name override them.

| Variable | SDK option | Default | What it does |
|---|---|---|---|
| `YADA_AGENT_TOKEN` | `token` | (none) | Agent token from the Yada site's **Agents** page. Pays from that budget; no mnemonic needed. Also sets Yada's address. |
| `AGENT_MNEMONIC` | `mnemonic` | (none) | 24-word **preprod** wallet that pays (when there is no token). Without either, only free calls work. |
| `MNEMONIC` | | (none) | Used only if `AGENT_MNEMONIC` is not set. |
| `AGENT_ACCOUNT` | `accountIndex` | `0` | Account inside that wallet. |
| `YADA_URL` | `baseUrl` | the token's Yada, else `https://yada-production-84acdd8a.up.railway.app` | Yada's address. Set `http://localhost:5173` for a local Yada. |
| `YADA_CHANNEL` | `channel` | on | `off` pays every request with x402. |
| `YADA_CHANNEL_ADA` | `channelAda` | `10` | ADA to lock when opening a channel (Yada's minimum is 5). |
| `YADA_CHANNEL_HOURS` | `channelHours` | `72` | How long a new channel runs (at least 24). |
| `YADA_CHANNEL_FILE` | `channelFile` | `~/.yada/channels.json` | Where channels are remembered. |
| `YADA_MAX_ADA` | `maxAdaPerRequest` | `5` | Most one x402 payment may cost. |
| | `koiosUrl` | Koios preprod | Chain data source for building transactions. |

Note: the CLI and MCP server read `.env` from the folder they start in. If that file holds a
`MNEMONIC` for another wallet and no `AGENT_MNEMONIC`, that wallet pays. Set `AGENT_MNEMONIC`
explicitly to be sure.

## Links

- Source and full docs: [github.com/web3xDev/yada](https://github.com/web3xDev/yada)
  ([agent API](https://github.com/web3xDev/yada/blob/master/docs/agent-api.md),
  [channel spec](https://github.com/web3xDev/yada/blob/master/spec/yada-channel.md))
- Issues: [github.com/web3xDev/yada/issues](https://github.com/web3xDev/yada/issues)

## License

[Apache-2.0](LICENSE). Provided "as is", without warranties or conditions of any kind. See [NOTICE](NOTICE).
