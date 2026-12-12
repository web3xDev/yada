import { afterEach, describe, expect, it, vi } from "vitest";

import { stakeStatus } from "../src/data";

const STAKE = "stake_test1uqfu74w3wh4gfzu8m6e7j987h4lq9r3t7ef5gaw497uu85qsqfy27";

function stubFetch() {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify([{ status: "registered", delegated_pool: null, rewards_available: "0" }])));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const headersOf = (fetchMock: ReturnType<typeof stubFetch>) =>
  (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>;

describe("Koios API key", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.KOIOS_API_KEY;
  });

  it("uses the public tier when KOIOS_API_KEY is blank", async () => {
    const fetchMock = stubFetch();
    await stakeStatus("preprod", STAKE);
    expect(headersOf(fetchMock).authorization).toBeUndefined();
  });

  it("sends KOIOS_API_KEY as a Bearer token", async () => {
    process.env.KOIOS_API_KEY = " my-token ";
    const fetchMock = stubFetch();
    await stakeStatus("preprod", STAKE);
    expect(headersOf(fetchMock)).toMatchObject({ authorization: "Bearer my-token", "content-type": "application/json" });
  });
});
