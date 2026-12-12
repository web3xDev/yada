import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { Fonts } from "../fonts";

// The landing page has its own root layout (and the app its own, in (chat)/),
// because the two pages share no shell: switching between them is a full load.
export const metadata: Metadata = {
  title: "Yada tanıtım sayfası",
  description:
    "Yada is a friendly AI agent for Cardano. Chat to swap, stake and find the best yields. Your funds sit in a smart wallet with on-chain guardrails.",
  icons: { icon: "/img/head.png" },
  other: {
    "claude:search":
      "Landing page for Yada, a friendly AI agent for Cardano that swaps, stakes and finds yields through chat. Light sky-blue page with a fluffy blue mascot, feature cards, a chat preview, an agent API section and pricing. Also known as a product homepage or marketing site.",
  },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function HomeLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <Fonts />
        <link rel="stylesheet" href="/landing.css" />
        <link rel="stylesheet" href="/home.css" />
      </head>
      <body>{children}</body>
    </html>
  );
}
