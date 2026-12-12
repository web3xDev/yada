//// Yada channel: a one-way payment channel from an agent to Yada. One UTxO
//// per channel; the rule lives in `yada/channel.channel_rule`.
//// Spec: spec/yada-channel.md.

use aiken/crypto.{VerificationKeyHash}
use cardano/transaction.{OutputReference, Transaction}
use yada/channel.{ChannelDatum, ChannelRedeemer, channel_rule}

validator yada_channel(yada: VerificationKeyHash) {
  spend(
    datum: Option<ChannelDatum>,
    redeemer: ChannelRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(d) = datum
    channel_rule(yada, d, redeemer, own_ref, self)
  }

  else(_) {
    fail
  }
}
