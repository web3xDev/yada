import type { ReactNode } from "react";

// The shared layout of the legal pages (/terms, /privacy, /risk): tabs to move
// between them, a title with its date, a short summary card, numbered sections
// and a contents list that stays in view on wide screens.

export type LegalSection = { id: string; title: string; body: ReactNode };

const PAGES = [
  { href: "/terms", label: "Terms of use" },
  { href: "/privacy", label: "Privacy policy" },
  { href: "/risk", label: "Risk disclosure" },
];

export const UPDATED = "December 12, 2026";

export function LegalPage(props: {
  current: string;
  title: string;
  intro: string;
  summary: string[];
  sections: LegalSection[];
}) {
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
        <nav className="legal-tabs" aria-label="Legal pages">
          {PAGES.map((p) => (
            <a key={p.href} href={p.href} aria-current={p.href === props.current ? "page" : undefined}>
              {p.label}
            </a>
          ))}
        </nav>
        <h1>{props.title}</h1>
        <p className="legal-date">Last updated {UPDATED}</p>
        <p className="legal-intro">{props.intro}</p>

        <div className="legal-grid">
          <div>
            <aside className="legal-summary">
              <h2>The short version</h2>
              <ul>
                {props.summary.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </aside>
            {props.sections.map((s, i) => (
              <section key={s.id} id={s.id} className="legal-section">
                <h2>
                  <span>{String(i + 1).padStart(2, "0")}</span>
                  {s.title}
                </h2>
                <div className="legal-body">{s.body}</div>
              </section>
            ))}
            <p className="legal-contact">
              Questions? Open an issue on <a href="https://github.com/web3xDev/yada/issues">GitHub</a>.
            </p>
          </div>
          <nav className="legal-toc" aria-label="On this page">
            <b>On this page</b>
            {props.sections.map((s) => (
              <a key={s.id} href={`#${s.id}`}>
                {s.title}
              </a>
            ))}
          </nav>
        </div>
      </main>
      <footer className="legal-foot">
        <div className="wrap">
          <span>&copy; 2026 Yada &middot; Built on Cardano</span>
          <span>
            <a href="/terms">Terms</a> &middot; <a href="/privacy">Privacy</a> &middot; <a href="/risk">Risk</a>
          </span>
        </div>
      </footer>
    </>
  );
}
