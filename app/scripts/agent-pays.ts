// A tiny "other AI agent" that buys data from Yada's agent API with x402.
// It pays from MNEMONIC account 3 (any funded preprod wallet works) in ADA.
//   npx tsx scripts/agent-pays.ts [url]
import { existsSync } from "node:fs";

import { toClientCardanoSigner } from "@x402/cardano";
import { ExactCardanoScheme } from "@x402/cardano/exact/client";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { config } from "dotenv";

for (const p of ["../.env", ".env.local", ".env", "../off-chain/.env.local"]) if (existsSync(p)) config({ path: p });

const url = process.argv[2] ?? "http://localhost:5173/api/agent/staking?count=3";
const network = "cardano:preprod";
const mnemonic = process.env.AGENT_MNEMONIC ?? process.env.MNEMONIC;
if (!mnemonic) throw new Error("Set AGENT_MNEMONIC (or MNEMONIC) to a funded preprod wallet.");

const signer = toClientCardanoSigner({
  mnemonic,
  network,
  accountIndex: Number(process.env.AGENT_ACCOUNT ?? 3),
  provider: { koios: { baseUrl: "https://preprod.koios.rest/api/v1" }, requestTimeoutMs: 60_000 },
});
const client = x402Client.fromConfig({
  schemes: [{ network, client: new ExactCardanoScheme(signer) }],
  // Pay in ADA, at most 1 ADA per request.
  spendControls: { allowedAssets: [{ network, asset: "lovelace", maxAmountPerPayment: "1000000" }] },
  paymentRequirementsSelector: (_v, reqs) => reqs.find((r) => r.asset === "lovelace") ?? reqs[0],
});
const http = new x402HTTPClient(client);

const first = await fetch(url);
console.log("1st try:", first.status);
if (first.status !== 402) {
  console.log(await first.text());
  process.exit(0);
}
const required = http.getPaymentRequiredResponse((h) => first.headers.get(h), await first.json());
const payload = await http.createPaymentPayload(required);
console.log("Signed a payment, asking again…");
const paid = await fetch(url, { headers: http.encodePaymentSignatureHeader(payload) });
console.log("2nd try:", paid.status);
const settle = paid.headers.get("payment-response");
if (settle) console.log("Settlement:", http.getPaymentSettleResponse((h) => paid.headers.get(h)));
console.log(JSON.stringify(await paid.json(), null, 2));
