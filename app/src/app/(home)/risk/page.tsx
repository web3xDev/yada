import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Risk disclosure · Yada",
  description: "What to know before you use Yada, a hackathon demo on the Cardano preprod test network.",
};

// The risk disclosure (/risk), linked from the landing page footer.
const ITEMS: { title: string; text: string }[] = [
  {
    title: "Hackathon demo on a test network",
    text: "Yada is an early demo built for a hackathon. It runs only on Cardano's preprod test network, and the test ADA and tokens it uses have no real value.",
  },
  {
    title: "Not financial advice",
    text: "Nothing Yada says is financial, investment, tax or legal advice. Prices, yields and pool data are for information only and may be late or wrong.",
  },
  {
    title: "AI can make mistakes",
    text: "Yada's answers come from an AI model. Always check the amounts, addresses and fees in your wallet before you sign.",
  },
  {
    title: "You sign in your own wallet",
    text: "Yada never holds your keys. Every transaction from your wallet is shown to you and signed by you. A signed transaction cannot be undone.",
  },
  {
    title: "The demo vault is shared",
    text: "The demo vault is one shared test wallet used by everyone trying the app. Its agent key can only spend within limits set by a smart contract. Never send anything of value to it.",
  },
  {
    title: "Third-party services",
    text: "Yada relies on outside services such as Minswap, Koios, Anthropic and block explorers. We do not control them and are not responsible for their uptime, data or results.",
  },
  {
    title: "No warranty",
    text: 'Yada is open source and provided "as is", without warranty of any kind, under the Apache License 2.0. Use it at your own risk.',
  },
];

export default function Risk() {
  return (
    <>
      <header className="nav">
        <div className="wrap">
          <a className="brand" href="/">
            <img src="/img/head.png" alt="" />
            Yada
          </a>
          <a className="btn small" href="/app">
            Open app
          </a>
        </div>
      </header>
      <main className="legal">
        <h1>Risk disclosure</h1>
        <p className="sub">Please read this before you use Yada.</p>
        {ITEMS.map((item) => (
          <div key={item.title}>
            <h2>{item.title}</h2>
            <p>{item.text}</p>
          </div>
        ))}
        <a className="back" href="/">
          &larr; Back to Yada
        </a>
      </main>
    </>
  );
}
