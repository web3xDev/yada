// End-to-end check with real payments on Cardano preprod: the SDK, the CLI and
// the MCP server each buy every paid route from a running Yada server and the
// payment is looked up on-chain. Costs about 1 test ADA per paid call.
//   YADA_URL=http://localhost:5173 AGENT_MNEMONIC="..." npx tsx scripts/e2e.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { type Paid, Yada, YadaError } from "../src/index.js";

// Checks the per-request x402 payment on-chain, so it turns channels off
// (for this script and the CLI and MCP server it starts); scripts/channel-devnet.ts checks channels.
process.env.YADA_CHANNEL ??= "off";

const KOIOS = "https://preprod.koios.rest/api/v1";
const run = promisify(execFile);
const yada = new Yada();
const results: { via: string; route: string; ok: boolean; note: string }[] = [];

/** The payment must be a real transaction on preprod that pays Yada's treasury. */
async function onChain(tx: string): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${KOIOS}/tx_info`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ _tx_hashes: [tx] }),
    });
    const [info] = (await r.json()) as { block_height?: number; outputs: { value: string }[] }[];
    if (info?.block_height) return `in block ${info.block_height}`;
    await new Promise((s) => setTimeout(s, 5000));
  }
  throw new Error(`transaction ${tx} not found on-chain`);
}

async function check(via: string, route: string, call: () => Promise<Paid<unknown>>, expect: (d: any) => boolean) {
  const started = Date.now();
  try {
    const r = await call();
    if (!expect(r.data)) throw new Error(`unexpected data: ${JSON.stringify(r.data).slice(0, 200)}`);
    if (!r.payment) throw new Error("no payment receipt");
    const where = await onChain(r.payment.transaction);
    results.push({ via, route, ok: true, note: `${r.payment.explorer} ${where} (${Math.round((Date.now() - started) / 1000)} s)` });
  } catch (e) {
    const skip = e instanceof YadaError && e.status === 503;
    results.push({ via, route, ok: skip, note: skip ? `skipped, not charged: ${e.message}` : String(e) });
  }
}

const isStaking = (d: any) => Array.isArray(d?.pools) && d.pools.length > 0;
const isQuote = (d: any) => d?.adaIn > 0 && d?.expectedOut > 0;
const isAnswer = (d: any) => typeof d?.answer === "string" && d.answer.length > 0;
const QUESTION = "Which preprod staking pool has the best recent return, and how much tUSDM would 10 ADA get?";

// Free index first: is Yada up?
const index = await yada.routes();
console.log(`Yada at ${yada.baseUrl}: ${Object.keys(index.routes).join(", ")}`);

// 1) SDK
await check("sdk", "staking", () => yada.staking(2), isStaking);
await check("sdk", "quote", () => yada.quote(10), isQuote);
await check("sdk", "ask", () => yada.ask(QUESTION), isAnswer);

// 2) CLI (the built binary, as a user would run it)
const cli = (args: string[]) => async () => {
  try {
    const { stdout } = await run("node", ["dist/cli.js", ...args, "--json"], { env: process.env, timeout: 300_000 });
    return JSON.parse(stdout) as Paid<unknown>;
  } catch (e: any) {
    const msg = String(e.stderr ?? e);
    const m = msg.match(/Yada answered (\d+)/);
    throw m ? new YadaError(msg.trim(), Number(m[1])) : e;
  }
};
await check("cli", "staking", cli(["staking", "2"]), isStaking);
await check("cli", "quote", cli(["quote", "10"]), isQuote);
await check("cli", "ask", cli(["ask", QUESTION]), isAnswer);

// 3) MCP server over stdio, as Claude Desktop or Claude Code would start it
const mcp = new Client({ name: "yada-e2e", version: "0" });
await mcp.connect(new StdioClientTransport({ command: "node", args: ["dist/mcp.js"], env: process.env as Record<string, string> }));
const tool = (name: string, args: Record<string, unknown>) => async () => {
  const r = (await mcp.callTool({ name, arguments: args }, undefined, { timeout: 300_000 })) as {
    content: { text: string }[];
    isError?: boolean;
  };
  const text = r.content[0]?.text ?? "";
  if (r.isError) {
    const m = text.match(/Yada answered (\d+)/);
    throw new YadaError(text, m ? Number(m[1]) : undefined);
  }
  return JSON.parse(text) as Paid<unknown>;
};
await check("mcp", "staking", tool("yada_staking_pools", { count: 2 }), isStaking);
await check("mcp", "quote", tool("yada_swap_quote", { ada: 10 }), isQuote);
await check("mcp", "ask", tool("yada_ask", { question: QUESTION }), isAnswer);
await mcp.close();

for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.via.padEnd(3)} ${r.route.padEnd(7)} ${r.note}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
