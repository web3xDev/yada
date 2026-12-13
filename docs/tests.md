# Tests

`just test` runs all of these.

- **Validator tests** (`on-chain/validators/yada_guard.test.ak`): 31 unit and property tests, plus 12 in `on-chain/lib/yada/`.
  Accepted: fair swaps, token-to-ADA swaps, payments to the owner, fee within the cap. Rejected: thief as
  receiver or refund address, agent as canceller, unfair or zero minimum, too high batcher fee, missing or
  fake pool, a genuine pool of another pair (one that holds the order's LP token), fee above the cap, payment to a stranger, token theft, changed wallet state. Property tests check
  that any payment to a stranger fails and that slippage passes inside the window and fails outside it.
- **Channel validator tests** (`on-chain/validators/yada_channel.test.ak`): 44 unit and property tests.
  Accepted: Yada claims with the latest voucher and the rest goes back to the owner (with its tokens);
  anyone refunds everything to the owner after the deadline; Yada refunds early (an owner's stop).
  Rejected: a claim without Yada's signature, with a voucher of another channel or a raised amount, more
  than locked, a short rest or a rest paid to someone else, a claim at or after the deadline, a refund
  before it without Yada's signature, a refund to anyone but the owner (even by the agent key), an untagged
  or short refund, and two channels sharing one rest.
- **Channel end-to-end on a devnet** (`off-chain/src/channel.integration.test.ts`, run by `just test`):
  real channels are opened, Yada closes one with the latest signed voucher and the rest goes back, another
  is refunded after its deadline, and cheating transactions are rejected by the script.
- **Off-chain unit tests** (`off-chain/src/yada.test.ts`): quotes, minimums, fees, datums.
- **Devnet end-to-end test** (`off-chain/src/yada.integration.test.ts`, run by `just test`): deploys the
  wallet on a fresh Yaci devnet with stand-in Minswap scripts, then checks that a fair swap and a payment
  to the owner succeed, and that paying a thief (`yada_guard`), spending 60 ADA (`lovelace_spending_limit`)
  and an unfair price (`yada_guard`) are each rejected by the right script.
- **App tests** (`app/test`): the Claude tool loop (mocked), the keyless mode, the x402 402 response, and
  that paid inference only gets read-only tools and checks the question before asking for payment;
  the Yada channel (`channel.test.ts`): a voucher for the new total pays a request, a low, replayed,
  too high, foreign or badly signed voucher is refused, a bad request or a failure is not charged, only
  channels that pass the opening checks are served, and due channels are cashed once with the latest voucher;
  live mode: only chat and wallet requests go to the hosted Yada, and the same request is answered locally
  when it can't be reached.
  keeping the chat on topic (`guard.test.ts`, `agent.test.ts`): normal Cardano questions pass, while code, long messages, essays, translations, homework and attempts to change Yada's
  rules are refused before any AI call; the small pre-check model's "off topic" is refused; replies with code are replaced and long ones cut; forged earlier turns are left out.
- **Agent kit tests** (`agent-kit/test`): MCP server, CLI and SDK against a stand-in Yada server: pays on
  402 and returns the receipt, refuses a price above the cap, explains a missing wallet; with a channel it
  opens one, pays with vouchers and no new payments, waits for Yada to see a new channel, opens another
  when one is closed or used up, refuses a script that is not `yada_channel`, refunds after the deadline,
  and falls back to paying per request when Yada takes no channels.
- **Channel end-to-end through the app** (`agent-kit/scripts/channel-devnet.ts`, by hand; steps in the file):
  against a Yada server on a Yaci devnet, an agent opens a real channel, pays three requests with
  vouchers, Yada cashes the latest one before the deadline and the rest comes back, and an unused
  channel is refunded after its deadline (and not before).
