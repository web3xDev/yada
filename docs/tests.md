# Tests

`just test` runs all of these.

- **Validator tests** (`on-chain/validators/yada_guard.test.ak`): 31 unit and property tests, plus 12 in `on-chain/lib/yada/`.
  Accepted: fair swaps, token-to-ADA swaps, payments to the owner, fee within the cap. Rejected: thief as
  receiver or refund address, agent as canceller, unfair or zero minimum, too high batcher fee, missing or
  fake pool, a genuine pool of another pair (one that holds the order's LP token), fee above the cap, payment to a stranger, token theft, changed wallet state. Property tests check
  that any payment to a stranger fails and that slippage passes inside the window and fails outside it.
- **Off-chain unit tests** (`off-chain/src/yada.test.ts`): quotes, minimums, fees, datums.
- **Devnet end-to-end test** (`off-chain/src/yada.integration.test.ts`, run by `just test`): deploys the
  wallet on a fresh Yaci devnet with stand-in Minswap scripts, then checks that a fair swap and a payment
  to the owner succeed, and that paying a thief (`yada_guard`), spending 60 ADA (`lovelace_spending_limit`)
  and an unfair price (`yada_guard`) are each rejected by the right script.
- **App tests** (`app/test`): the Claude tool loop (mocked), the keyless mode, the x402 402 response, and
  that paid inference only gets read-only tools and checks the question before asking for payment;
  prepaid credits: a pack is sold for 10 ADA, a token pays each request's credits (50 for a question), a used-up or unknown token
  gets the 402 again, a bad request or a failure gives the credit back, and only a hash is stored;
  live mode: only chat and wallet requests go to the hosted Yada, and the same request is answered locally
  when it can't be reached.
- **Agent kit tests** (`agent-kit/test`): SDK, CLI and MCP server against a stand-in Yada server: pays on
  402 and returns the receipt, refuses a price above the cap, explains a missing wallet; with credits it
  buys one pack, spends it without new payments, buys again when it runs out, keeps the token between
  runs, checks a bad request before buying, and falls back to paying per request when Yada sells no credits.
