import type { Metadata, Viewport } from "next";
import Script from "next/script";
import type { ReactNode } from "react";

import { Fonts } from "../fonts";

// The app's root layout. public/app.js drives the page (wallet, chat,
// confirmations) and changes the body's class and data-view as you move
// around, so it loads once React has taken over the page.
export const metadata: Metadata = {
  title: "Yada · App",
  description: "Chat with Yada to swap, stake and find the best yields on Cardano.",
  icons: { icon: "/img/head.png", apple: "/img/head.png" },
  openGraph: {
    siteName: "Yada",
    title: "Yada · App",
    description: "Chat with Yada to swap, stake and find the best yields on Cardano.",
    images: [{ url: "https://yada-production-84acdd8a.up.railway.app/img/og.jpg", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Yada · App",
    description: "Chat with Yada to swap, stake and find the best yields on Cardano.",
    images: ["https://yada-production-84acdd8a.up.railway.app/img/og.jpg"],
  },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function ChatLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Put the sidebar back the way it was left (open or folded) before the page shows, so it does not jump. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `try{if(localStorage.getItem("yada.side")==="folded")document.documentElement.classList.add("folded")}catch(e){}`,
          }}
        />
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
