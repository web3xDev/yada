# Yada channel: a one-way payment channel for agents

Agents pay for Yada's `/api/agent/*` routes. A payment on its own (x402) must
move about 1 ADA, too much for a 0.1 ADA request; the old fix, prepaid credits
kept in a server file, meant agents lost what they paid if that file was lost.

The Yada channel moves the "tab" on-chain. In café terms: the agent leaves a
deposit at the counter (locks ADA in the channel script); after each coffee it
signs a slip "my total so far is X"; when it leaves, the café cashes only the
last slip and the rest of the deposit goes back. If the café never cashes the
slip, the whole deposit goes back to its owner after a deadline.

The deposit's owner (the address the rest goes back to) and the key that signs
slips are separate. An agent with a wallet of its own uses its own address for
both. A person can also give an agent a budget from the Yada site: their wallet
opens the channel with their own address as owner and a fresh key, made in
their browser, as the agent's slip key (see *Agents from the site*). Then the
agent holds only the slip key, which can never move the deposit anywhere but
back to the owner.

What the agent risks: nothing it has not signed for. What the owner risks if
the agent key leaks: at most the budget, in slips to Yada. What Yada risks: if
Yada loses the latest slip, or misses the deadline, Yada is not paid for that
work.

## Actors

| Actor | Role |
|-------|------|
| Agent | Signs vouchers. Identified by an ed25519 key (`agent_key`). |
| Owner | Funds the channel and gets the rest back (`agent_address`). The agent's own wallet, or a person who opened it for an agent on the Yada site. |
| Yada  | The payee. Serves requests, keeps the latest voucher, closes the channel before the deadline. May also send everything back early (the owner's "stop"). Identified by its key hash, a parameter of the script. |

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

- `agent_key: VerificationKey`: the agent's 32-byte ed25519 public key (signs vouchers only).
- `agent_address: Address`: the owner's address: where the rest goes on close, and everything on a refund.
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
- `Refund`: the whole channel goes back to the owner. Passes only when:
  1. The validity range starts after `expires` (lower bound > `expires`),
     **or** Yada's key signed the transaction (Yada gives up anything it could
     still claim: the owner's "stop" when nothing was paid).
  2. Exactly one input of the transaction has this script's payment
     credential (as Claim rule 5).
  3. One single output pays at least the whole channel value (all ADA and any
     tokens) to exactly `agent_address`, with inline datum = this channel's
     output reference (as Claim rule 6).

  No agent signature is needed: the deposit can only go to the owner, so a
  stolen or lost agent key can never take it or keep it locked. After the
  deadline anyone may send it home (the owner's wallet, the agent, Yada);
  whoever builds the transaction pays its fee from their own inputs.

A spend with no datum, or a datum that is not a `ChannelDatum`, fails.

## Transactions

- **Open:** the agent pays ADA to the script address with an inline
  `ChannelDatum`. No script runs. Yada must check it off-chain before serving
  (see *Yada's off-chain checks*).
- **Pay per request (off-chain):** the agent sends a new voucher with each
  request; Yada checks it and keeps it if it is the highest so far.
- **Close (Claim):** Yada spends the channel UTxO with its latest voucher;
  outputs: Yada's payment (any), the rest to `agent_address` with inline datum = the channel reference. Yada pays the fee.
- **Refund:** after `expires`, anyone spends the channel UTxO back to
  `agent_address` (tagged). Before it, only with Yada's signature.

## Invariants

1. Yada never takes more than the highest amount the agent signed for that channel.
2. Yada never takes more than the channel holds.
3. The owner gets back at least `locked − amount` lovelace and all tokens on a close, and everything on a refund, in one output at `agent_address` tagged with the channel reference.
4. Only Yada can close with a voucher. A refund can only pay the owner; nobody, the agent key included, can send the deposit anywhere else.
5. Yada can't both claim and leave the owner a refund window it controls: a claim needs a time before `expires`; a refund before `expires` needs Yada's own signature (Yada giving up its claim).
6. A voucher for one channel is useless on any other channel.

## Yada's off-chain checks (not enforced on-chain)

- On open: the datum is well formed, `agent_key` is 32 bytes (otherwise no
  voucher can ever be checked), `agent_address` has 28-byte credentials and no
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
  to be refunded to its owner. The rest output is topped up to 1.5 ADA.
- **The agent kit** never trusts the address Yada names: it rebuilds the script
  from the `yada_channel` validator bundled into it and Yada's key hash, and
  refuses to lock ADA if the hash differs. With a mnemonic, its voucher key is
  the payment key of its wallet and its own address is the owner, so its
  refund pays itself. It stops using a channel a
  little before Yada does, or when what is left is below one request's price,
  and opens a new one.

## Agents from the site (`app/src/agents.ts`, the app's **Agents** page)

A person gives an AI agent a budget without giving it a mnemonic:

1. **Open.** In the browser, the page makes a fresh ed25519 key (WebCrypto);
   only its public half goes to the server. The server builds an open
   transaction paid by the person's wallet: `agent_key` = that key,
   `agent_address` = the person's own address, `expires` = 30 days from now,
   budget 5 to 1000 ADA. The person's wallet signs it.
2. **Token.** The page shows, once, `yada_agent_` + base64url of
   `{"v":1,"k":<key seed>,"c":<tx id>#<index>,"y":<Yada key hash>,"l":<budget lovelace>,"e":<expires ms>,"u":<Yada URL>}`.
   The agent kit takes it as `YADA_AGENT_TOKEN` and signs vouchers for that
   channel only, never above `l`. It never opens or refunds a channel. If the
   token is used in two places, the kit carries on from the total Yada holds.
3. **List.** The page lists the person's channels: the ones at the script
   address whose `agent_address` is theirs, and the ones Yada settled.
4. **Stop.** The person's wallet signs (CIP-30 `signData`) the text
   `Stop my Yada agent <tx id>#<index>`. Yada checks the signature is from
   the owner's address, marks the channel stopped (no more vouchers; no await
   between the mark and saving it), then settles it at once: a Claim with
   the latest voucher, or with nothing paid, a Refund signed by Yada. Yada
   pays the fee. Replaying a stop signature can only stop the same channel
   again, which does nothing.

## Out of scope (known limits)

- One close per channel. To keep going, the agent opens a new channel; there is
  no top-up and no partial claim.
- The owner cannot take the money back early on their own; they wait for
  `expires`, or ask Yada to stop (Yada settles at once).
- Agents from the site: fixed 30-day end, and the agent can't start the
  link itself (no `yada login` flow yet).
- Preprod only. Not audited.
