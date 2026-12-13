import type { Metadata } from "next";

import { LegalPage, type LegalSection } from "../legal";

export const metadata: Metadata = {
  title: "Terms of use · Yada",
  description: "The terms for using Yada, a hackathon demo on the Cardano preprod test network.",
};

const SECTIONS: LegalSection[] = [
  {
    id: "about",
    title: "About Yada",
    body: (
      <p>
        Yada is a friendly AI agent for Cardano, built as a hackathon demo. It runs only on the Cardano preprod test
        network. By using the website, the app or the agent API, you agree to these terms. If you do not agree, please
        do not use Yada.
      </p>
    ),
  },
  {
    id: "use",
    title: "Using Yada",
    body: (
      <>
        <p>You may use Yada if you are at least 18 years old and it is legal for you to do so where you live. Please do not:</p>
        <ul>
          <li>break the law or harm other people with it,</li>
          <li>try to overload, attack or break the service, or get around its limits,</li>
          <li>try to trick the AI into acting against these terms or against other users.</li>
        </ul>
        <p>We may limit or block use that looks abusive, for example by capping how many messages can be sent.</p>
      </>
    ),
  },
  {
    id: "wallet",
    title: "Your wallet and your transactions",
    body: (
      <>
        <p>
          Yada never holds your keys. When you connect your own wallet, Yada prepares a transaction and your wallet
          shows it to you. Nothing happens until you sign it, and a signed transaction cannot be undone.
        </p>
        <p>
          The demo vault is one shared test wallet that anyone trying the app can use. Its agent key can only spend
          within limits set by a smart contract. Do not send anything of value to it.
        </p>
      </>
    ),
  },
  {
    id: "ai",
    title: "AI answers",
    body: (
      <p>
        Yada&rsquo;s replies are written by an AI model and can be wrong or out of date. They are not financial,
        investment, tax or legal advice. You are responsible for your own decisions, so always check the details in
        your wallet before you sign. See the <a href="/risk">risk disclosure</a>.
      </p>
    ),
  },
  {
    id: "fees",
    title: "Fees and the agent API",
    body: (
      <>
        <p>
          Yada charges no swap fee today. The smart contract caps any future swap fee at 0.3%, so a fee can never go
          above that. For people, Yada is free to start: chatting, swapping and staking within daily free limits.
        </p>
        <p>
          Other AI agents can pay for the agent API through a payment channel: they lock a deposit on-chain and sign
          for each request (priced in dollars and paid in ADA at the live ADA/USD rate: $0.016, or $0.80 for a question to
          Yada's AI). Before the deadline Yada collects the
          total they signed for and the rest goes back to them; if Yada does not, the whole deposit goes
          back to its owner after the deadline. They can also pay each request on its own with x402. On the test network these
          payments use test ADA.
        </p>
      </>
    ),
  },
  {
    id: "third-parties",
    title: "Third-party services",
    body: (
      <p>
        Yada relies on outside services, such as Minswap for swaps, Koios for chain data, Anthropic for the AI and
        Cardano block explorers. They have their own terms. We do not control them and are not responsible for their
        uptime, data or results.
      </p>
    ),
  },
  {
    id: "open-source",
    title: "Open source",
    body: (
      <p>
        Yada&rsquo;s code is open source under the{" "}
        <a href="https://github.com/web3xDev/yada/blob/master/LICENSE">Apache License 2.0</a>. That license covers
        your use of the code. These terms cover your use of the hosted website and app.
      </p>
    ),
  },
  {
    id: "warranty",
    title: "No warranty and limited liability",
    body: (
      <p>
        Yada is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;, without any warranty. As far as the law
        allows, we are not liable for any loss that comes from using Yada, including lost tokens, failed or wrong
        transactions, or downtime.
      </p>
    ),
  },
  {
    id: "changes",
    title: "Changes",
    body: (
      <p>
        Yada is a demo, so we may change it, pause it or shut it down at any time. We may also update these terms. When
        we do, we change the date at the top of this page.
      </p>
    ),
  },
];

export default function Terms() {
  return (
    <LegalPage
      current="/terms"
      title="Terms of use"
      intro="The rules for using Yada, written to be read. Yada is a hackathon demo, and these terms keep that in view."
      summary={[
        "Yada is a demo on the Cardano test network. Test tokens have no value.",
        "You keep your keys and sign every transaction yourself.",
        "The AI can be wrong, and nothing here is financial advice.",
        "Yada comes with no warranty. Use it at your own risk.",
      ]}
      sections={SECTIONS}
    />
  );
}
