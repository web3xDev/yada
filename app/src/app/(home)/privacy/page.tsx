import type { Metadata } from "next";

import { LegalPage, type LegalSection } from "../legal";

export const metadata: Metadata = {
  title: "Privacy policy · Yada",
  description: "What Yada collects, what it does not, and who else sees your data.",
};

const SECTIONS: LegalSection[] = [
  {
    id: "not-collected",
    title: "What we do not collect",
    body: (
      <p>
        Yada has no accounts. We do not ask for your name, email or phone number. We do not use cookies, ads or
        analytics trackers.
      </p>
    ),
  },
  {
    id: "handled",
    title: "What Yada handles",
    body: (
      <ul>
        <li>
          <b>Your chat messages.</b> They go to our server and on to the AI provider so Yada can answer. We do not save
          your chats on our server.
        </li>
        <li>
          <b>Your wallet&rsquo;s public addresses.</b> When you connect a wallet, Yada reads its public addresses to show
          balances and prepare transactions. Your keys never leave your wallet.
        </li>
        <li>
          <b>Your Yada wallet&rsquo;s description.</b> If you set up a Yada wallet, its public description is saved on
          our server, linked to your wallet address. This is the same public data that is on the blockchain.
        </li>
        <li>
          <b>Your IP address.</b> It is used to limit how many messages and transactions can be sent: kept in memory
          for up to an hour, and with today&rsquo;s free-plan counts on our server until midnight UTC. Our hosting
          provider may also keep it in its request logs.
        </li>
        <li>
          <b>Agent API payments.</b> For agents that pay through a payment channel, we store the channel&rsquo;s
          on-chain reference, the agent&rsquo;s public key and return address, and the latest voucher it signed. These
          are already public on the blockchain or needed to collect the payment.
        </li>
      </ul>
    ),
  },
  {
    id: "browser",
    title: "What stays in your browser",
    body: (
      <p>
        Your past chats, recent activity, the wallet you last connected and a copy of your Yada wallet&rsquo;s
        description are kept in your own browser (local storage). They are not sent to us unless needed to answer you.
        You can delete them at any time by clearing this site&rsquo;s data in your browser.
      </p>
    ),
  },
  {
    id: "third-parties",
    title: "Who else sees data",
    body: (
      <ul>
        <li>
          <b>Anthropic</b> receives your chat messages to write Yada&rsquo;s replies.
        </li>
        <li>
          <b>Koios</b> receives wallet addresses when Yada looks up balances and chain data.
        </li>
        <li>
          <b>Railway</b> hosts Yada and handles its web traffic.
        </li>
        <li>
          <b>Google Fonts</b> serves the site&rsquo;s fonts, so it sees your IP address.
        </li>
        <li>
          <b>Your wallet app</b> sees the transactions you are asked to sign.
        </li>
      </ul>
    ),
  },
  {
    id: "blockchain",
    title: "The blockchain is public",
    body: (
      <p>
        Everything you sign is recorded on the Cardano blockchain. Anyone can see it, and no one, including us, can
        remove it.
      </p>
    ),
  },
  {
    id: "choices",
    title: "Your choices",
    body: (
      <ul>
        <li>Please do not type personal or sensitive information into the chat.</li>
        <li>Disconnect your wallet and clear this site&rsquo;s data in your browser at any time.</li>
        <li>
          To ask us to delete the wallet description saved on our server, open an issue on{" "}
          <a href="https://github.com/web3xDev/yada/issues">GitHub</a>.
        </li>
      </ul>
    ),
  },
  {
    id: "age",
    title: "Age",
    body: <p>Yada is not meant for anyone under 18.</p>,
  },
  {
    id: "changes",
    title: "Changes",
    body: <p>We may update this policy. When we do, we change the date at the top of this page.</p>,
  },
];

export default function Privacy() {
  return (
    <LegalPage
      current="/privacy"
      title="Privacy policy"
      intro="Yada is built to know as little about you as it can. Here is exactly what it sees and where it goes."
      summary={[
        "No accounts, no cookies, no ads, no trackers.",
        "Your chats go to the AI to get an answer. We don't save them.",
        "Your past chats live in your own browser, and you can delete them.",
        "Anything you sign is public on the blockchain.",
      ]}
      sections={SECTIONS}
    />
  );
}
