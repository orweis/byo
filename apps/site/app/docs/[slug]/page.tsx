import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isValidElement } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { DOCS, readDoc, rewriteHref } from "../../../lib/docs";

export const dynamicParams = false;

export function generateStaticParams() {
  return DOCS.map((doc) => ({ slug: doc.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const doc = DOCS.find((candidate) => candidate.slug === slug);
  return doc ? { title: doc.title, description: doc.blurb } : {};
}

function textOf(node: React.ReactNode): string {
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: React.ReactNode }>(node)) return textOf(node.props.children);
  return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

/** Heading ids GitHub-style, so the docs' own #anchors work on the site. */
function anchor(children: React.ReactNode): string {
  return textOf(children)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

export default async function DocPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const doc = DOCS.find((candidate) => candidate.slug === slug);
  if (!doc) notFound();
  return (
    <div className="wrap doc-layout">
      <nav className="sidebar" aria-label="Docs">
        <ul>
          {DOCS.map((item) => (
            <li key={item.slug}>
              <Link href={`/docs/${item.slug}/`} aria-current={item.slug === slug ? "page" : undefined}>
                {item.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <article className="prose">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            a: ({ href, children }) => <a href={rewriteHref(href)}>{children}</a>,
            h2: ({ children }) => <h2 id={anchor(children)}>{children}</h2>,
            h3: ({ children }) => <h3 id={anchor(children)}>{children}</h3>,
            table: ({ children }) => (
              <div className="table-scroll">
                <table>{children}</table>
              </div>
            ),
          }}
        >
          {readDoc(doc)}
        </ReactMarkdown>
      </article>
    </div>
  );
}
