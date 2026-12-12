# Yada wallet and the Yada guard

Yada is an AI agent that moves a user's funds on Cardano when the user asks in
plain words ("swap 10 ADA to USDM"). The funds never sit in Yada's hands: they
sit in the user's own **contracts-library smart wallet**, and an on-chain rule,
the **Yada guard**, decides what the agent may do with them.

## Actors

| Actor    | Role |
|----------|------|
| Owner    | The user. Admin of the wallet: can change its rules or close it and take everything back. Receives every swap. |
| Member   | The wallet's only member (1-of-1): the key that signs spends. In the public app it is the owner's own key, so the owner signs every move in their browser wallet and Yada's server only prepares transactions. It can instead be Yada's agent key (the demo wallet), so Yada acts without asking. Either way every spend must pass the guard and the spending limit. Below, "agent" means this member. |
| Treasury | Yada's address for its swap fee. |
| Batcher  | Minswap's batcher, which fills swap orders. Outside our control; it only touches the order. |

## Assets

- **Wallet NFT** (`YADA`, policy = the smart wallet script hash): marks the
  wallet UTxO. From contracts-library, unchanged.
- **Settings NFT**: marks the settings UTxO holding the wallet's M-of-N config
  (members = [agent], threshold = 1). From contracts-library, unchanged.
- The owner's ADA and tokens, held at the wallet address.

## Validators

The wallet, its settings and the spending limit are contracts-library scripts,
used as published (`@contracts-library/meshjs` 0.2.0, `contracts-library-aiken`
v0.2.0). The new script built for Yada is `yada_guard`.

### `yada_guard` (withdraw-0 spender script)

Registered in the wallet datum's `spenders` map, so the smart wallet requires
it to run (as a 0-ADA withdrawal) on every `Spend`.

**Parameters**

- `wallet: Credential`, `wallet_token_name: AssetName`: pin it to one wallet.
- `config: GuardConfig`:
  - `owner: Address` (must have a key payment credential: an order's
    canceller is the owner's key, so with a script owner every order fails)
  - `order_script`, `pool_script: ScriptHash`: Minswap V2 order and pool validators
  - `pool_policy: PolicyId`: pool NFT (`MSP`) and LP token policy
  - `treasury: Address`
  - `max_fee_bps` (30 = 0.3%), `max_slippage_bps` (100 = 1%), `max_batcher_fee` (lovelace)

**Data** in the wallet datum: `0` (stateless).

**publish** (register / unregister certificate): uses the library's
`reference_publish`. Registration requires `config_valid` (0 ≤ fee ≤ 1%,
0 ≤ slippage ≤ 10%, non-negative batcher fee) and data `0`. Unregistration is
allowed only when the script leaves the wallet, or when the same transaction
registers it again (the library's `script_reregistered`); either way a wallet
input must be present.

**withdraw** (every wallet spend): uses the library's `reference_withdraw`
(data must still be `0` on both sides), then `guard_rule`:

1. `spent` = value of the wallet input − value of the wallet continuation.
2. Walk the outputs and sum the *allowed* destinations:
   - outputs to exactly `owner`;
   - outputs to `order_script`. Each must carry an inline Minswap V2 order
     datum, or the transaction fails:
     - canceller = the owner's key;
     - refund and success receivers = `owner`, with no receiver datum;
     - LP asset under `pool_policy`, batcher fee ≤ `max_batcher_fee`;
     - step = `SwapExactIn` with a specific amount > 0;
     - a **reference input** at `pool_script` holding the pool NFT and the
       order's LP token, whose datum gives the pair, reserves and fee;
     - the order output really funds its swap: it holds at least the amount
       in of the input asset (asset A for `AToB`, asset B for `BToA`) plus
       `max_batcher_fee` lovelace. Without this an order could claim a larger
       amount than it holds and inflate the fee base;
     - `minimum_receive > 0` and
       `minimum_receive × 10000 ≥ quote × (10000 − max_slippage_bps)`, where
       `quote` is the constant-product output for the amount in.
   - lovelace to `treasury`, counted only up to
     `fee_cap = Σ (ADA value of each order) × max_fee_bps / 10000`.
3. Pass iff `spent ≤ allowed` for every asset.

The check is on value, not on which input funded which output. Outputs to
other addresses (the agent's fee change, anything else) are never counted, and
the treasury counts only up to the fee cap, so the agent's top-up to the
minimum UTxO cannot hide wallet funds. Outputs to the owner and to orders are
counted in full even when the agent funds them; so the agent could pay the
owner X from its own inputs and send X of the same asset from the wallet
elsewhere. The owner's total holdings are unchanged by such a swap of funds,
which is why invariant 1 is stated in value terms.

### `lovelace_spending_limit` (contracts-library)

Also in `spenders`: net lovelace outflow per transaction < 50 ADA.

## Transactions

| Transaction | Signed by | Effect |
|-------------|-----------|--------|
| Launch settings | owner | Mints the settings NFT; config = 1-of-1 member. |
| Mint wallet | owner | Mints the wallet NFT; registers `yada_guard` and `lovelace_spending_limit`; inline wallet datum. |
| Deposit | anyone | Adds value to the wallet UTxO. |
| Swap | member | Spends the wallet; runs both spenders; outputs: a Minswap order paying the owner, the fee to the treasury (left out when the owner is the member and pays the transaction: the 1 ADA minimum of a treasury output would cost them more than the fee), the wallet continuation. Pool as reference input. |
| Send to owner | member | Spends the wallet; pays the owner (the app's "Withdraw"). |
| Upgrade guard | owner (admin) | Two library `UpdatePermissions`: first register the new `yada_guard` and list it beside the old one, then unregister the old one and drop it. Value and NFT stay in place. The old guard's code must be kept (`off-chain/deployments/retired-guards/`), since it has to run to unregister, also on `Close`. |
| Update / close | owner (admin) | Library `UpdatePermissions` / `Close`: change the rules or take everything back. The guard does not run here. |

## Invariants

1. **No theft.** On an agent spend, the value that leaves the wallet is
   covered, asset by asset, by value paid to the owner, to orders that pay the
   owner, or as a capped fee.
2. **Fair price.** Every order's minimum is within `max_slippage_bps` of the
   live pool price, so a sandwich attack cannot take more than that.
3. **Owner keeps control.** Only the owner can cancel an order; only the
   owner (admin) can change the rules or close the wallet.
4. **Fee cap.** The wallet pays at most `max_fee_bps` of the swapped ADA
   value, where the swapped amount is one the order actually holds.
5. **Bounded loss.** At most 50 ADA leaves per transaction.

## Out of scope (known limits)

- Swaps between two non-ADA tokens pay no fee (fee base 0) but are otherwise checked.
- The quote uses the pool's base fee, not Minswap's dynamic fee.
- The guard trusts that the pool NFT under `pool_policy` marks genuine pools,
  as Minswap itself does.
- **Open issue:** the guard reads the first reference input with the pool NFT
  that holds *some* of the order's LP token, without checking that the pool's
  pair is the one the LP token belongs to. A genuine pool that trades that LP
  token (one exists on preprod for ADA/MIN) can stand in for the real pool, so
  the fair-minimum check (invariant 2) can be bypassed by a compromised
  signer. Proceeds still go to the owner and the spending limit still holds.
  Fix: derive the LP name from the pool datum's pair and require it to equal
  `order.lp_asset.name`. Off-chain code already selects the pool by pair.
- Staking is done from the owner's normal wallet, not the smart wallet.
