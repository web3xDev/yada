import { serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { ADA, ADA_MIN_PREPROD, MINSWAP_PREPROD, POOL_NFT_NAME, type Pool, poolDatum } from "./minswap.js";
import { type ChainProvider, fetchPool } from "./node.js";

// fetchPool must pick the pool that trades ADA against the token, even when
// another pool at the same address holds the same LP token as its reserve
// (on preprod someone made a pool that trades the ADA/MIN LP token).

const lpUnit = MINSWAP_PREPROD.poolPolicy + ADA_MIN_PREPROD.lpName;
const nftUnit = MINSWAP_PREPROD.poolPolicy + POOL_NFT_NAME;

function poolUtxo(hash: string, pool: Pool): UTxO {
  return {
    input: { txHash: hash, outputIndex: 0 },
    output: {
      address: ADA_MIN_PREPROD.address,
      amount: [
        { unit: "lovelace", quantity: "5000000" },
        { unit: nftUnit, quantity: "1" },
        { unit: lpUnit, quantity: "1000" },
      ],
      plutusData: serializeData(poolDatum(pool)),
    },
  };
}

const lpTokenPool: Pool = {
  assetA: ADA,
  assetB: { policy: MINSWAP_PREPROD.poolPolicy, name: ADA_MIN_PREPROD.lpName },
  reserveA: 4_927_041n,
  reserveB: 15_424_952_249n,
  feeA: 5n,
  feeB: 5n,
};
const minPool: Pool = {
  assetA: ADA,
  assetB: ADA_MIN_PREPROD.token,
  reserveA: 403_864_403_141n,
  reserveB: 34_301_730_511_976n,
  feeA: 100n,
  feeB: 30n,
};

const provider = (utxos: UTxO[]) => ({ fetchAddressUTxOs: async () => utxos }) as unknown as ChainProvider;

describe("fetchPool", () => {
  it("skips a pool that trades the LP token and finds ADA/MIN", async () => {
    const r = await fetchPool(provider([poolUtxo("aa", lpTokenPool), poolUtxo("bb", minPool)]), ADA_MIN_PREPROD, MINSWAP_PREPROD.poolPolicy);
    expect(r.utxo.input.txHash).toBe("bb");
    expect(r.pool.reserveB).toBe(minPool.reserveB);
  });

  it("fails when no pool trades ADA against the token", async () => {
    await expect(fetchPool(provider([poolUtxo("aa", lpTokenPool)]), ADA_MIN_PREPROD, MINSWAP_PREPROD.poolPolicy)).rejects.toThrow(/Pool not found/);
  });
});
