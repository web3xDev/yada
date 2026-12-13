# Yada channel: a one-way payment channel for agents

Agents pay for Yada's `/api/agent/*` routes. A payment on its own (x402) must
move about 1 ADA, too much for a 0.1 ADA request; the old fix, prepaid credits
kept in a server file, meant agents lost what they paid if that file was lost.

The Yada channel moves the "tab" on-chain. In café terms: the agent leaves a
deposit at the counter (locks ADA in the channel script); after each coffee it
signs a slip "my total so far is X"; when it leaves, the café cashes only the
last slip and the rest of the deposit goes back. If the café never cashes the
slip, the agent takes its whole deposit back after a deadline.

What the agent risks: nothing it has not signed for. What Yada risks: if Yada
loses the latest slip, or misses the deadline, Yada is not paid for that work.

## Actors

| Actor | Role |
|-------|------|
| Agent | Opens the channel, signs vouchers, takes everything back after the deadline if Yada never closes. Identified by an ed25519 key. |
| Yada  | The payee. Serves requests, keeps the latest voucher, closes the channel before the deadline. Identified by its key hash, a parameter of the script. |

## Assets

- ADA locked by the agent at the channel script address. One UTxO = one channel.
- A channel should hold only ADA (Yada refuses others at open). If tokens do
  sit in it, a claim must return them all to the agent.

No NFT or minting: the channel UTxO's own reference (`tx id # index`) is its
identity.

## Voucher (off-chain)

The agent signs, with ed25519, these exact bytes:

```
"YADA-CHANNEL-V1"                    15 bytes (ASCII)
channel transaction id               32 bytes
channel output index                  4 bytes, big endian
amount in lovelace                    8 bytes, big endian
```

`amount` is the **total** owed so far (cumulative), not the price of one
request. It only grows. Yada keeps the voucher with the highest amount.
Binding the channel's UTxO reference means a voucher cannot be replayed on
another channel. The prefix keeps a voucher signature from ever doubling as a
signature on anything else.

Test vector (channel `a1…a1#0`, 3 ADA):
`594144412d4348414e4e454c2d5631` ++ `a1`×32 ++ `00000000` ++ `00000000002dc6c0`.
Any off-chain signer must reproduce it byte for byte.

## Validator `yada_channel` (spend)

**Parameter:** `yada: VerificationKeyHash`.

**Datum** (`ChannelDatum`, inline, set by the agent when opening):

- `agent_key: VerificationKey`: the agent's 32-byte ed25519 public key.
- `agent_address: Address`: where the rest goes on close.
- `expires: Int`: deadline, POSIX milliseconds.

**Redeemer:**

- `Claim { amount, signature }`: Yada closes the channel. Passes only when all hold:
  1. Yada's key signed the transaction (so the agent cannot close early with an
     older, smaller voucher).
  2. The validity range ends before `expires` (an exclusive upper bound may
     equal `expires`; an inclusive one must be below it).
  3. `0 < amount ≤` lovelace in the channel.
  4. `signature` is the agent's signature on the voucher bytes for **this**
     channel and **this** amount.
  5. Exactly one input of the transaction has this script's payment
     credential.
  6. Channel value minus `amount` lovelace (the rest) is zero, or one single
     output pays at least the rest to exactly `agent_address` (payment and
     stake credential both) **with inline datum = this channel's output
     reference**. The tag makes each rest output belong to one channel, so no
     other script in the same transaction (another channel script, a
     redeploy, a rotated Yada key) can count it as its own rest: no double
     satisfaction. Rule 5 is a second guard for channels at the same script.
- `Refund`: the agent takes the channel back. Passes only when:
  1. `blake2b_224(agent_key)` signed the transaction.
  2. The validity range starts after `expires` (lower bound > `expires`).

  The agent chooses the outputs freely.

A spend with no datum, or a datum that is not a `ChannelDatum`, fails.

## Transactions

- **Open:** the agent pays ADA to the script address with an inline
  `ChannelDatum`. No script runs. Yada must check it off-chain before serving
  (see *Yada's off-chain checks*).
- **Pay per request (off-chain):** the agent sends a new voucher with each
  request; Yada checks it and keeps it if it is the highest so far.
- **Close (Claim):** Yada spends the channel UTxO with its latest voucher;
  outputs: Yada's payment (any), the rest to `agent_address` with inline datum = the channel reference. Yada pays the fee.
- **Refund:** after `expires`, the agent spends the channel UTxO back to itself.

## Invariants

1. Yada never takes more than the highest amount the agent signed for that channel.
2. Yada never takes more than the channel holds.
3. The agent gets back at least `locked − amount` lovelace and all tokens, in one output at its own address tagged with the channel reference.
4. Only Yada can close with a voucher; only the agent can refund.
5. Close and refund windows never overlap (close: before `expires`; refund: after).
6. A voucher for one channel is useless on any other channel.

## Yada's off-chain checks (not enforced on-chain)

- On open: the datum is well formed, `agent_key` is 32 bytes (otherwise the
  agent can never refund), `agent_address` has 28-byte credentials and no
  Pointer stake credential (otherwise no output can ever match it and Yada can
  only claim the full amount), the channel holds **only ADA** (a channel
  stuffed with many tokens could make a claim too big or too costly to run,
  so the agent would use the service and refund for free), and `expires`
  leaves enough time (for example at least 24 h). Yada simply doesn't serve
  a channel that fails these checks.
- Per request: the voucher signature is valid, its amount is higher than the
  last one by at least the price, and it is **not above the locked ADA**.
  Otherwise Yada serves work it cannot collect.
- Close well before `expires` (for example 1 h margin), and keep the latest
  voucher on durable storage. If the rest is under the minimum ADA an output
  needs (about 1 ADA), Yada adds its own ADA to that output.

## In Yada (`app/src/channel.ts`, `agent-kit/src/channel.ts`)

- **Yada's key** is account 2 of `MNEMONIC` (the default treasury), so cashed
  vouchers land with the treasury. No deployment transaction: the script address
  follows from the validator and that key. The free index (`GET /api/agent`)
  publishes the key hash, the script hash, the prices and the timing rules.
- **HTTP:** the agent sends `x-yada-channel: <tx id>#<index>` and
  `x-yada-voucher: <total lovelace>.<signature hex>`; Yada answers with
  `x-yada-channel-paid` and `x-yada-channel-left`. `GET /api/agent/channel` is
  free and tells what Yada holds. A channel Yada can't see yet is answered 409;
  a closed or nearly expired one 410.
- **Opening checks** as above, plus: at least 5 ADA locked, and the output's
  payment credential is this script's hash.
- **Per request:** a voucher is stored on disk before Yada answers; if the
  answer then fails on Yada's side, the voucher is taken back (unless a later
  one replaced it), so the agent is not charged. Checks and the update run with
  no await between them, so two requests can't both pass on one total.
- **Timing:** Yada stops serving 3 h before `expires`, closes from 2 h before
  (checked every 10 minutes), with a validity range of at most 15 minutes that
  ends at least 2 minutes before `expires`. A channel with nothing paid is left
  for the agent to refund. The rest output is topped up to 1.5 ADA.
- **The agent kit** never trusts the address Yada names: it rebuilds the script
  from the `yada_channel` validator bundled into it and Yada's key hash, and
  refuses to lock ADA if the hash differs. Its voucher key is the payment key
  of its wallet, so the same wallet can refund. It stops using a channel a
  little before Yada does, or when what is left is below one request's price,
  and opens a new one.

## Out of scope (known limits)

- One close per channel. To keep going, the agent opens a new channel; there is
  no top-up and no partial claim.
- The agent cannot get its money back early; it waits for `expires` (or for
  Yada to close).
- Preprod only. Not audited.
