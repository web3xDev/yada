//// Yada guard: a delegated spender (withdraw-0) script for the
//// contracts-library smart wallet. Registered in a wallet's `spenders` map,
//// it runs on every spend by the wallet's members (Yada's agent key) and
//// enforces `yada/guard.guard_rule`. Stateless: its wallet-datum entry is the
//// canonical `0`.

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use yada/guard.{GuardConfig, config_valid, guard_rule}

validator yada_guard(
  wallet: Credential,
  wallet_token_name: AssetName,
  config: GuardConfig,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) { config_valid(config) && withdrawal.stateless_data_valid(d) },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    withdrawal.reference_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      withdrawal.Spender,
      fn(t) { guard_rule(t, wallet, wallet_token_name, config) },
    )
  }

  else(_) {
    fail
  }
}
