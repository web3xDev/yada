import { beforeEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    beta = { messages: { create } };
  },
}));
vi.mock("../src/chain", () => ({
  getChain: () => Promise.resolve({ env: { network: "preprod" }, demo: { user: { kind: "demo" } } }),
  balances: vi.fn(),
  proposeSwap: vi.fn(async (_c: unknown, ada: number) => ({ id: "s1", kind: "swap", adaIn: ada })),
  proposeStake: vi.fn(),
}));
vi.mock("../src/data", () => ({ bestStakingPools: vi.fn(async () => []) }));
vi.mock("../src/quote", () => ({ swapQuote: vi.fn(async (ada: number) => ({ adaIn: ada, expectedOut: 4.2 })) }));

process.env.ANTHROPIC_API_KEY = "test";
const { ask, chat } = await import("../src/agent");

describe("Claude tool loop", () => {
  beforeEach(() => create.mockReset());

  it("runs a prepare tool and returns the proposal with the reply", async () => {
    create
      .mockResolvedValueOnce({
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "t1", name: "prepare_swap", input: { ada_amount: 10 } }],
      })
      .mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: "Here's the offer." }] });
    const r = await chat([{ role: "user", content: "swap 10 ada" }]);
    expect(r.reply).toBe("Here's the offer.");
    expect(r.proposals).toEqual([{ id: "s1", kind: "swap", adaIn: 10 }]);
    // The tool result goes back to Claude (the array is shared, so the final reply follows it).
    const second = create.mock.calls[1][0];
    expect(second.messages.at(-2).content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1" });
    expect(second.model).toBe("claude-opus-5-5");
  });

  it("passes the token Claude picked to the swap", async () => {
    const { proposeSwap } = await import("../src/chain");
    create
      .mockResolvedValueOnce({
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "t1", name: "prepare_swap", input: { ada_amount: 5, token: "MIN" } }],
      })
      .mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: "Here's the offer." }] });
    await chat([{ role: "user", content: "swap 5 ada to min" }]);
    expect(proposeSwap).toHaveBeenLastCalledWith(expect.anything(), 5, "MIN");
    // Claude may only pick a token Yada swaps to.
    const tool = create.mock.calls[0][0].tools.find((t: { name: string }) => t.name === "prepare_swap");
    expect(tool.input_schema.properties.token.enum).toEqual(["tUSDM", "MIN"]);
  });

  it("tells Yada the shared test wallet is not the person's own, only without a wallet", async () => {
    create.mockResolvedValue({ stop_reason: "end_turn", content: [{ type: "text", text: "Hi" }] });
    await chat([{ role: "user", content: "what's my balance?" }]);
    expect(create.mock.calls[0][0].system).toMatch(/shared test wallet/);
    await chat([{ role: "user", content: "what's my balance?" }], { kind: "wallet" } as never);
    expect(create.mock.calls[1][0].system).not.toMatch(/shared test wallet/);
  });

  it("returns the pools it listed so the app can show them as buttons", async () => {
    const { bestStakingPools } = await import("../src/data");
    vi.mocked(bestStakingPools).mockResolvedValueOnce([{ poolId: "pool1x", ticker: "SKY" } as never]);
    create
      .mockResolvedValueOnce({
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "t1", name: "find_staking_pools", input: { count: 1 } }],
      })
      .mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: "Pick one." }] });
    const r = await chat([{ role: "user", content: "best place to stake" }]);
    expect(r.pools).toEqual([{ poolId: "pool1x", ticker: "SKY" }]);
  });

  it("turns a refusal into a polite answer", async () => {
    create.mockResolvedValueOnce({ stop_reason: "refusal", content: [] });
    const r = await chat([{ role: "user", content: "…" }]);
    expect(r.reply).toMatch(/can't help/);
    expect(r.proposals).toEqual([]);
  });

  it("reports tool errors to Claude instead of crashing", async () => {
    create
      .mockResolvedValueOnce({
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "t2", name: "prepare_stake", input: { pool_id: "nope" } }],
      })
      .mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: "That pool id looks wrong." }] });
    const { proposeStake } = await import("../src/chain");
    vi.mocked(proposeStake).mockRejectedValueOnce(new Error("Not a pool id."));
    const r = await chat([{ role: "user", content: "stake to nope" }]);
    expect(r.reply).toMatch(/wrong/);
    const result = create.mock.calls[1][0].messages.at(-2).content[0];
    expect(result).toMatchObject({ is_error: true, content: "Error: Not a pool id." });
  });
});

describe("paid inference (ask)", () => {
  beforeEach(() => create.mockReset());

  it("answers with live data and offers only read-only tools", async () => {
    create
      .mockResolvedValueOnce({
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "q1", name: "get_swap_quote", input: { ada_amount: 10 } }],
      })
      .mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: "About 4.2 tUSDM." }] });
    const r = await ask("How much tUSDM for 10 ADA?");
    expect(r.answer).toBe("About 4.2 tUSDM.");
    const tools = create.mock.calls[0][0].tools.map((t: { name: string }) => t.name);
    expect(tools.sort()).toEqual(["find_staking_pools", "get_swap_quote"]);
    const result = create.mock.calls[1][0].messages.at(-2).content[0];
    expect(JSON.parse(result.content)).toMatchObject({ adaIn: 10, expectedOut: 4.2 });
  });

  it("refuses to call a wallet tool even if asked to", async () => {
    create
      .mockResolvedValueOnce({
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id: "q2", name: "prepare_swap", input: { ada_amount: 10 } }],
      })
      .mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: "I can't do that." }] });
    const { proposeSwap } = await import("../src/chain");
    vi.mocked(proposeSwap).mockClear();
    await ask("swap 10 ada for me");
    expect(proposeSwap).not.toHaveBeenCalled();
  });
});
