//// Yada channel: a one-way payment channel for agents that pay Yada's API.
////
//// The agent locks ADA at the channel script. For every request it signs an
//// off-chain voucher "Yada may take X lovelace from channel C", where X only
//// ever grows. Yada keeps the latest voucher and closes the channel with it
//// before the deadline: X goes to Yada, the rest back to the agent. If Yada
//// never closes it, everything goes back to the owner's address after the
//// deadline (anyone may send it there; nobody can send it anywhere else).
//// Yada may also send everything back early (an owner's "stop").
////
//// See spec/yada-channel.md.

use aiken/collection/list
use aiken/crypto.{
  Signature, VerificationKey, VerificationKeyHash, verify_ed25519_signature,
}
use aiken/interval
use aiken/primitive/bytearray
use cardano/address.{Address}
use cardano/assets.{Assets}
use cardano/transaction.{InlineDatum, Input, OutputReference, Transaction}

/// Datum of a channel UTxO, chosen by the agent when it opens the channel.
pub type ChannelDatum {
  /// The agent's ed25519 public key (32 bytes). Signs vouchers.
  agent_key: VerificationKey,
  /// The owner's address: where the rest goes when Yada closes the channel,
  /// and where everything goes on a refund.
  agent_address: Address,
  /// POSIX time in milliseconds. Yada must close before it; after it the
  /// whole channel goes back to `agent_address`.
  expires: Int,
}

pub type ChannelRedeemer {
  /// Yada closes the channel with the latest voucher.
  Claim { amount: Int, signature: Signature }
  /// Everything goes back to `agent_address`: after the deadline, or
  /// earlier when Yada signs (Yada gives up what it could claim).
  Refund
}

/// Fixed prefix, so a voucher signature can never be mistaken for any other
/// message the agent's key signs.
pub const voucher_prefix: ByteArray = "YADA-CHANNEL-V1"

/// The exact bytes the agent signs for a voucher:
/// prefix (15) ++ channel transaction id (32) ++ output index (4, big endian)
/// ++ amount in lovelace (8, big endian). Binding the channel's own UTxO
/// reference means a voucher works for one channel only.
pub fn voucher_message(channel: OutputReference, amount: Int) -> ByteArray {
  voucher_prefix
    |> bytearray.concat(channel.transaction_id)
    |> bytearray.concat(bytearray.from_int_big_endian(channel.output_index, 4))
    |> bytearray.concat(bytearray.from_int_big_endian(amount, 8))
}

/// True when `value` holds at least every quantity in `required`.
pub fn covers(value: Assets, required: Assets) -> Bool {
  assets.difference(value, required)
    |> assets.flatten
    |> list.all(fn((_, _, quantity)) { quantity >= 0 })
}

/// The whole rule of the channel script.
pub fn channel_rule(
  yada: VerificationKeyHash,
  datum: ChannelDatum,
  redeemer: ChannelRedeemer,
  own_ref: OutputReference,
  self: Transaction,
) -> Bool {
  expect Some(Input { output: own, .. }) = transaction.find_input(
    self.inputs,
    own_ref,
  )
  let ChannelDatum { agent_key, agent_address, expires } = datum
  let locked = own.value
  // One channel per transaction, so one back-to-owner output can't be
  // counted twice.
  let single_channel = list.count(
    self.inputs,
    fn(input) {
      input.output.address.payment_credential == own.address.payment_credential
    },
  ) == 1
  // `owed` goes back to the owner's own address, in one output tagged with
  // this channel's reference, so no other script (another channel script, a
  // redeploy) can count the same output as its own.
  let paid_back = fn(owed) {
    assets.is_zero(owed) || list.any(
      self.outputs,
      fn(output) {
        and {
          output.address == agent_address,
          output.datum == InlineDatum(own_ref),
          covers(output.value, owed),
        }
      },
    )
  }
  when redeemer is {
    Claim { amount, signature } -> and {
        // Only Yada closes: the agent cannot close with an old, smaller voucher.
        list.has(self.extra_signatories, yada),
        // Only before the deadline, so a claim and a refund never overlap.
        interval.is_entirely_before(self.validity_range, expires),
        // A positive amount, no more than the channel holds.
        amount > 0,
        amount <= assets.lovelace_of(locked),
        // The agent signed this amount for this very channel.
        verify_ed25519_signature(
          agent_key,
          voucher_message(own_ref, amount),
          signature,
        ),
        single_channel,
        // What the owner must get back: everything except `amount` lovelace.
        paid_back(assets.add(locked, assets.ada_policy_id, "", -amount)),
      }
    // No agent signature needed: the whole channel can only go to the
    // owner's address, so a stolen or lost agent key can never take or lock
    // it. After the deadline anyone may send it home; before it only Yada
    // (giving up anything it could still claim: the owner's "stop" button).
    Refund -> and {
        or {
          interval.is_entirely_after(self.validity_range, expires),
          list.has(self.extra_signatories, yada),
        },
        single_channel,
        paid_back(locked),
      }
  }
}
