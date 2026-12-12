import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { Fonts } from "../fonts";

const SITE = "https://yada-production-84acdd8a.up.railway.app";
const DESCRIPTION =
  "Yada is a friendly AI agent for Cardano. Chat to swap, stake and find the best yields. Your funds sit in a smart wallet with on-chain guardrails.";

// The landing page has its own root layout (and the app its own, in (chat)/),
// because the two pages share no shell: switching between them is a full load.
export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: "Yada · AI money assistant for Cardano",
  description: DESCRIPTION,
  icons: { icon: "/img/head.png", apple: "/img/head.png" },
  openGraph: {
    type: "website",
    siteName: "Yada",
    title: "Yada · AI money assistant for Cardano",
    description: DESCRIPTION,
    url: "/",
    images: [{ url: "/img/yada.png", width: 577, height: 800, alt: "Yada, a fluffy blue alien" }],
  },
  twitter: {
    card: "summary",
    title: "Yada · AI money assistant for Cardano",
    description: DESCRIPTION,
    images: ["/img/yada.png"],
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
