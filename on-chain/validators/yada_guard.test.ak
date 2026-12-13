//// Tests for the Yada guard spender script: realistic wallet spends built
//// from mock transactions, covering the happy paths and the attacks the
//// guard exists to stop.

use aiken/crypto.{ScriptHash}
use aiken/fuzz
use cardano/address.{Address, Inline, Script, VerificationKey, from_script}
use cardano/assets
use cardano/certificate.{RegisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}
use yada/guard.{GuardConfig}
use yada/minswap.{
  AToB, BToA, CancelWithKey, MinswapAsset, NoReceiverDatum, OrderDatum,
  PoolDatum, ReceiverInlineDatum, SpecificAmount, SwapExactIn,
}
use yada_guard

// ------------------------------------------------------------------ fixtures

const guard_hash = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const wallet_hash = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const owner_key = #"01010101010101010101010101010101010101010101010101010101"

const owner_stake = #"02020202020202020202020202020202020202020202020202020202"

const agent_key = #"03030303030303030303030303030303030303030303030303030303"

const thief_key = #"04040404040404040404040404040404040404040404040404040404"

const treasury_key = #"05050505050505050505050505050505050505050505050505050505"

const order_script = #"da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a"

const pool_script = #"d6ba9b7509eac866288ff5072d2a18205ac56f744bc82dcd808cb8fe"

const pool_policy = #"d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b"

const usdm_policy = #"11c93226aabf1e9157620857d9ac013ba111680bd837f62a7ca90214"

const usdm_name = #"0014df10745553444d"

/// The ADA/USDM pool's LP token name, as Minswap V2 derives it from the pair.
const lp_name =
  #"9e31ea789e7067d3ea0b557c6b088a896d21e4d88054d7c191d8cd06a8ea8398"

const wallet_token = "YADA"

fn owner() -> Address {
  Address {
    payment_credential: VerificationKey(owner_key),
    stake_credential: Some(Inline(VerificationKey(owner_stake))),
  }
}

fn key_address(key: ByteArray) -> Address {
  Address { payment_credential: VerificationKey(key), stake_credential: None }
}

fn config() -> GuardConfig {
  GuardConfig {
    owner: owner(),
    order_script,
    pool_script,
    pool_policy,
    treasury: key_address(treasury_key),
    max_fee_bps: 30,
    max_slippage_bps: 100,
    max_batcher_fee: 2_000_000,
  }
}

fn stateless() -> Pairs<ScriptHash, Data> {
  let zero: Data = 0
  [Pair(guard_hash, zero)]
}

fn wallet_output(lovelace: Int, spenders: Pairs<ScriptHash, Data>) -> Output {
  Output {
    address: from_script(wallet_hash),
    value: assets.from_lovelace(lovelace)
      |> assets.add(wallet_hash, wallet_token, 1),
    datum: InlineDatum(WalletDatum { spenders, depositors: [] }),
    reference_script: None,
  }
}

fn out_ref(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: index,
  }
}

fn wallet_input(lovelace: Int) -> Input {
  Input {
    output_reference: out_ref(0),
    output: wallet_output(lovelace, stateless()),
  }
}

/// The agent's own UTxO: pays the network fee and any treasury top-up.
fn agent_input() -> Input {
  Input {
    output_reference: out_ref(1),
    output: Output {
      address: key_address(agent_key),
      value: assets.from_lovelace(30_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// The live ADA/USDM pool: 1 000 ADA against 625 USDM, 0.3% fee.
fn pool_datum() -> PoolDatum {
  PoolDatum {
    batching_stake_credential: 0,
    asset_a: MinswapAsset { policy: "", name: "" },
    asset_b: MinswapAsset { policy: usdm_policy, name: usdm_name },
    total_liquidity: 1_000_000,
    reserve_a: 1_000_000_000,
    reserve_b: 625_000_000,
    base_fee_a_numerator: 30,
    base_fee_b_numerator: 30,
    fee_sharing_numerator: 0,
    allow_dynamic_fee: 0,
  }
}

fn pool_input(with_nft: Bool) -> Input {
  let base = assets.from_lovelace(1_000_000_000)
    |> assets.add(usdm_policy, usdm_name, 625_000_000)
    |> assets.add(pool_policy, lp_name, 9_000_000)
  let value = if with_nft {
    assets.add(base, pool_policy, minswap.pool_nft_name, 1)
  } else {
    base
  }
  Input {
    output_reference: out_ref(9),
    output: Output {
      address: from_script(pool_script),
      value,
      datum: InlineDatum(pool_datum()),
      reference_script: None,
    },
  }
}

/// The smallest minimum the guard accepts for a `cut` (in bps) below the quote,
/// rounded up as the off-chain code does.
fn min_after(quote: Int, cut: Int) -> Int {
  ( quote * ( 10_000 - cut ) + 9_999 ) / 10_000
}

/// Quote for 10 ADA → USDM on the pool above.
fn quoted() -> Int {
  minswap.amount_out(1_000_000_000, 625_000_000, 10_000_000, 30)
}

fn order(receiver: Address, minimum: Int) -> OrderDatum {
  OrderDatum {
    canceller: CancelWithKey(owner_key),
    refund_receiver: receiver,
    refund_receiver_datum: NoReceiverDatum,
    success_receiver: receiver,
    success_receiver_datum: NoReceiverDatum,
    lp_asset: MinswapAsset { policy: pool_policy, name: lp_name },
    step: SwapExactIn {
      direction: AToB,
      amount: SpecificAmount(10_000_000),
      minimum_receive: minimum,
      killable: 0,
    },
    max_batcher_fee: 2_000_000,
    expiry: 0,
  }
}

fn order_output(datum: OrderDatum) -> Output {
  Output {
    address: Address {
      payment_credential: Script(order_script),
      stake_credential: Some(Inline(VerificationKey(owner_stake))),
    },
    // 10 ADA swapped + 2 ADA batcher fee + 2 ADA deposit
    value: assets.from_lovelace(14_000_000),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn pay(address: Address, lovelace: Int) -> Output {
  Output {
    address,
    value: assets.from_lovelace(lovelace),
    datum: NoDatum,
    reference_script: None,
  }
}

/// 0.3% of 10 ADA.
const fee = 30_000

fn tx(
  wallet_before: Int,
  outputs: List<Output>,
  reference_inputs: List<Input>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [wallet_input(wallet_before), agent_input()],
    reference_inputs,
    outputs,
  }
}

fn withdraw(t: Transaction) -> Bool {
  yada_guard.yada_guard.withdraw(
    Script(wallet_hash),
    wallet_token,
    config(),
    0,
    Script(guard_hash),
    t,
  )
}

/// A fair swap: 10 ADA to USDM for the owner, 0.3% to the treasury (topped up
/// to the minimum UTxO by the agent), the rest back to the wallet.
fn good_swap(datum: OrderDatum, treasury_from_wallet: Int) -> Transaction {
  tx(
    100_000_000,
    [
      wallet_output(
        100_000_000 - 14_000_000 - treasury_from_wallet,
        stateless(),
      ),
      order_output(datum),
      pay(key_address(treasury_key), 1_000_000),
      pay(key_address(agent_key), 29_000_000 + treasury_from_wallet),
    ],
    [pool_input(True)],
  )
}

// ---------------------------------------------------------------- happy paths

test fair_swap_to_owner_passes() {
  withdraw(good_swap(order(owner(), min_after(quoted(), 100)), fee))
}

test swap_with_no_fee_passes() {
  withdraw(good_swap(order(owner(), quoted()), 0))
}

test swap_without_treasury_output_passes() {
  // How the app swaps today: no Yada fee and no treasury output at all.
  withdraw(
    tx(
      100_000_000,
      [
        wallet_output(100_000_000 - 14_000_000, stateless()),
        order_output(order(owner(), quoted())),
        pay(key_address(agent_key), 30_000_000),
      ],
      [pool_input(True)],
    ),
  )
}

test token_to_ada_swap_passes() {
  let datum = OrderDatum {
    ..order(owner(), 0),
    step: SwapExactIn {
      direction: BToA,
      amount: SpecificAmount(10_000_000),
      minimum_receive: minswap.amount_out(
        625_000_000,
        1_000_000_000,
        10_000_000,
        30,
      ),
      killable: 0,
    },
  }
  // The order holds the 10 USDM it swaps plus the batcher fee and deposit.
  let t = tx(
    100_000_000,
    [
      wallet_output(100_000_000 - 4_000_000, stateless()),
      Output {
        ..order_output(datum),
        value: assets.from_lovelace(4_000_000)
          |> assets.add(usdm_policy, usdm_name, 10_000_000),
      },
      pay(key_address(agent_key), 29_000_000),
    ],
    [pool_input(True)],
  )
  let wallet_in = Input {
    output_reference: out_ref(0),
    output: Output {
      ..wallet_output(100_000_000, stateless()),
      value: assets.from_lovelace(100_000_000)
        |> assets.add(wallet_hash, wallet_token, 1)
        |> assets.add(usdm_policy, usdm_name, 10_000_000),
    },
  }
  withdraw(Transaction { ..t, inputs: [wallet_in, agent_input()] })
}

test send_back_to_owner_passes() {
  withdraw(
    tx(
      100_000_000,
      [wallet_output(60_000_000, stateless()), pay(owner(), 40_000_000)],
      [],
    ),
  )
}

test agent_moving_own_funds_passes() {
  withdraw(
    tx(
      100_000_000,
      [
        wallet_output(100_000_000, stateless()),
        pay(key_address(agent_key), 29_800_000),
      ],
      [],
    ),
  )
}

// -------------------------------------------------------------------- attacks

test swap_proceeds_to_thief_fails() fail {
  withdraw(good_swap(order(key_address(thief_key), quoted()), fee))
}

test refund_to_thief_fails() fail {
  let datum = OrderDatum {
    ..order(owner(), quoted()),
    refund_receiver: key_address(thief_key),
  }
  withdraw(good_swap(datum, fee))
}

test agent_can_cancel_order_fails() fail {
  let datum = OrderDatum {
    ..order(owner(), quoted()),
    canceller: CancelWithKey(agent_key),
  }
  withdraw(good_swap(datum, fee))
}

test receiver_datum_fails() fail {
  let datum = OrderDatum {
    ..order(owner(), quoted()),
    success_receiver_datum: ReceiverInlineDatum(0),
  }
  withdraw(good_swap(datum, fee))
}

test unfair_minimum_fails() fail {
  // Asks for half the quote: a sandwich attacker would take the rest.
  withdraw(good_swap(order(owner(), quoted() / 2), fee))
}

test zero_minimum_fails() fail {
  withdraw(good_swap(order(owner(), 0), fee))
}

test high_batcher_fee_fails() fail {
  let datum = OrderDatum {
    ..order(owner(), quoted()),
    max_batcher_fee: 5_000_000,
  }
  withdraw(good_swap(datum, fee))
}

test missing_pool_fails() fail {
  let t = good_swap(order(owner(), quoted()), fee)
  withdraw(Transaction { ..t, reference_inputs: [] })
}

test fake_pool_without_nft_fails() fail {
  let t = good_swap(order(owner(), quoted()), fee)
  withdraw(Transaction { ..t, reference_inputs: [pool_input(False)] })
}

/// A genuine pool (pool NFT, pool script) whose pair is ADA / the ADA-USDM
/// LP token, so it holds the order's LP token as a reserve. Its price is
/// skewed so a far-too-low minimum looks fair against it: 1 000 ADA against
/// 1 LP token.
fn lp_token_pool_input() -> Input {
  let lp_asset = MinswapAsset { policy: pool_policy, name: lp_name }
  let ada = MinswapAsset { policy: "", name: "" }
  let datum = PoolDatum {
    ..pool_datum(),
    asset_a: ada,
    asset_b: lp_asset,
    reserve_a: 1_000_000_000,
    reserve_b: 1,
  }
  Input {
    output_reference: out_ref(8),
    output: Output {
      address: from_script(pool_script),
      value: assets.from_lovelace(1_000_000_000)
        |> assets.add(pool_policy, lp_name, 1)
        |> assets.add(pool_policy, minswap.lp_name(ada, lp_asset), 9_000_000)
        |> assets.add(pool_policy, minswap.pool_nft_name, 1),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

test pool_of_another_pair_fails() fail {
  // The fake-pool attack: the order names the ADA/USDM LP token but the only
  // pool shown is the ADA / LP-token pool, which quotes ~0. A minimum of 1
  // would pass the price check against it.
  let t = good_swap(order(owner(), 1), fee)
  withdraw(Transaction { ..t, reference_inputs: [lp_token_pool_input()] })
}

test pool_of_another_pair_listed_first_is_skipped() {
  // With both pools shown, the guard prices against the order's own pair.
  let t = good_swap(order(owner(), min_after(quoted(), 100)), fee)
  withdraw(
    Transaction {
      ..t,
      reference_inputs: [lp_token_pool_input(), pool_input(True)],
    },
  )
}

test pool_of_another_pair_listed_first_still_checks_price() fail {
  let t = good_swap(order(owner(), 1), fee)
  withdraw(
    Transaction {
      ..t,
      reference_inputs: [lp_token_pool_input(), pool_input(True)],
    },
  )
}

test order_claiming_more_than_it_holds_fails() fail {
  // Claims to swap 10 000 ADA while holding 14 ADA, to inflate the fee base
  // and let the wallet pay a 30 ADA "fee".
  let q = minswap.amount_out(1_000_000_000, 625_000_000, 10_000_000_000, 30)
  let datum = OrderDatum {
    ..order(owner(), q),
    step: SwapExactIn {
      direction: AToB,
      amount: SpecificAmount(10_000_000_000),
      minimum_receive: q,
      killable: 0,
    },
  }
  withdraw(
    tx(
      100_000_000,
      [
        wallet_output(100_000_000 - 14_000_000 - 30_000_000, stateless()),
        order_output(datum),
        pay(key_address(treasury_key), 30_000_000),
        pay(key_address(agent_key), 30_000_000),
      ],
      [pool_input(True)],
    ),
  )
}

test token_order_without_tokens_fails() fail {
  // Claims to swap 10 USDM but carries only ADA.
  let datum = OrderDatum {
    ..order(owner(), 0),
    step: SwapExactIn {
      direction: BToA,
      amount: SpecificAmount(10_000_000),
      minimum_receive: minswap.amount_out(
        625_000_000,
        1_000_000_000,
        10_000_000,
        30,
      ),
      killable: 0,
    },
  }
  withdraw(good_swap(datum, 0))
}

test order_without_batcher_fee_fails() fail {
  // Holds exactly the 10 ADA it swaps: nothing left for the 2 ADA batcher fee.
  let t = good_swap(order(owner(), quoted()), 0)
  let outputs = [
    wallet_output(90_000_000, stateless()),
    Output {
      ..order_output(order(owner(), quoted())),
      value: assets.from_lovelace(10_000_000),
    },
    pay(key_address(treasury_key), 1_000_000),
    pay(key_address(agent_key), 29_000_000),
  ]
  withdraw(Transaction { ..t, outputs })
}

test fee_above_cap_fails() {
  // The wallet pays the whole 1 ADA treasury output: far above 0.3%.
  !withdraw(good_swap(order(owner(), quoted()), 1_000_000))
}

test payment_to_stranger_fails() {
  !withdraw(
    tx(
      100_000_000,
      [
        wallet_output(90_000_000, stateless()),
        pay(key_address(thief_key), 10_000_000),
      ],
      [],
    ),
  )
}

test token_theft_fails() {
  let wallet_in = Input {
    output_reference: out_ref(0),
    output: Output {
      ..wallet_output(100_000_000, stateless()),
      value: assets.from_lovelace(100_000_000)
        |> assets.add(wallet_hash, wallet_token, 1)
        |> assets.add(usdm_policy, usdm_name, 50_000_000),
    },
  }
  let thief_out = Output {
    ..pay(key_address(thief_key), 2_000_000),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(usdm_policy, usdm_name, 50_000_000),
  }
  !withdraw(
    Transaction {
      ..placeholder,
      inputs: [wallet_in, agent_input()],
      outputs: [
        wallet_output(100_000_000, stateless()),
        thief_out,
        pay(key_address(agent_key), 27_800_000),
      ],
    },
  )
}

test rewritten_state_fails() fail {
  let changed: Data = 1
  let t = good_swap(order(owner(), quoted()), fee)
  let outputs = [
    wallet_output(86_000_000 - fee, [Pair(guard_hash, changed)]),
    ..t.outputs
  ]
  withdraw(Transaction { ..t, outputs })
}

/// Property: whatever amount the agent sends to a stranger, it is rejected.
test any_payment_to_stranger_fails(amount via fuzz.int_between(1, 100_000_000)) {
  !withdraw(
    tx(
      100_000_000,
      [
        wallet_output(100_000_000 - amount, stateless()),
        pay(key_address(thief_key), amount),
      ],
      [],
    ),
  )
}

/// Property: a minimum within the 1% slippage window always passes.
test slippage_within_window_passes(cut via fuzz.int_between(0, 100)) {
  withdraw(good_swap(order(owner(), min_after(quoted(), cut)), fee))
}

/// Property: a minimum below the 1% slippage window always fails.
test slippage_beyond_window_fails(cut via fuzz.int_between(101, 5_000)) fail {
  withdraw(good_swap(order(owner(), min_after(quoted(), cut)), fee))
}

// ------------------------------------------------------------- registration

fn publish(c: GuardConfig, data: Data) -> Bool {
  let t = Transaction {
    ..placeholder,
    outputs: [wallet_output(2_000_000, [Pair(guard_hash, data)])],
  }
  yada_guard.yada_guard.publish(
    Script(wallet_hash),
    wallet_token,
    c,
    0,
    RegisterCredential { credential: Script(guard_hash), deposit: Never },
    t,
  )
}

test register_with_sane_config_passes() {
  publish(config(), 0)
}

test register_with_fee_above_one_percent_fails() {
  !publish(GuardConfig { ..config(), max_fee_bps: 500 }, 0)
}

test register_with_state_fails() {
  !publish(config(), 7)
}
