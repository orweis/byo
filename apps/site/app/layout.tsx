import type { Metadata } from "next";
import Link from "next/link";

import "./globals.css";

export const metadata: Metadata = {
  title: { default: "BYO: the framework for Bring Your Own agent SaaS", template: "%s · BYO" },
  description:
    "Your customers bring the agent. You bring the place it works. Multi-tenant state, people and agent auth, MCP, policy, and webhooks for agent-native SaaS.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip" href="#main">
          Skip to content
        </a>
        <header className="bar">
          <nav className="wrap nav" aria-label="Main">
            <Link href="/" className="brand" aria-label="BYO home">
              <span className="mark" aria-hidden="true">
                byo
              </span>
            </Link>
            <div className="links">
              <Link href="/docs/">Docs</Link>
              <Link href="/docs/architecture/">Architecture</Link>
              <a href="https://github.com/orweis/byo">GitHub</a>
            </div>
          </nav>
        </header>
        <main id="main">{children}</main>
        <footer className="foot">
          <div className="wrap foot-row">
            <span>BYO · MIT licensed</span>
            <span>Extracted from Phean and NewsDelta</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
