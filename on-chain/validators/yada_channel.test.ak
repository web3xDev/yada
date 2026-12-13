//// Tests for the Yada channel script: realistic close and refund
//// transactions, and the attacks the script exists to stop. Signatures are
//// real ed25519 signatures made off-chain over `channel.voucher_message`
//// with fixed test keys (seed 0x11.. for the agent, 0x22.. for the thief).

use aiken/crypto.{blake2b_224}
use aiken/fuzz
use aiken/interval
use cardano/address.{Address, Inline, VerificationKey, from_script}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use yada/channel.{ChannelDatum, Claim, Refund, voucher_message}
use yada_channel

// ------------------------------------------------------------------ fixtures

const channel_hash = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const yada_key = #"0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a"

const agent_stake = #"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b"

const thief_key_hash =
  #"0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c"

const agent_vk =
  #"d04ab232742bb4ab3a1368bd4615e4e6d0224ab71a016baf8520a332c9778737"

const thief_vk =
  #"a09aa5f47a6759802ff955f8dc2d2a14a5c99d23be97f864127ff9383455a4f0"

// Agent's voucher "3 ADA" for channel #a1..a1#0.
const sig_a1_3 =
  #"ee8b9a48d784bd9b84a7167d25276c1281e858b2477dc98c1baac218fc0a5f2694e94501567c5c567125ddf2beac4aba4c1ca02fa0ace3124e5a6c5d9f34ac0a"

// Agent's voucher "10 ADA" (everything) for channel #a1..a1#0.
const sig_a1_10 =
  #"2480cb23fe3c71ba6e564b8c67361e9c57eb7cb5efcb0f7ddd8f0f4422f8e98df4354201319133be614e38b06315a5d8cb96eba13bc58522c22a2785af76a807"

// Agent's voucher "11 ADA" (more than locked) for channel #a1..a1#0.
const sig_a1_11 =
  #"9dc9fc8f6b015b324b5fbbc1bfb50c3a382f9d57ad09887c327966b75439cb585eda3cae41c09acb976e763768e21bd057295b118bf8fa912bd5f3d492065f08"

// Agent's voucher "3 ADA" for a different channel, #a2..a2#1.
const sig_a2_3 =
  #"fff1b01b6b2aeff2f042bb8b491e3ff1f824e6a59d76a8ff5e1bd5492ce104bd4f31ff3d309183a0240015ce08fd35fe94e48eb50fcfd23f4095987930cf0c01"

// The thief's own key signing "3 ADA" for channel #a1..a1#0.
const sig_thief_a1_3 =
  #"d17e3a2f7d5f7bef1843696bb234e951a67de9d777606ecdfbcae4e007ac0f601b89b17dfa0dfeeda5a18a64362bfe7045a0b08328ae2ca9cb36c0b9a750cf04"

const locked = 10_000_000

const expires = 1_000_000

const token_policy = #"11c93226aabf1e9157620857d9ac013ba111680bd837f62a7ca90214"

fn agent_address() -> Address {
  Address {
    payment_credential: VerificationKey(blake2b_224(agent_vk)),
    stake_credential: Some(Inline(VerificationKey(agent_stake))),
  }
}

fn key_address(key: ByteArray) -> Address {
  Address { payment_credential: VerificationKey(key), stake_credential: None }
}

fn datum() -> ChannelDatum {
  ChannelDatum { agent_key: agent_vk, agent_address: agent_address(), expires }
}

fn ref_a1() -> OutputReference {
  OutputReference {
    transaction_id: #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
    output_index: 0,
  }
}

fn ref_a2() -> OutputReference {
  OutputReference {
    transaction_id: #"a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2",
    output_index: 1,
  }
}

fn channel_input(r: OutputReference, value: assets.Assets) -> Input {
  Input {
    output_reference: r,
    output: Output {
      address: from_script(channel_hash),
      value,
      datum: InlineDatum(datum()),
      reference_script: None,
    },
  }
}

fn yada_fee_input() -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0",
      output_index: 0,
    },
    output: pay(key_address(yada_key), 5_000_000),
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

/// The agent's rest output for channel a1: tagged with the channel reference.
fn rest(address: Address, lovelace: Int) -> Output {
  Output { ..pay(address, lovelace), datum: InlineDatum(ref_a1()) }
}

/// A claim of `amount` from channel a1 (10 ADA), signed by Yada, valid until
/// just before the deadline, paying `back` to `to`.
fn claim_tx(amount: Int, to: Address, back: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      channel_input(ref_a1(), assets.from_lovelace(locked)),
      yada_fee_input(),
    ],
    outputs: [pay(key_address(yada_key), amount), rest(to, back)],
    extra_signatories: [yada_key],
    validity_range: interval.between(expires - 100_000, expires - 1),
  }
}

fn claim(t: Transaction, amount: Int, signature: ByteArray) -> Bool {
  yada_channel.yada_channel.spend(
    yada_key,
    Some(datum()),
    Claim { amount, signature },
    ref_a1(),
    t,
  )
}

fn refund_tx(signer: ByteArray, from: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [channel_input(ref_a1(), assets.from_lovelace(locked))],
    outputs: [rest(agent_address(), locked)],
    extra_signatories: [signer],
    validity_range: interval.after(from),
  }
}

fn refund(t: Transaction) -> Bool {
  yada_channel.yada_channel.spend(yada_key, Some(datum()), Refund, ref_a1(), t)
}

// ------------------------------------------------------------- voucher bytes

test voucher_message_layout() {
  // 15 + 32 + 4 + 8 bytes, prefix first, amount last.
  voucher_message(ref_a1(), 3_000_000) == #"594144412d4348414e4e454c2d5631a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a10000000000000000002dc6c0"
}

// ------------------------------------------------------------- happy paths

test claim_latest_voucher_passes() {
  claim(claim_tx(3_000_000, agent_address(), 7_000_000), 3_000_000, sig_a1_3)
}

test claim_with_extra_back_to_agent_passes() {
  claim(claim_tx(3_000_000, agent_address(), 8_000_000), 3_000_000, sig_a1_3)
}

test claim_everything_without_rest_output_passes() {
  let t = Transaction {
    ..claim_tx(10_000_000, agent_address(), 0),
    outputs: [pay(key_address(yada_key), 10_000_000)],
  }
  claim(t, 10_000_000, sig_a1_10)
}

test claim_returns_tokens_to_agent_passes() {
  let value = assets.add(assets.from_lovelace(locked), token_policy, "T", 5)
  let back = assets.add(assets.from_lovelace(7_000_000), token_policy, "T", 5)
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    inputs: [channel_input(ref_a1(), value), yada_fee_input()],
    outputs: [
      pay(key_address(yada_key), 3_000_000),
      Output { ..rest(agent_address(), 0), value: back },
    ],
  }
  claim(t, 3_000_000, sig_a1_3)
}

test refund_after_deadline_passes() {
  refund(refund_tx(blake2b_224(agent_vk), expires + 1))
}

// --------------------------------------------------------- claim attacks

test claim_without_yada_signature_fails() {
  // The agent tries to close early with an old, smaller voucher.
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    extra_signatories: [blake2b_224(agent_vk)],
  }
  !claim(t, 3_000_000, sig_a1_3)
}

test claim_with_thief_signature_fails() {
  !claim(
    claim_tx(3_000_000, agent_address(), 7_000_000),
    3_000_000,
    sig_thief_a1_3,
  )
}

test claim_with_voucher_of_other_channel_fails() {
  !claim(claim_tx(3_000_000, agent_address(), 7_000_000), 3_000_000, sig_a2_3)
}

test claim_with_raised_amount_fails() {
  // Voucher says 3 ADA, Yada asks for 10.
  let t = Transaction {
    ..claim_tx(10_000_000, agent_address(), 0),
    outputs: [pay(key_address(yada_key), 10_000_000)],
  }
  !claim(t, 10_000_000, sig_a1_3)
}

test claim_more_than_locked_fails() {
  // A real voucher for 11 ADA, but the channel only holds 10.
  let t = Transaction {
    ..claim_tx(11_000_000, agent_address(), 0),
    outputs: [pay(key_address(yada_key), 10_000_000)],
  }
  !claim(t, 11_000_000, sig_a1_11)
}

test claim_zero_fails() {
  !claim(claim_tx(0, agent_address(), 10_000_000), 0, sig_a1_3)
}

test claim_negative_fails() {
  !claim(claim_tx(-1, agent_address(), 10_000_000), -1, sig_a1_3)
}

test claim_short_rest_fails() {
  !claim(claim_tx(3_000_000, agent_address(), 6_999_999), 3_000_000, sig_a1_3)
}

test claim_rest_to_thief_fails() {
  !claim(
    claim_tx(3_000_000, key_address(thief_key_hash), 7_000_000),
    3_000_000,
    sig_a1_3,
  )
}

test claim_rest_to_agent_key_with_other_stake_fails() {
  let wrong_stake = Address {
    payment_credential: VerificationKey(blake2b_224(agent_vk)),
    stake_credential: Some(Inline(VerificationKey(thief_key_hash))),
  }
  !claim(claim_tx(3_000_000, wrong_stake, 7_000_000), 3_000_000, sig_a1_3)
}

test claim_rest_split_over_two_outputs_fails() {
  // Each output alone is short; the rest must arrive in one output.
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    outputs: [
      pay(key_address(yada_key), 3_000_000),
      pay(agent_address(), 3_500_000),
      pay(agent_address(), 3_500_000),
    ],
  }
  !claim(t, 3_000_000, sig_a1_3)
}

test claim_keeping_tokens_fails() {
  let value = assets.add(assets.from_lovelace(locked), token_policy, "T", 5)
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    inputs: [channel_input(ref_a1(), value), yada_fee_input()],
  }
  !claim(t, 3_000_000, sig_a1_3)
}

test claim_at_deadline_fails() {
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    validity_range: interval.between(expires - 100_000, expires),
  }
  !claim(t, 3_000_000, sig_a1_3)
}

test claim_with_open_validity_fails() {
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    validity_range: interval.everything,
  }
  !claim(t, 3_000_000, sig_a1_3)
}

test claim_two_channels_with_one_rest_fails() {
  // Double satisfaction: two 10 ADA channels of the same agent, one 7 ADA
  // output meant to count as the rest of both.
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    inputs: [
      channel_input(ref_a1(), assets.from_lovelace(locked)),
      channel_input(ref_a2(), assets.from_lovelace(locked)),
      yada_fee_input(),
    ],
    outputs: [
      pay(key_address(yada_key), 13_000_000),
      pay(agent_address(), 7_000_000),
    ],
  }
  !claim(t, 3_000_000, sig_a1_3)
}

test claim_rest_without_channel_tag_fails() {
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    outputs: [
      pay(key_address(yada_key), 3_000_000),
      pay(agent_address(), 7_000_000),
    ],
  }
  !claim(t, 3_000_000, sig_a1_3)
}

test claim_rest_tagged_for_other_channel_fails() {
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    outputs: [
      pay(key_address(yada_key), 3_000_000),
      Output { ..pay(agent_address(), 7_000_000), datum: InlineDatum(ref_a2()) },
    ],
  }
  !claim(t, 3_000_000, sig_a1_3)
}

test claim_shares_rest_with_other_script_fails() {
  // Double satisfaction across scripts: a second channel of the same agent at
  // another script hash (a redeploy, a rotated Yada key) closed in the same
  // transaction. The single 7 ADA output is tagged for a2, so a1 gets nothing.
  let other = Input {
    ..channel_input(ref_a2(), assets.from_lovelace(locked)),
    output: Output {
      ..channel_input(ref_a2(), assets.from_lovelace(locked)).output,
      address: from_script(
        #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      ),
    },
  }
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    inputs: [
      channel_input(ref_a1(), assets.from_lovelace(locked)),
      other,
      yada_fee_input(),
    ],
    outputs: [
      pay(key_address(yada_key), 13_000_000),
      Output { ..pay(agent_address(), 7_000_000), datum: InlineDatum(ref_a2()) },
    ],
  }
  !claim(t, 3_000_000, sig_a1_3)
}

test claim_two_channels_each_with_own_rest_at_other_script_passes() {
  // The honest version of the above: one tagged rest output per channel.
  let other = Input {
    ..channel_input(ref_a2(), assets.from_lovelace(locked)),
    output: Output {
      ..channel_input(ref_a2(), assets.from_lovelace(locked)).output,
      address: from_script(
        #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
      ),
    },
  }
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    inputs: [
      channel_input(ref_a1(), assets.from_lovelace(locked)),
      other,
      yada_fee_input(),
    ],
    outputs: [
      pay(key_address(yada_key), 6_000_000),
      rest(agent_address(), 7_000_000),
      Output { ..pay(agent_address(), 7_000_000), datum: InlineDatum(ref_a2()) },
    ],
  }
  claim(t, 3_000_000, sig_a1_3)
}

test claim_with_other_ref_than_input_fails() fail {
  // The script is run for an input that isn't in the transaction.
  yada_channel.yada_channel.spend(
    yada_key,
    Some(datum()),
    Claim { amount: 3_000_000, signature: sig_a2_3 },
    ref_a2(),
    claim_tx(3_000_000, agent_address(), 7_000_000),
  )
}

test spend_without_datum_fails() fail {
  yada_channel.yada_channel.spend(
    yada_key,
    None,
    Claim { amount: 3_000_000, signature: sig_a1_3 },
    ref_a1(),
    claim_tx(3_000_000, agent_address(), 7_000_000),
  )
}

test claim_with_other_yada_key_fails() {
  // A channel script made for another payee does not accept our close.
  !yada_channel.yada_channel.spend(
    thief_key_hash,
    Some(datum()),
    Claim { amount: 3_000_000, signature: sig_a1_3 },
    ref_a1(),
    claim_tx(3_000_000, agent_address(), 7_000_000),
  )
}

// -------------------------------------------------------- refund attacks

test refund_by_yada_before_deadline_passes() {
  // Yada gives up its claim and sends everything home early ("stop").
  let t = Transaction {
    ..refund_tx(yada_key, 0),
    validity_range: interval.between(expires - 10, expires - 1),
  }
  refund(t)
}

test refund_by_yada_before_deadline_to_yada_fails() {
  let t = Transaction {
    ..refund_tx(yada_key, 0),
    validity_range: interval.between(expires - 10, expires - 1),
    outputs: [rest(key_address(yada_key), locked)],
  }
  !refund(t)
}

test refund_before_deadline_fails() {
  let t = Transaction {
    ..refund_tx(blake2b_224(agent_vk), 0),
    validity_range: interval.between(expires - 10, expires - 1),
  }
  !refund(t)
}

test refund_at_deadline_fails() {
  !refund(refund_tx(blake2b_224(agent_vk), expires))
}

test refund_with_open_validity_fails() {
  let t = Transaction {
    ..refund_tx(blake2b_224(agent_vk), 0),
    validity_range: interval.everything,
  }
  !refund(t)
}

test refund_by_anyone_to_owner_passes() {
  // No signature needed: it can only go to the owner.
  and {
    refund(refund_tx(yada_key, expires + 1)),
    refund(refund_tx(blake2b_224(thief_vk), expires + 1)),
    refund(
      Transaction { ..refund_tx(yada_key, expires + 1), extra_signatories: [] },
    ),
  }
}

test refund_by_agent_key_to_thief_fails() {
  // The main attack: a stolen agent key tries to send the deposit elsewhere.
  let t = Transaction {
    ..refund_tx(blake2b_224(agent_vk), expires + 1),
    outputs: [rest(key_address(thief_key_hash), locked)],
  }
  !refund(t)
}

test refund_untagged_to_owner_fails() {
  let t = Transaction {
    ..refund_tx(blake2b_224(agent_vk), expires + 1),
    outputs: [pay(agent_address(), locked)],
  }
  !refund(t)
}

test refund_short_fails() {
  let t = Transaction {
    ..refund_tx(blake2b_224(agent_vk), expires + 1),
    outputs: [
      rest(agent_address(), locked - 1),
      pay(key_address(thief_key_hash), 1),
    ],
  }
  !refund(t)
}

test refund_keeping_tokens_fails() {
  let value = assets.add(assets.from_lovelace(locked), token_policy, "T", 5)
  let t = Transaction {
    ..refund_tx(blake2b_224(agent_vk), expires + 1),
    inputs: [channel_input(ref_a1(), value)],
  }
  !refund(t)
}

test refund_two_channels_with_one_output_fails() {
  let t = Transaction {
    ..refund_tx(blake2b_224(agent_vk), expires + 1),
    inputs: [
      channel_input(ref_a1(), assets.from_lovelace(locked)),
      channel_input(ref_a2(), assets.from_lovelace(locked)),
    ],
  }
  !refund(t)
}

// --------------------------------------------------------------- properties

test any_rest_at_least_owed_passes(
  back via fuzz.int_between(7_000_000, 50_000_000),
) {
  claim(claim_tx(3_000_000, agent_address(), back), 3_000_000, sig_a1_3)
}

test any_rest_below_owed_fails(back via fuzz.int_between(0, 6_999_999)) {
  !claim(claim_tx(3_000_000, agent_address(), back), 3_000_000, sig_a1_3)
}

test any_claim_ending_at_or_after_deadline_fails(
  end via fuzz.int_between(1_000_000, 100_000_000),
) {
  let t = Transaction {
    ..claim_tx(3_000_000, agent_address(), 7_000_000),
    validity_range: interval.between(expires - 100_000, end),
  }
  !claim(t, 3_000_000, sig_a1_3)
}

test any_refund_starting_at_or_before_deadline_fails(
  start via fuzz.int_between(0, 1_000_000),
) {
  !refund(refund_tx(blake2b_224(agent_vk), start))
}

test any_refund_after_deadline_passes(
  start via fuzz.int_between(1_000_001, 100_000_000),
) {
  refund(refund_tx(blake2b_224(agent_vk), start))
}
