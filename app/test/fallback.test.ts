import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/chain", () => ({
  balances: vi.fn(async () => ({
    network: "preprod",
    yadaWallet: { address: "addr_test1w…", ada: 44.5, perTxLimitAda: 50 },
    owner: { address: "addr_test1q…", ada: 100, tokens: [{ symbol: "tUSDM", amount: 6.2 }] },
    staking: { delegatedTo: null, rewardsAda: 0 },
  })),
  proposeSwap: vi.fn(async (_c: unknown, ada: number) => ({
    id: "s1", kind: "swap", adaIn: ada, symbol: "tUSDM", quote: ada * 0.62, minimum: ada * 0.61, createdAt: 0,
  })),
  proposeStake: vi.fn(async (_c: unknown, poolId: string, ticker: string | null) => ({
    id: "k1", kind: "stake", poolId, ticker, needsRegistration: false, createdAt: 0,
  })),
}));
vi.mock("../src/data", () => ({
  bestStakingPools: vi.fn(async () => [
    { poolId: "pool1" + "a".repeat(51), ticker: "SKY", margin: 0.01, fixedCostAda: 170, saturationPct: 40, avgRosPct: 3.9, blocks: 100, epochs: 5 },
  ]),
}));

const { simpleChat } = await import("../src/fallback");
const chain = { env: { network: "preprod" }, user: { kind: "demo" } } as never;
const ask = (text: string) => simpleChat(chain, [{ role: "user", content: text }]);

describe("keyless chat", () => {
  beforeEach(() => vi.clearAllMocks());

  it("prepares a swap with the amount asked", async () => {
    const r = await ask("Swap 10 ADA to USDM");
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0]).toMatchObject({ kind: "swap", adaIn: 10 });
    expect(r.reply).toMatch(/Confirm/);
  });

  it("buys MIN when asked, tUSDM otherwise", async () => {
    const { proposeSwap } = await import("../src/chain");
    await ask("Swap 10 ADA to MIN");
    expect(proposeSwap).toHaveBeenLastCalledWith(chain, 10, "MIN");
    await ask("Swap 10 ADA to USDM, at minimum 6");
    expect(proposeSwap).toHaveBeenLastCalledWith(chain, 10, null);
  });

  it("understands decimal amounts", async () => {
    const r = await ask("please swap 2,5 ada");
    expect(r.proposals[0]).toMatchObject({ kind: "swap", adaIn: 2.5 });
  });

  it("ranks pools and prepares staking with the first", async () => {
    const r = await ask("Find me the best place to stake");
    expect(r.reply).toMatch(/SKY: 3.9%/);
    expect(r.proposals[0]).toMatchObject({ kind: "stake", ticker: "SKY" });
  });

  it("stakes to a pool id the person gives", async () => {
    const id = "pool1" + "b".repeat(51);
    const r = await ask(`stake with ${id}`);
    expect(r.proposals[0]).toMatchObject({ kind: "stake", poolId: id });
  });

  it("reads balances without preparing anything", async () => {
    const r = await ask("What's my balance?");
    expect(r.reply).toMatch(/44.5 ADA/);
    expect(r.reply).toMatch(/shared test wallet: 100.00 ADA/);
    expect(r.proposals).toHaveLength(0);
  });

  it("explains what it understands otherwise", async () => {
    const r = await ask("hello");
    expect(r.proposals).toHaveLength(0);
    expect(r.reply).toMatch(/Swap 10 ADA/);
  });
});
