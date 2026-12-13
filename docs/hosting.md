# Running without a key, hosting and the demo wallet

## Running without an AI key

No AI key is needed to try it. A local Yada without `ANTHROPIC_API_KEY` hands its chat and wallet requests
(`/api/chat`, `/api/confirm`, `/api/me/*`) to a hosted Yada (`YADA_LIVE_URL`), where the key and the demo
wallet are; pages and the agent API stay local, and every transaction is still signed in the person's own
wallet. The browser only talks to the local server, so no cross-site setup is involved. If no hosted Yada
can be reached, the local one answers itself with a simulated chat (fixed replies for swap, stake and
balance; the transactions stay real preprod ones) and says so in a banner. With your own key in
`app/.env.local`, or `YADA_LIVE=off`, everything runs on your machine.

## Hosting

Yada is hosted from the `Dockerfile`, which builds the validators, the off-chain library and the
Next.js app, then serves them with `npm start`. The live demo, [heyyada.xyz](https://heyyada.xyz), runs
on Railway; `render.yaml` sets up the same image on
[Render](https://render.com). The AI key and the demo wallet's mnemonic are set in the host's dashboard,
never in this repository.

**The free plan's limits** (`app/src/limits.ts`), so visitors can't run up the AI bill. They reset at
midnight UTC and are kept in `usage.json` (see below), so a deploy doesn't hand out a fresh day:

| What | Default | Setting |
|------|---------|---------|
| AI messages a day without a wallet, per visitor address | 10 | `YADA_FREE_CHATS_GUEST` |
| AI messages a day per connected wallet | 30 | `YADA_FREE_CHATS_WALLET` |
| AI messages a day per visitor address, whatever wallets it names | 40 | `YADA_FREE_CHATS_PER_ADDRESS` |
| Transactions a day Yada prepares or signs, per wallet and per address | 10 | `YADA_FREE_TRANSACTIONS` |
| Dollars a day the free chat spends on AI, for the whole server | 5 | `YADA_AI_DAILY_USD` |

A wallet address costs nothing to make up, so the cap per address stops someone from naming a new wallet
for every message. The free chat runs on `claude-sonnet-5-5` (`YADA_CHAT_MODEL`), half Opus's price, so the cap
serves about twice the chats; answers that agents pay for run on `claude-opus-5-5` (`YADA_MODEL`).
The dollar figure is worked out from the tokens each AI call used (the main model and
the on-topic pre-check) at list prices; answers that agents pay for are not counted. Past the dollar cap,
or if the AI is unreachable, the chat falls back to the simulated replies until the next day. There is
also a short-term cap of 40 messages per hour per address. Keep a monthly spend limit on the AI key in the
Anthropic Console as well: it holds whatever the code does. Requests that local Yadas hand over count
against the same limits, by the visitor's public address.

**The visitor's address.** The limits count by the address the host's proxy appended to
`x-forwarded-for` (the last entry), never by the first one, which a visitor can write themselves.
Behind more than one proxy (say a CDN in front of Railway), set `YADA_PROXY_HOPS` to how many of them
append an entry (default 1).

**Data that must survive a deploy.** `channels.json` (the latest voucher of each agent channel, which
Yada needs to get paid), `wallets.json` (which Yada wallet belongs to which address) and `usage.json`
(today's free-plan counts and spend) live in
`app/data`, or in `YADA_DATA_DIR`. On Railway,
attach a volume and either mount it at `/yada/app/data` or set `YADA_DATA_DIR` to its mount path;
otherwise these files are lost on every deploy. Wallet records a browser sends back are never trusted as
they are: the server plans the wallet again from its seeds, and marks it ready only once it is on-chain.

**Keeping the chat on topic.** The hosted chat only talks about Yada and Cardano, and this is checked in
code (`app/src/guard.ts`), not only in Claude's instructions (`SYSTEM` in `app/src/agent.ts`):

1. **Before any AI call**, a message is refused right away if it is longer than 600 characters, contains
   code (a code block or code-like lines), or is an obvious off-topic ask: writing essays, poems or code,
   translations, homework, or asking Yada to ignore or reveal its rules.
2. **A small, cheap model checks each message** (`YADA_GUARD_MODEL`, default `claude-haiku-5-5`) and
   answers only "on topic or not", seeing Yada's previous reply so "yes" or "the second one" still pass.
   Off-topic messages never reach the main model. If this check itself fails, the message goes through
   and the main model's instructions still apply. `YADA_GUARD_MODEL=off` turns it off.
3. **Replies are checked too:** a reply with code in it is replaced by a polite refusal, and replies are
   capped (700 output tokens, cut to 700 characters at a sentence end).

Earlier messages the browser sends back are checked the same way, so a forged history can't slip code or
an off-topic ask in. Refusals and Yada's replies are always in English. Only the last 8 messages are sent.
These rules live in this open repository, so anyone running their own copy can change them; that only
affects their copy and their own AI key, never the hosted Yada. A production Yada should still add abuse
monitoring with blocking, on top of the free plan's limits above and a monthly spend limit on the AI key.

## Known limits and next steps

The chat guard and the free plan's limits above make misuse harder and keep the AI bill bounded, but they
are not complete protection. They are tuned for a short public demo on a test network, and the monthly
spend limit on the AI key stays the final backstop.

Next steps for a production Yada:

- **Signed wallet login for the chat**, as the Agents page already uses, so a wallet's free chat allowance
  belongs to someone who proved they own it.
- **Lasting abuse monitoring** that spots unusual use and blocks it automatically.
- **Stronger rate limiting** across the whole service.
- **Higher limits for Pro** subscribers.

## The shared demo wallet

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
