import type { ReactNode } from "react";

// The pages themselves are plain HTML in public/ (index.html, app.html), served
// at / and /app by the rewrites in next.config.ts. This layout only exists
// because Next.js requires one; it wraps Next's own pages, like the 404.
export const metadata = { title: "Yada" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
