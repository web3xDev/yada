#!/usr/bin/env node
// yada: buy Yada's data and answers from the terminal, paid on Cardano (a Yada channel, or x402).
import { existsSync } from "node:fs";

import { config } from "dotenv";

import { type Paid, Yada, YadaError } from "./index.js";
import { isMain } from "./main.js";

const HELP = `yada: buy Yada's data on Cardano preprod

Usage:
  yada routes                 What Yada sells and the price (free)
  yada staking [count]        Best staking pools by recent return (1..10, default 5)
  yada quote [ada] [token]    Live Minswap quote, ADA to tUSDM or MIN (default 10 ADA, tUSDM)
  yada ask "<question>"       Ask Yada's AI a Cardano question
  yada call <path> [k=v ...]  Any paid route, e.g. yada call /api/agent/staking count=3
  yada channel                Your payment channel with Yada: deposit, paid, left (free)
  yada refund                 Take back channels whose deadline has passed and Yada did not close

Options:
  --url <url>      Yada's address (default: YADA_URL or the live Yada, https://yada-production-84acdd8a.up.railway.app)
  --max-ada <n>    Never pay more than this for a request paid on its own (default: YADA_MAX_ADA or 5)
  --json           Print only the JSON answer
  --no-channel     Pay this request on its own with x402 (1 ADA, 5 for ask) instead of the channel

Payment channel (like a tab at a café): the first paid call locks a deposit of 10 ADA
(YADA_CHANNEL_ADA) in Yada's channel script on-chain for 72 hours (YADA_CHANNEL_HOURS).
Each request then signs a slip for the new total: $0.016 for staking or a quote, $0.80 for ask,
paid in ADA at Yada's live rate ("yada routes" shows it), with no transaction of its own.
Before the deadline Yada cashes the last slip and the rest of the deposit comes back to your
wallet; if Yada never does, "yada refund" takes it all back after the deadline. Channels are remembered in ~/.yada/channels.json (YADA_CHANNEL_FILE);
YADA_CHANNEL=off turns them off.

Paying with no mnemonic: YADA_AGENT_TOKEN, a token from "Connect an agent" on the Yada
site. Its owner's wallet locked a budget there; this agent can only spend up to it, the rest
always goes back to the owner, and the owner can stop it at any time.

Wallet: YADA_AGENT_TOKEN, else AGENT_MNEMONIC (or MNEMONIC), account AGENT_ACCOUNT (default 0).
Read from the environment or a .env file in the current folder.`;

export async function main(argv: string[], out = console.log): Promise<number> {
  const args = [...argv];
  const flag = (name: string) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const json = args.includes("--json");
  if (json) args.splice(args.indexOf("--json"), 1);
  const noChannel = args.includes("--no-channel");
  if (noChannel) args.splice(args.indexOf("--no-channel"), 1);
  const url = flag("--url");
  const maxAda = flag("--max-ada");
  const [cmd, ...rest] = args;

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    out(HELP);
    return cmd ? 0 : 1;
  }

  const yada = new Yada({
    baseUrl: url,
    maxAdaPerRequest: maxAda ? Number(maxAda) : undefined,
    channel: noChannel ? false : undefined,
  });
  let result: unknown;
  switch (cmd) {
    case "routes":
      out(JSON.stringify(await yada.routes(), null, 2));
      return 0;
    case "channel": {
      const st = await yada.channelStatus();
      if (json) out(JSON.stringify(st, null, 2));
      else if (!st) out("No open channel with this Yada yet; the first paid call opens one.");
      else
        out(
          `Channel ${st.channel}: deposit ${Number(st.locked) / 1e6} ADA, paid ${Number(st.paid) / 1e6} ADA, ` +
            `${Number(st.left) / 1e6} ADA left, deadline ${new Date(st.expires).toISOString()}` +
            (st.closedTx ? `, closed by Yada in ${st.closedTx}` : ""),
        );
      return 0;
    }
    case "refund": {
      const r = await yada.refund();
      if (json) out(JSON.stringify(r, null, 2));
      else {
        for (const x of r.refunded) out(`Refunded ${x.channel}: ${x.transaction}`);
        for (const x of r.skipped) out(`Skipped ${x.channel}: ${x.reason}`);
        if (!r.refunded.length && !r.skipped.length) out("Nothing to refund.");
      }
      return 0;
    }
    case "staking":
      result = await yada.staking(rest[0] ? Number(rest[0]) : undefined);
      break;
    case "quote":
      result = await yada.quote(rest[0] ? Number(rest[0]) : undefined, rest[1]);
      break;
    case "ask":
      if (!rest.length) throw new YadaError('Give a question: yada ask "Which pool should I stake with?"');
      result = await yada.ask(rest.join(" "));
      break;
    case "call": {
      if (!rest[0]) throw new YadaError("Give a path: yada call /api/agent/staking count=3");
      const params = Object.fromEntries(rest.slice(1).map((kv) => kv.split("=", 2) as [string, string]));
      result = await yada.call(rest[0], params);
      break;
    }
    default:
      throw new YadaError(`Unknown command "${cmd}". Run: yada help`);
  }

  const { data, payment, channel } = result as Paid<unknown>;
  if (json) {
    out(JSON.stringify(result, null, 2));
  } else {
    const d = data as { answer?: unknown };
    out(typeof d?.answer === "string" ? d.answer : JSON.stringify(data, null, 2));
    const link = payment ? payment.explorer ?? payment.transaction : "";
    const ada = (l: string) => Number(l) / 1e6;
    if (channel && payment) out(`\nOpened a payment channel with Yada: ${link}`);
    if (channel) out(`\nPaid through your channel: ${ada(channel.paid)} ADA in total so far, ${ada(channel.left)} ADA left.`);
    else if (payment) out(`\nPaid 1 request: ${link}`);
  }
  return 0;
}

// Run when executed directly (not when imported by tests).
if (isMain(import.meta.url)) {
  for (const p of [".env", ".env.local"]) if (existsSync(p)) config({ path: p, override: false });
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof YadaError ? e.message : e);
      process.exit(1);
    },
  );
}
