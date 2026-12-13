import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { Fonts } from "../fonts";

const SITE = "https://yada-production-84acdd8a.up.railway.app";
const DESCRIPTION =
  "Cardano, without the hard parts. Chat with Yada to swap and stake from your own guarded smart wallet. Free to start for people; agents pay per request with x402, MCP, CLI or SDK.";
const OG_IMAGE = {
  url: "/img/og.jpg",
  width: 1200,
  height: 630,
  alt: "Yada, a friendly AI agent for Cardano: say it, Yada does it. Humans chat to swap and stake, free to start; agents use x402, MCP, CLI or SDK.",
};

// The landing page has its own root layout (and the app its own, in (chat)/),
// because the two pages share no shell: switching between them is a full load.
export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: "Yada · Your friendly Cardano agent",
  description: DESCRIPTION,
  icons: { icon: "/img/head.png", apple: "/img/head.png" },
  openGraph: {
    type: "website",
    siteName: "Yada",
    title: "Yada · Your friendly Cardano agent",
    description: DESCRIPTION,
    url: "/",
    images: [OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: "Yada · Your friendly Cardano agent",
    description: DESCRIPTION,
    images: [OG_IMAGE],
  },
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
