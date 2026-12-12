import type { Metadata } from "next";

import { LegalPage, type LegalSection } from "../legal";

export const metadata: Metadata = {
  title: "Risk disclosure · Yada",
  description: "What to know before you use Yada, a hackathon demo on the Cardano preprod test network.",
};

const SECTIONS: LegalSection[] = [
  {
    id: "demo",
    title: "A hackathon demo on a test network",
    body: (
      <p>
        Yada is an early demo built for a hackathon. It runs only on Cardano&rsquo;s preprod test network, and the test
        ADA and tokens it uses have no real value.
      </p>
    ),
  },
  {
    id: "advice",
    title: "Not financial advice",
    body: (
      <p>
        Nothing Yada says is financial, investment, tax or legal advice. Prices, yields and pool data are for
        information only and may be late or wrong.
      </p>
    ),
  },
  {
    id: "ai",
    title: "AI can make mistakes",
    body: (
      <p>
        Yada&rsquo;s answers come from an AI model. Always check the amounts, addresses and fees in your wallet before
        you sign.
      </p>
    ),
  },
  {
    id: "signing",
    title: "You sign in your own wallet",
    body: (
      <p>
        Yada never holds your keys. Every transaction from your wallet is shown to you and signed by you. A signed
        transaction cannot be undone.
      </p>
    ),
  },
  {
    id: "vault",
    title: "The demo vault is shared",
    body: (
      <p>
        The demo vault is one shared test wallet used by everyone trying the app. Its agent key can only spend within
        limits set by a smart contract. Never send anything of value to it.
      </p>
    ),
  },
  {
    id: "third-parties",
    title: "Third-party services",
    body: (
      <p>
        Yada relies on outside services such as Minswap, Koios, Anthropic and block explorers. We do not control them
        and are not responsible for their uptime, data or results.
      </p>
    ),
  },
  {
    id: "warranty",
    title: "No warranty",
    body: (
      <p>
        Yada is open source and provided &ldquo;as is&rdquo;, without warranty of any kind, under the Apache License
        2.0. Use it at your own risk.
      </p>
    ),
  },
];

export default function Risk() {
  return (
    <LegalPage
      current="/risk"
      title="Risk disclosure"
      intro="Please read this before you use Yada. It is short, and it matters."
      summary={[
        "Yada is a demo on a test network. Test tokens have no value.",
        "It is not financial advice, and the AI can be wrong.",
        "You check and sign every move in your own wallet.",
      ]}
      sections={SECTIONS}
    />
  );
}
