import type { Metadata, Viewport } from "next";
import Script from "next/script";
import type { ReactNode } from "react";

import { Fonts } from "../fonts";

// The app's root layout. public/app.js drives the page (wallet, chat,
// confirmations) and changes the body's class and data-view as you move
// around, so it loads once React has taken over the page.
export const metadata: Metadata = {
  title: "Yada",
  icons: { icon: "/img/head.png" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function ChatLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <Fonts />
        <link rel="stylesheet" href="/landing.css" />
        <link rel="stylesheet" href="/app.css" />
      </head>
      <body className="empty" data-view="chat" suppressHydrationWarning>
        {children}
        <Script type="module" src="/app.js" strategy="afterInteractive" crossOrigin="anonymous" />
      </body>
    </html>
  );
}
