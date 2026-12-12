#!/usr/bin/env node
// yada: buy Yada's data and answers from the terminal, paid with x402 on Cardano.
import { existsSync } from "node:fs";


import { config } from "dotenv";

import { type Paid, Yada, YadaError } from "./index.js";
import { isMain } from "./main.js";

const HELP = `yada: buy Yada's data with x402 on Cardano preprod

Usage:
  yada routes                 What Yada sells and the price (free)
  yada staking [count]        Best staking pools by recent return (1..10, default 5)
  yada quote [ada] [token]    Live Minswap quote, ADA to tUSDM or MIN (default 10 ADA, tUSDM)
  yada ask "<question>"       Ask Yada's AI a Cardano question
  yada call <path> [k=v ...]  Any paid route, e.g. yada call /api/agent/staking count=3
  yada credits                Prepaid credits left (free)
  yada credits buy            Buy a pack of prepaid credits now (10 ADA)

Options:
  --url <url>      Yada's address (default: YADA_URL or http://localhost:5173)
  --max-ada <n>    Never pay more than this per request (default: YADA_MAX_ADA or 10)
  --json           Print only the JSON answer
  --no-credits     Pay this request on its own (1 ADA, 3 for ask) instead of using prepaid credits

Prepaid credits: the first paid call buys a pack (10 ADA for 100 credits) and later
calls spend from it: 1 credit (about 0.1 ADA) for staking or a quote, 30 for ask. The token is kept in
~/.yada/credits.json (YADA_CREDITS_FILE); YADA_CREDITS=off turns credits off.

Wallet: AGENT_MNEMONIC (or MNEMONIC), account AGENT_ACCOUNT (default 0). Read from the
environment or a .env file in the current folder.`;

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
  const noCredits = args.includes("--no-credits");
  if (noCredits) args.splice(args.indexOf("--no-credits"), 1);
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
    credits: noCredits ? false : undefined,
  });
  let result: unknown;
  switch (cmd) {
    case "routes":
      out(JSON.stringify(await yada.routes(), null, 2));
      return 0;
    case "credits": {
      if (rest[0] === "buy") {
        const pack = await yada.buyCredits();
        if (!pack) throw new YadaError("This Yada does not sell prepaid credits.");
        if (json) out(JSON.stringify({ credits: pack.credits, payment: pack.payment }, null, 2));
        else out(`Bought ${pack.credits} prepaid credits${pack.payment ? `: ${pack.payment.explorer ?? pack.payment.transaction}` : ""}`);
        return 0;
      }
      const left = await yada.creditsLeft();
      out(json ? JSON.stringify({ credits: left }) : `${left} prepaid credits left`);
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

  const { data, payment, credits } = result as Paid<unknown>;
  if (json) {
    out(JSON.stringify(result, null, 2));
  } else {
    const d = data as { answer?: unknown };
    out(typeof d?.answer === "string" ? d.answer : JSON.stringify(data, null, 2));
    const link = payment ? payment.explorer ?? payment.transaction : "";
    if (credits?.bought) out(`\nBought ${credits.bought} prepaid credits for 10 ADA: ${link}\n${credits.left} left.`);
    else if (credits) out(`\nPaid with prepaid credits, ${credits.left} left.`);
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
