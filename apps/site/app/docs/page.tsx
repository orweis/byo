import type { Metadata } from "next";
import Link from "next/link";

import { DOCS } from "../../lib/docs";

export const metadata: Metadata = { title: "Docs" };

export default function DocsIndex() {
  return (
    <div className="wrap doc-index">
      <h1>Documentation</h1>
      <p className="lede">BYO is a TypeScript framework for products whose users bring their own agents. Start with the guide, or read how it works.</p>
      <ul className="grid two plain">
        {DOCS.map((doc) => (
          <li key={doc.slug}>
            <Link className="card doc-card" href={`/docs/${doc.slug}/`}>
              <h2>{doc.title}</h2>
              <p>{doc.blurb}</p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
