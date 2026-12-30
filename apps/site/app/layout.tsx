import type { Metadata } from "next";
import Link from "next/link";

import "@fontsource-variable/inter";
import "@fontsource-variable/space-grotesk";
import "./globals.css";

import { brandSvg } from "../lib/brand";

const TITLE = "BYO: the framework for SaaS where customers bring their own agent";
const DESCRIPTION =
  "Your customers already have an agent. Give it a place to work: sign-in for people and agents, permissions, MCP tools, webhooks and tenants, for Next.js and Postgres.";
const PREVIEW = "https://raw.githubusercontent.com/orweis/byo/main/brand/social-preview.png";

export const metadata: Metadata = {
  title: { default: TITLE, template: "%s · BYO" },
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, images: [{ url: PREVIEW, width: 1280, height: 640, alt: "Agents plugged into a product built on BYO" }] },
  twitter: { card: "summary_large_image" },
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
              <span className="mark" aria-hidden="true" dangerouslySetInnerHTML={brandSvg("mark")} />
              BYO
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
            <span>BYO is open source under the MIT license</span>
            <span>
              Extracted from <a href="https://github.com/orweis/phean">Phean</a>
            </span>
          </div>
        </footer>
      </body>
    </html>
  );
}
