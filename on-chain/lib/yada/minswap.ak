//// Minswap V2 on-chain data shapes that the Yada guard reads, and the
//// constant-product quote it checks swap orders against.
////
//// Only the shapes are mirrored here (as they appear in Minswap V2 order and
//// pool datums); no Minswap code is used. Field order follows the Minswap V2
//// order and pool datums observed on preprod.

use aiken/crypto.{ScriptHash, VerificationKeyHash, sha3_256}
use aiken/primitive/bytearray
use cardano/address.{Address}
use cardano/assets.{AssetName, Assets, PolicyId}

/// Who may cancel an order. The guard only accepts the owner's key.
pub type Canceller {
  CancelWithKey(VerificationKeyHash)
  CancelWithScript(ScriptHash)
}

/// The datum a receiver gets with the swap proceeds or a refund.
pub type ReceiverDatum {
  NoReceiverDatum
  ReceiverDatumHash(ByteArray)
  ReceiverInlineDatum(Data)
}

/// An asset as Minswap writes it: (policy id, asset name).
pub type MinswapAsset {
  policy: PolicyId,
  name: AssetName,
}

/// Swap direction relative to the pool's (asset A, asset B) pair.
pub type Direction {
  BToA
  AToB
}

/// How much of the input asset an order swaps.
pub type SwapAmount {
  SpecificAmount(Int)
  AllExcept(Int)
}

/// The order step. The guard accepts `SwapExactIn` only; any other step
/// constructor fails to decode and so rejects the order.
pub type OrderStep {
  SwapExactIn {
    direction: Direction,
    amount: SwapAmount,
    minimum_receive: Int,
    killable: Data,
  }
}

/// A Minswap V2 order datum (nine fields).
pub type OrderDatum {
  canceller: Canceller,
  refund_receiver: Address,
  refund_receiver_datum: ReceiverDatum,
  success_receiver: Address,
  success_receiver_datum: ReceiverDatum,
  lp_asset: MinswapAsset,
  step: OrderStep,
  max_batcher_fee: Int,
  expiry: Data,
}

/// A Minswap V2 pool datum (ten fields).
pub type PoolDatum {
  batching_stake_credential: Data,
  asset_a: MinswapAsset,
  asset_b: MinswapAsset,
  total_liquidity: Int,
  reserve_a: Int,
  reserve_b: Int,
  base_fee_a_numerator: Int,
  base_fee_b_numerator: Int,
  fee_sharing_numerator: Data,
  allow_dynamic_fee: Data,
}

/// Minswap V2 fees are expressed over this denominator (basis points).
pub const fee_denominator = 10_000

/// Asset name of the Minswap V2 pool authentication NFT ("MSP").
pub const pool_nft_name = "MSP"

/// The LP token name Minswap V2 gives the pool of an (asset A, asset B) pair:
/// `sha3_256(sha3_256(policy_a ++ name_a) ++ sha3_256(policy_b ++ name_b))`.
/// Mirrors Minswap V2's `compute_lp_asset_name`. A pool's LP token name is
/// fixed by its pair, so this ties an order's LP token to the pair it trades.
pub fn lp_name(asset_a: MinswapAsset, asset_b: MinswapAsset) -> AssetName {
  let ident = fn(asset: MinswapAsset) {
    sha3_256(bytearray.concat(asset.policy, asset.name))
  }
  sha3_256(bytearray.concat(ident(asset_a), ident(asset_b)))
}

/// Output a constant-product pool pays for `amount_in`, after the pool's fee
/// (`fee_bps` over 10 000). Mirrors Minswap V2's swap-exact-in formula.
pub fn amount_out(
  reserve_in: Int,
  reserve_out: Int,
  amount_in: Int,
  fee_bps: Int,
) -> Int {
  let in_with_fee = amount_in * ( fee_denominator - fee_bps )
  in_with_fee * reserve_out / ( reserve_in * fee_denominator + in_with_fee )
}

/// The quote for an order against a pool: what the pool would pay now.
pub fn quote(pool: PoolDatum, direction: Direction, amount_in: Int) -> Int {
  when direction is {
    AToB ->
      amount_out(
        pool.reserve_a,
        pool.reserve_b,
        amount_in,
        pool.base_fee_a_numerator,
      )
    BToA ->
      amount_out(
        pool.reserve_b,
        pool.reserve_a,
        amount_in,
        pool.base_fee_b_numerator,
      )
  }
}

/// Whether `minimum_receive` is within `max_slippage_bps` of the quote.
pub fn fair_minimum(
  minimum_receive: Int,
  quoted: Int,
  max_slippage_bps: Int,
) -> Bool {
  minimum_receive > 0 && minimum_receive * fee_denominator >= quoted * (
    fee_denominator - max_slippage_bps
  )
}

/// Whether a Minswap asset is ADA.
pub fn is_ada(asset: MinswapAsset) -> Bool {
  asset.policy == ""
}

/// The asset an order swaps in, for a direction on a pool.
pub fn asset_in(pool: PoolDatum, direction: Direction) -> MinswapAsset {
  when direction is {
    AToB -> pool.asset_a
    BToA -> pool.asset_b
  }
}

/// The least value an order output must hold to fund its swap:
/// `amount_in` of the input asset plus `batcher_fee` lovelace.
pub fn order_funding(
  pool: PoolDatum,
  direction: Direction,
  amount_in: Int,
  batcher_fee: Int,
) -> Assets {
  let input = asset_in(pool, direction)
  assets.from_asset(input.policy, input.name, amount_in)
    |> assets.add(assets.ada_policy_id, assets.ada_asset_name, batcher_fee)
}

/// The ADA value of a swap, used as the base of Yada's fee: the ADA going in
/// for ADA → token, the quoted ADA coming out for token → ADA, zero otherwise.
pub fn ada_value(
  pool: PoolDatum,
  direction: Direction,
  amount_in: Int,
  quoted: Int,
) -> Int {
  when direction is {
    AToB ->
      if is_ada(pool.asset_a) {
        amount_in
      } else if is_ada(pool.asset_b) {
        quoted
      } else {
        0
      }
    BToA ->
      if is_ada(pool.asset_b) {
        amount_in
      } else if is_ada(pool.asset_a) {
        quoted
      } else {
        0
      }
  }
}

test amount_out_matches_preprod_swap() {
  // 10 ADA into the preprod ADA/tUSDM pool quoted ~6.21 tUSDM (see README).
  let out = amount_out(1_000_000_000, 625_000_000, 10_000_000, 30)
  out > 6_000_000 && out < 6_300_000
}

test lp_name_matches_preprod_pools() {
  // LP token names of the live preprod pools Yada trades on (off-chain
  // `ADA_TUSDM_PREPROD` and `ADA_MIN_PREPROD`).
  let ada = MinswapAsset { policy: "", name: "" }
  and {
    lp_name(
      ada,
      MinswapAsset {
        policy: #"11c93226aabf1e9157620857d9ac013ba111680bd837f62a7ca90214",
        name: #"0014df10745553444d",
      },
    ) == #"9e31ea789e7067d3ea0b557c6b088a896d21e4d88054d7c191d8cd06a8ea8398",
    lp_name(
      ada,
      MinswapAsset {
        policy: #"e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72",
        name: #"4d494e",
      },
    ) == #"6c3ea488e6ff940bb6fb1b18fd605b5931d9fefde6440117015ba484cf321200",
  }
}

test amount_out_zero_in() {
  amount_out(1_000, 1_000, 0, 30) == 0
}

test fair_minimum_accepts_one_percent() {
  fair_minimum(99, 100, 100)
}

test fair_minimum_rejects_two_percent() {
  !fair_minimum(98, 100, 100)
}

test fair_minimum_rejects_zero() {
  !fair_minimum(0, 0, 100)
}

test order_funding_ada_in() {
  let pool = PoolDatum {
    batching_stake_credential: 0,
    asset_a: MinswapAsset { policy: "", name: "" },
    asset_b: MinswapAsset { policy: #"aa", name: "t" },
    total_liquidity: 0,
    reserve_a: 0,
    reserve_b: 0,
    base_fee_a_numerator: 30,
    base_fee_b_numerator: 30,
    fee_sharing_numerator: 0,
    allow_dynamic_fee: 0,
  }
  and {
    order_funding(pool, AToB, 10, 2) == assets.from_lovelace(12),
    order_funding(pool, BToA, 10, 2) == (
      assets.from_lovelace(2) |> assets.add(#"aa", "t", 10)
    ),
  }
}
