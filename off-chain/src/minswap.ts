import { type Data, mConStr0, mConStr1 } from "@meshsdk/core";

// Minswap V2 data shapes and the constant-product quote, mirrored from the
// on-chain `yada/minswap` module so that what the agent builds is exactly what
// the guard accepts. No Minswap code is used: these are the datum layouts
// observed on preprod.

/** Minswap V2 fees are expressed over this denominator (basis points). */
export const FEE_DENOMINATOR = 10_000n;

/** Asset name of the pool authentication NFT ("MSP"), in hex. */
export const POOL_NFT_NAME = "4d5350";

/** The Minswap V2 deployment a wallet talks to. */
export type MinswapDeployment = {
  /** Bech32 address orders are sent to (script credential + any stake part). */
  orderAddress: string;
  /** Script hash of the order validator. */
  orderScript: string;
  /** Script hash of the pool validator. */
  poolScript: string;
  /** Policy of the pool NFT and the LP tokens. */
  poolPolicy: string;
  /** Batcher fee every order pays, in lovelace. */
  batcherFee: bigint;
  /** Deposit every order carries and the owner gets back, in lovelace. */
  orderDeposit: bigint;
};

/** Minswap V2 on preprod, as used by the feasibility spike (see docs/deployment.md). */
export const MINSWAP_PREPROD: MinswapDeployment = {
  orderAddress:
    "addr_test1wrdf2f2x8pq3wwk3yv936ksmt59rz94mm66yzge8zj9pk7s0kjph3",
  orderScript: "da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a",
  poolScript: "d6ba9b7509eac866288ff5072d2a18205ac56f744bc82dcd808cb8fe",
  poolPolicy: "d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b",
  batcherFee: 2_000_000n,
  orderDeposit: 2_000_000n,
};

/** tUSDM on preprod. */
export const TUSDM_PREPROD = {
  policy: "11c93226aabf1e9157620857d9ac013ba111680bd837f62a7ca90214",
  name: "0014df10745553444d",
};

/** A Minswap V2 pool Yada can trade on. */
export type PoolRef = {
  /** Full bech32 address of the pool (script credential + stake part). */
  address: string;
  /** LP token name: identifies the pool among those at the address. */
  lpName: string;
  /** The token traded against ADA. */
  token: MinswapAsset;
  /** Display name, e.g. "tUSDM". */
  symbol: string;
};

/** The ADA/tUSDM pool on preprod. */
export const ADA_TUSDM_PREPROD: PoolRef = {
  address:
    "addr_test1zrtt4xm4p84vse3g3l6swtf2rqs943t0w39ustwdszxt3l5rajt8r8wqtygrfduwgukk73m5gcnplmztc5tl5ngy0upqhns793",
  lpName: "9e31ea789e7067d3ea0b557c6b088a896d21e4d88054d7c191d8cd06a8ea8398",
  token: TUSDM_PREPROD,
  symbol: "tUSDM",
};

/** MIN on preprod (Minswap's test MIN). */
export const MIN_PREPROD = {
  policy: "e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72",
  name: "4d494e",
};

/** The ADA/MIN pool on preprod (the deepest MIN pool, ~400k test ADA). */
export const ADA_MIN_PREPROD: PoolRef = {
  address:
    "addr_test1zrtt4xm4p84vse3g3l6swtf2rqs943t0w39ustwdszxt3l5rajt8r8wqtygrfduwgukk73m5gcnplmztc5tl5ngy0upqhns793",
  lpName: "6c3ea488e6ff940bb6fb1b18fd605b5931d9fefde6440117015ba484cf321200",
  token: MIN_PREPROD,
  symbol: "MIN",
};

/** Every pool Yada swaps ADA into on preprod, by token symbol. The first is the default. */
export const SWAP_POOLS_PREPROD: readonly PoolRef[] = [ADA_TUSDM_PREPROD, ADA_MIN_PREPROD];

/** The symbols Yada swaps ADA into, e.g. ["tUSDM", "MIN"]. */
export const SWAP_SYMBOLS: readonly string[] = SWAP_POOLS_PREPROD.map((p) => p.symbol);

/**
 * The pool for a token symbol, case-insensitive; "USDM" also finds tUSDM.
 * No symbol gives the default (tUSDM). Unknown symbols give `undefined`.
 */
export function swapPool(symbol?: string | null): PoolRef | undefined {
  if (!symbol) return SWAP_POOLS_PREPROD[0];
  const want = symbol.trim().toLowerCase();
  return SWAP_POOLS_PREPROD.find((p) => {
    const s = p.symbol.toLowerCase();
    return s === want || s === "t" + want;
  });
}

/** An asset as Minswap writes it; ADA is `{ policy: "", name: "" }`. */
export type MinswapAsset = { policy: string; name: string };

export const ADA: MinswapAsset = { policy: "", name: "" };

export type Direction = "AToB" | "BToA";

/** The pool fields a quote needs. */
export type Pool = {
  assetA: MinswapAsset;
  assetB: MinswapAsset;
  reserveA: bigint;
  reserveB: bigint;
  feeA: bigint;
  feeB: bigint;
};

/** Output a constant-product pool pays for `amountIn` after its fee. */
export function amountOut(
  reserveIn: bigint,
  reserveOut: bigint,
  amountIn: bigint,
  feeBps: bigint,
): bigint {
  const inWithFee = amountIn * (FEE_DENOMINATOR - feeBps);
  return (inWithFee * reserveOut) / (reserveIn * FEE_DENOMINATOR + inWithFee);
}

/** What the pool would pay now for `amountIn` in `direction`. */
export function quote(pool: Pool, direction: Direction, amountIn: bigint): bigint {
  return direction === "AToB"
    ? amountOut(pool.reserveA, pool.reserveB, amountIn, pool.feeA)
    : amountOut(pool.reserveB, pool.reserveA, amountIn, pool.feeB);
}

/**
 * The smallest minimum the guard accepts for a slippage of `slippageBps`
 * below the quote. Rounded up, because the guard checks
 * `minimum * 10000 >= quote * (10000 - slippage)`.
 */
export function minimumReceive(quoted: bigint, slippageBps: bigint): bigint {
  const scaled = quoted * (FEE_DENOMINATOR - slippageBps);
  return (scaled + FEE_DENOMINATOR - 1n) / FEE_DENOMINATOR;
}

/** Yada's fee for a swap of `adaValue` lovelace at `feeBps`, rounded down. */
export function yadaFee(adaValue: bigint, feeBps: bigint): bigint {
  return (adaValue * feeBps) / FEE_DENOMINATOR;
}

/** Which way to swap to sell `sell` in `pool`. */
export function directionFor(pool: Pool, sell: MinswapAsset): Direction {
  if (sameAsset(pool.assetA, sell)) return "AToB";
  if (sameAsset(pool.assetB, sell)) return "BToA";
  throw new Error("This pool does not trade the asset being sold");
}

export function sameAsset(a: MinswapAsset, b: MinswapAsset): boolean {
  return a.policy === b.policy && a.name === b.name;
}

/** A Plutus address as data: `Constr0[Constr0[pkh], Some(Inline(Constr0[skh]))]`. */
export function keyAddressData(paymentKeyHash: string, stakeKeyHash?: string): Data {
  return mConStr0([
    mConStr0([paymentKeyHash]),
    stakeKeyHash
      ? mConStr0([mConStr0([mConStr0([stakeKeyHash])])])
      : mConStr1([]),
  ]);
}

export type OrderParams = {
  /** The owner's payment key hash: the only one who may cancel. */
  ownerKeyHash: string;
  /** The owner's stake key hash, if their address has one. */
  ownerStakeKeyHash?: string;
  /** LP token name of the pool (its policy is the deployment's poolPolicy). */
  lpName: string;
  poolPolicy: string;
  direction: Direction;
  amountIn: bigint;
  minimumReceive: bigint;
  batcherFee: bigint;
};

/**
 * A Minswap V2 SwapExactIn order datum that pays the owner and that only the
 * owner can cancel: the shape the guard requires.
 */
export function orderDatum(p: OrderParams): Data {
  const owner = keyAddressData(p.ownerKeyHash, p.ownerStakeKeyHash);
  const noDatum = mConStr0([]);
  return mConStr0([
    mConStr0([p.ownerKeyHash]), // canceller: the owner's key
    owner, // refund receiver
    noDatum,
    owner, // success receiver
    noDatum,
    mConStr0([p.poolPolicy, p.lpName]),
    mConStr0([
      p.direction === "AToB" ? mConStr1([]) : mConStr0([]),
      mConStr0([p.amountIn]), // SpecificAmount
      p.minimumReceive,
      mConStr0([]), // not killable
    ]),
    p.batcherFee,
    mConStr1([]), // no expiry
  ]);
}

/** JSON Plutus data, as indexers (Blockfrost, Koios) return inline datums. */
export type JsonData =
  | { constructor: number; fields: JsonData[] }
  | { int: number | string }
  | { bytes: string }
  | { list: JsonData[] }
  | { map: { k: JsonData; v: JsonData }[] };

function field(d: JsonData, i: number): JsonData {
  if (!("fields" in d)) throw new Error("Expected a constructor in the pool datum");
  const f = d.fields[i];
  if (f === undefined) throw new Error(`Pool datum has no field ${i}`);
  return f;
}

function int(d: JsonData): bigint {
  if (!("int" in d)) throw new Error("Expected an integer in the pool datum");
  return BigInt(d.int);
}

function bytes(d: JsonData): string {
  if (!("bytes" in d)) throw new Error("Expected bytes in the pool datum");
  return d.bytes;
}

function asset(d: JsonData): MinswapAsset {
  return { policy: bytes(field(d, 0)), name: bytes(field(d, 1)) };
}

/** Read a Minswap V2 pool datum (JSON form) into the fields a quote needs. */
export function parsePoolDatum(d: JsonData): Pool {
  return {
    assetA: asset(field(d, 1)),
    assetB: asset(field(d, 2)),
    reserveA: int(field(d, 4)),
    reserveB: int(field(d, 5)),
    feeA: int(field(d, 6)),
    feeB: int(field(d, 7)),
  };
}

/** A pool datum (for tests and devnet mock pools), in Mesh data form. */
export function poolDatum(pool: Pool): Data {
  const a = (x: MinswapAsset) => mConStr0([x.policy, x.name]);
  return mConStr0([
    mConStr0([]),
    a(pool.assetA),
    a(pool.assetB),
    1_000_000n,
    pool.reserveA,
    pool.reserveB,
    pool.feeA,
    pool.feeB,
    mConStr1([]),
    mConStr1([]),
  ]);
}
