//// Yada channel: a one-way payment channel for agents that pay Yada's API.
////
//// The agent locks ADA at the channel script. For every request it signs an
//// off-chain voucher "Yada may take X lovelace from channel C", where X only
//// ever grows. Yada keeps the latest voucher and closes the channel with it
//// before the deadline: X goes to Yada, the rest back to the agent. If Yada
//// never closes it, the agent takes everything back after the deadline.
////
//// See spec/yada-channel.md.

use aiken/collection/list
use aiken/crypto.{
  Signature, VerificationKey, VerificationKeyHash, blake2b_224,
  verify_ed25519_signature,
}
use aiken/interval
use aiken/primitive/bytearray
use cardano/address.{Address}
use cardano/assets.{Assets}
use cardano/transaction.{InlineDatum, Input, OutputReference, Transaction}

/// Datum of a channel UTxO, chosen by the agent when it opens the channel.
pub type ChannelDatum {
  /// The agent's ed25519 public key (32 bytes). Signs vouchers and refunds.
  agent_key: VerificationKey,
  /// Where the unspent rest goes when Yada closes the channel.
  agent_address: Address,
  /// POSIX time in milliseconds. Yada must close before it; the agent may
  /// take everything back after it.
  expires: Int,
}

pub type ChannelRedeemer {
  /// Yada closes the channel with the latest voucher.
  Claim { amount: Int, signature: Signature }
  /// The agent takes everything back after the deadline.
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
  when redeemer is {
    Claim { amount, signature } -> {
      let locked = own.value
      // What the agent must get back: everything except `amount` lovelace.
      let rest = assets.add(locked, assets.ada_policy_id, "", -amount)
      and {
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
        // One channel per claim, so one refund output can't be counted twice.
        list.count(
          self.inputs,
          fn(input) {
            input.output.address.payment_credential == own.address.payment_credential
          },
        ) == 1,
        // The rest goes back to the agent's own address, in one output tagged
        // with this channel's reference, so no other script (another channel
        // script, a redeploy) can count the same output as its own rest.
        assets.is_zero(rest) || list.any(
          self.outputs,
          fn(output) {
            and {
              output.address == agent_address,
              output.datum == InlineDatum(own_ref),
              covers(output.value, rest),
            }
          },
        ),
      }
    }
    Refund -> and {
        list.has(self.extra_signatories, blake2b_224(agent_key)),
        interval.is_entirely_after(self.validity_range, expires),
      }
  }
}
