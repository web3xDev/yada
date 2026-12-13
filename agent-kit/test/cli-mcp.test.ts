import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { main } from "../src/cli.js";
import { Yada } from "../src/index.js";
import { createServer } from "../src/mcp.js";
import { type Fake, fakeScheme, startFakeYada, TX } from "./fake-yada.js";

let fake: Fake;
beforeAll(async () => {
  fake = await startFakeYada();
  process.env.YADA_URL = fake.base;
});
afterAll(() => fake.server.close());

describe("CLI", () => {
  const run = async (...argv: string[]) => {
    const lines: string[] = [];
    const code = await main(argv, (l) => lines.push(l));
    return { code, out: lines.join("\n") };
  };

  it("prints help", async () => {
    expect((await run("help")).out).toMatch(/yada staking/);
  });

  it("lists routes for free", async () => {
    expect(JSON.parse((await run("routes")).out).routes).toBeTruthy();
  });

  it("rejects unknown commands", async () => {
    await expect(run("fly")).rejects.toThrow(/Unknown command/);
  });

  it("passes call parameters through", async () => {
    // No wallet: the paid call fails with a clear message, after the free 402.
    const saved = { a: process.env.AGENT_MNEMONIC, m: process.env.MNEMONIC };
    delete process.env.AGENT_MNEMONIC;
    delete process.env.MNEMONIC;
    try {
      await expect(run("call", "/api/agent/staking", "count=2")).rejects.toThrow(/AGENT_MNEMONIC/);
    } finally {
      if (saved.a !== undefined) process.env.AGENT_MNEMONIC = saved.a;
      if (saved.m !== undefined) process.env.MNEMONIC = saved.m;
    }
  });
});

describe("MCP server", () => {
  async function connect() {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(new Yada({ baseUrl: fake.base, scheme: fakeScheme, channel: false })).connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    return client;
  }

  it("exposes Yada's tools", async () => {
    const { tools } = await (await connect()).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["yada_ask", "yada_routes", "yada_staking_pools", "yada_swap_quote"]);
  });

  it("pays and returns data with the transaction", async () => {
    const client = await connect();
    const r = (await client.callTool({ name: "yada_swap_quote", arguments: { ada: 5 } })) as {
      content: { text: string }[];
    };
    const body = JSON.parse(r.content[0].text);
    expect(body.data.adaIn).toBe(5);
    expect(body.payment.transaction).toBe(TX);
  });

  it("passes the token to the quote", async () => {
    const client = await connect();
    const r = (await client.callTool({ name: "yada_swap_quote", arguments: { ada: 5, token: "MIN" } })) as {
      content: { text: string }[];
    };
    expect(JSON.parse(r.content[0].text).data.symbol).toBe("MIN");
  });

  it("returns errors as tool errors", async () => {
    const client = await connect();
    const r = await client.callTool({ name: "yada_ask", arguments: { question: "" } });
    expect(r.isError).toBe(true);
  });
});
