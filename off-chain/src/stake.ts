import { certificate, type PartEntry } from "@meshsdk/core";

// Staking is done from the owner's normal wallet, not the smart wallet: the
// owner keeps full control of the stake and the rewards, and delegation never
// moves funds. Yada only prepares the certificate(s) for the owner to sign
// (with both the payment and the stake key).

/**
 * Delegate `rewardAddress` to `poolId` (bech32). Registers the stake key in
 * the same transaction when it is not registered yet (2 ADA deposit).
 */
export function delegateParts(
  rewardAddress: string,
  poolId: string,
  registered: boolean,
): PartEntry[] {
  return [
    !registered && certificate.stakeRegistration({ stake: rewardAddress }),
    certificate.stakeDelegation({ stake: rewardAddress, pool: poolId }),
  ];
}
