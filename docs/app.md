# The web app and the chat agent

## The app

The web app is built with [Next.js](https://nextjs.org): the landing page (`/`) and the app (`/app`) are
pages in `app/src/app/`, and one route (`app/src/app/api/[...path]/route.ts`) hands every `/api/*` request
to Yada's API in `app/src/api.ts`. The app has a two-tone look: a navy menu on the left and a light chat
area. The menu holds five pages and your recent chats, and on phones it opens from a button:

- **Chat:** the opening shows Yada, a big question and the message box in the middle, with suggestions
  under it. Swap offers show "You give" and "You get" side by side; staking offers show the pool.
  Chats are kept in this browser and can be reopened from the menu.
- **Wallet:** set up the Yada wallet, add ADA to it or take ADA back.
- **Activity:** the moves confirmed in this browser, with links to the explorer.
- **Agents:** connect an AI agent with a budget from your own wallet: sign one transaction that opens a
  payment channel, get a `yada_agent_...` token for the agent kit, and stop the agent at any time (see
  [agent-api.md](agent-api.md)).
- **Rules:** the wallet's limits. Changing them and letting Yada act on its own are marked "Coming soon".

The account sits at the bottom of the menu: "Connect wallet" there opens the browser wallet. Once
connected, it opens a small menu with the Yada wallet's balance, add money, withdraw, copy address, rules
and disconnect. The server routes behind it are `/api/me`
(status), `/api/me/setup`, `/api/me/deposit`, `/api/me/withdraw` and `/api/me/confirm`, which return
unsigned transactions, and `/api/me/submit`, which takes the person's signature and sends the transaction.
The Agents page uses `/api/me/agents`, `/api/me/agents/open` and `/api/me/agents/stop`.

## The chat agent

`app/src/agent.ts` runs Claude with four tools: `get_balances`, `prepare_swap`, `find_staking_pools`,
`prepare_stake`. The prepare tools only create an offer; the app shows it and the person confirms and
signs it in their wallet. Pool rankings come from Koios (average return on stake over the last epochs,
margin, fixed cost, saturation, blocks made). Yada gives facts, not financial advice.

Without an `ANTHROPIC_API_KEY` the app still works: it hands the chat to a hosted Yada if one is set up
(see [hosting.md](hosting.md#running-without-an-ai-key)), and otherwise answers with a simulated chat that understands swaps, staking and balances.
A banner says so while the chat is simulated.
