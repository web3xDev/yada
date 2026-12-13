#!/usr/bin/env node
// yada-mcp: Yada as MCP tools, so an AI agent (Claude Desktop, Claude Code, ...)
// can buy Yada's data and answers itself. Paid tools pay through a Yada channel:
// the first one locks a 10 ADA deposit on Cardano preprod from the configured
// wallet and returns that transaction id; later ones sign a voucher ($0.016,
// $0.80 for yada_ask, in ADA at Yada's live rate) with no transaction of
// their own. With an agent token from the Yada site (YADA_AGENT_TOKEN) there is no wallet: vouchers come out of
// the budget the owner set there.
import { existsSync } from "node:fs";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import { config } from "dotenv";
import { z } from "zod";

import { type Paid, Yada } from "./index.js";
import { isMain } from "./main.js";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const text = (value: unknown): ToolResult => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/**
 * Runs a tool. A paid call waits for its payment to land in a block (about
 * 20-60 s), so while it runs we send a progress note every 5 s: clients that
 * reset their timeout on progress then don't give up early.
 */
async function guarded(run: () => Promise<unknown>, extra?: Extra): Promise<ToolResult> {
  const token = extra?._meta?.progressToken;
  let ticks = 0;
  const timer =
    token === undefined
      ? undefined
      : setInterval(() => {
          ticks += 1;
          extra!
            .sendNotification({
              method: "notifications/progress",
              params: { progressToken: token, progress: ticks, message: "Paying Yada on Cardano, waiting for the block…" },
            })
            .catch(() => {});
        }, 5_000);
  try {
    return text(await run());
  } catch (e) {
    return { ...text(e instanceof Error ? e.message : String(e)), isError: true };
  } finally {
    if (timer) clearInterval(timer);
  }
}

const ada = (lovelace: string) => Number(lovelace) / 1e6;
const withReceipt = (p: Paid<unknown>) => ({
  ...p,
  note: p.channel
    ? (p.payment ? "Opened a payment channel with Yada on Cardano preprod (see payment.explorer). " : "") +
      `Paid through the channel: ${ada(p.channel.paid)} ADA in total so far, ${ada(p.channel.left)} ADA left.`
    : p.payment
      ? "Paid on Cardano preprod, see payment.explorer."
      : undefined,
});

export function createServer(yada = new Yada()): McpServer {
  const server = new McpServer({ name: "yada", version: "0.1.1" });
  const paidNote = (price: string) =>
    yada.token
      ? ` Costs ${price} per call in test ADA at Yada's live rate, paid from the budget the owner gave this agent on the Yada site.`
      : ` Costs ${price} per call in test ADA at Yada's live rate, paid through a Yada payment channel: the first paid call locks a 10 test ADA` +
        " deposit on Cardano preprod from the configured wallet; the unspent rest comes back to it.";

  server.registerTool(
    "yada_routes",
    {
      title: "What Yada sells",
      description: "Free. Lists Yada's paid endpoints and prices.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    () => guarded(() => yada.routes()),
  );

  server.registerTool(
    "yada_staking_pools",
    {
      title: "Best staking pools",
      description: "Cardano staking pools ranked by recent return on stake (Koios data)." + paidNote("$0.016"),
      inputSchema: { count: z.number().int().min(1).max(10).default(5).describe("How many pools, 1-10") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ count }, extra) => guarded(async () => withReceipt(await yada.staking(count)), extra),
  );

  server.registerTool(
    "yada_swap_quote",
    {
      title: "Swap quote ADA to tUSDM or MIN",
      description: "Live Minswap V2 quote for swapping ADA to tUSDM or MIN: expected output and minimum at 1% slippage." + paidNote("$0.016"),
      inputSchema: {
        ada: z.number().positive().max(1_000_000).default(10).describe("ADA to swap"),
        token: z.enum(["tUSDM", "MIN"]).default("tUSDM").describe("Token to get for the ADA"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ ada, token }, extra) => guarded(async () => withReceipt(await yada.quote(ada, token)), extra),
  );

  server.registerTool(
    "yada_ask",
    {
      title: "Ask Yada's AI",
      description:
        "Ask Yada's AI a Cardano question (staking, swaps). It looks up live data and answers in plain words. Read-only." +
        paidNote("$0.80"),
      inputSchema: { question: z.string().min(1).max(1000).describe("Your question") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ question }, extra) => guarded(async () => withReceipt(await yada.ask(question)), extra),
  );

  return server;
}

if (isMain(import.meta.url)) {
  for (const p of [".env", ".env.local"]) if (existsSync(p)) config({ path: p, override: false });
  await createServer().connect(new StdioServerTransport());
}
