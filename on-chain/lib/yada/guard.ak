//// The Yada guard rule: what an AI agent may do with a smart wallet's funds.
////
//// A wallet spend passes only when everything that leaves the wallet goes to
//// one of three places:
////
////   1. the owner's own address;
////   2. a Minswap V2 swap order that pays the owner, can only be cancelled by
////      the owner, and asks for a fair minimum (checked against the live pool,
////      read as a reference input);
////   3. Yada's treasury, capped at `max_fee_bps` of the swaps' ADA value.
////
//// Anything else (another address, an unfair or foreign order, a fee above
//// the cap) fails the rule, so the whole transaction is rejected.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{InlineDatum, Input, Output, Transaction}
use contracts_library/smart_wallet/checks.{sum_at_credential}
use yada/minswap.{
  CancelWithKey, NoReceiverDatum, OrderDatum, PoolDatum, SpecificAmount,
  SwapExactIn,
}

/// The guard's parameters, fixed per wallet when the script is applied.
pub type GuardConfig {
  /// The address that owns the wallet's funds and receives every swap.
  owner: Address,
  /// Script hash of the Minswap V2 order validator.
  order_script: ScriptHash,
  /// Script hash of the Minswap V2 pool validator.
  pool_script: ScriptHash,
  /// Policy of the pool authentication NFT and the LP tokens.
  pool_policy: PolicyId,
  /// Where Yada's swap fee goes.
  treasury: Address,
  /// Fee cap in basis points of the swapped ADA value (30 = 0.3%).
  max_fee_bps: Int,
  /// Largest accepted gap between an order's minimum and the pool quote.
  max_slippage_bps: Int,
  /// Largest batcher fee an order may promise, in lovelace.
  max_batcher_fee: Int,
}

/// Whether a configuration is sane: run once, when the script is registered.
pub fn config_valid(config: GuardConfig) -> Bool {
  and {
    config.max_fee_bps >= 0,
    config.max_fee_bps <= 100,
    config.max_slippage_bps >= 0,
    config.max_slippage_bps <= 1_000,
    config.max_batcher_fee >= 0,
  }
}

/// The result of checking one order: its value and its ADA fee base.
type Checked {
  value: Assets,
  fee_base: Int,
}

/// Find the pool that backs an order: a reference input at the pool script,
/// carrying the pool NFT and the order's LP token, whose pair is the one that
/// LP token stands for. The pair check matters: a genuine pool can also hold
/// another pool's LP token as a reserve (an "LP token / X" pool), and its
/// price says nothing about the order's pair.
fn find_pool(
  reference_inputs: List<Input>,
  config: GuardConfig,
  lp_name: AssetName,
) -> PoolDatum {
  expect Some(pool) = list.find_map(
    reference_inputs,
    fn(input) {
      let out = input.output
      if and {
        out.address.payment_credential == Script(config.pool_script),
        assets.quantity_of(out.value, config.pool_policy, minswap.pool_nft_name) == 1,
        assets.quantity_of(out.value, config.pool_policy, lp_name) > 0,
      } {
        // Only genuine pools (pool NFT) get here, so the datum decodes.
        expect InlineDatum(raw) = out.datum
        expect pool: PoolDatum = raw
        if minswap.lp_name(pool.asset_a, pool.asset_b) == lp_name {
          Some(pool)
        } else {
          None
        }
      } else {
        None
      }
    },
  )
  pool
}

/// Check one order output. Fails unless the order is safe for the owner.
fn check_order(
  output: Output,
  reference_inputs: List<Input>,
  config: GuardConfig,
) -> Checked {
  expect InlineDatum(raw) = output.datum
  expect order: OrderDatum = raw
  expect VerificationKey(owner_key) = config.owner.payment_credential
  expect CancelWithKey(canceller) = order.canceller
  let SwapExactIn { direction, amount, minimum_receive, .. } = order.step
  expect SpecificAmount(amount_in) = amount
  expect and {
      canceller == owner_key,
      order.refund_receiver == config.owner,
      order.success_receiver == config.owner,
      order.refund_receiver_datum == NoReceiverDatum,
      order.success_receiver_datum == NoReceiverDatum,
      order.lp_asset.policy == config.pool_policy,
      order.max_batcher_fee >= 0,
      order.max_batcher_fee <= config.max_batcher_fee,
      amount_in > 0,
    }
  let pool = find_pool(reference_inputs, config, order.lp_asset.name)
  // The order must really hold what it claims to swap (plus the batcher
  // fee), so the fee base and the price check rest on real funds.
  expect
    covered(
      minswap.order_funding(pool, direction, amount_in, order.max_batcher_fee),
      output.value,
    )
  let quoted = minswap.quote(pool, direction, amount_in)
  expect minswap.fair_minimum(minimum_receive, quoted, config.max_slippage_bps)
  Checked {
    value: output.value,
    fee_base: minswap.ada_value(pool, direction, amount_in, quoted),
  }
}

/// Whether `spent` (what left the wallet) is covered by `allowed`, asset by
/// asset.
pub fn covered(spent: Assets, allowed: Assets) -> Bool {
  assets.merge(allowed, assets.negate(spent))
    |> assets.flatten
    |> list.all(fn(entry) { entry.3rd >= 0 })
}

/// The Yada guard rule over a whole wallet spend.
pub fn guard_rule(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  config: GuardConfig,
) -> Bool {
  let wallet_in = sum_at_credential(
    list.map(self.inputs, fn(input) { input.output }),
    wallet,
    wallet_token_name,
  )
  let wallet_out = sum_at_credential(self.outputs, wallet, wallet_token_name)
  let spent = assets.merge(wallet_in, assets.negate(wallet_out))

  // Sum the allowed destinations; every order is checked on the way.
  let (to_owner, to_orders, fee_base, to_treasury) = list.foldl(
    self.outputs,
    (assets.zero, assets.zero, 0, 0),
    fn(output, acc) {
      let (owner_v, orders_v, base, treasury) = acc
      if output.address == config.owner {
        (assets.merge(owner_v, output.value), orders_v, base, treasury)
      } else if output.address.payment_credential == Script(config.order_script) {
        let checked = check_order(output, self.reference_inputs, config)
        (
          owner_v,
          assets.merge(orders_v, checked.value),
          base + checked.fee_base,
          treasury,
        )
      } else if output.address == config.treasury {
        (owner_v, orders_v, base, treasury + assets.lovelace_of(output.value))
      } else {
        acc
      }
    },
  )

  // The wallet may fund the treasury only up to the fee cap; anything above
  // must come from the agent's own inputs.
  let fee_cap = fee_base * config.max_fee_bps / minswap.fee_denominator
  let fee_allowed = if to_treasury < fee_cap {
    to_treasury
  } else {
    fee_cap
  }
  let allowed = assets.merge(to_owner, to_orders)
    |> assets.merge(assets.from_lovelace(fee_allowed))
  covered(spent, allowed)
}

test covered_exact() {
  covered(assets.from_lovelace(10), assets.from_lovelace(10))
}

test covered_more_allowed() {
  covered(assets.from_lovelace(10), assets.from_lovelace(12))
}

test not_covered_less_allowed() {
  !covered(assets.from_lovelace(10), assets.from_lovelace(9))
}

test not_covered_other_asset() {
  let token = assets.from_asset(#"aa", "t", 5)
  !covered(token, assets.from_lovelace(100))
}

test nothing_spent_is_covered() {
  covered(assets.zero, assets.zero)
}
