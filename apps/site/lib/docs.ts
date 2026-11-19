import { readFileSync } from "node:fs";
import path from "node:path";

/** The repository's docs, in the order the sidebar lists them. The site renders them at build time. */
export const DOCS = [
  { slug: "getting-started", file: "GETTING-STARTED.md", title: "Getting started", blurb: "Build Notes, the smallest BYO product, step by step." },
  { slug: "architecture", file: "ARCHITECTURE.md", title: "Architecture", blurb: "The five rules, the packages, and how a request flows." },
  { slug: "product-config", file: "PRODUCT-CONFIG.md", title: "Product config", blurb: "Every field of defineProduct, with Phean's and NewsDelta's values." },
  { slug: "features", file: "FEATURES.md", title: "Feature map", blurb: "Every capability in the two source products, classified and prioritised." },
  { slug: "migration", file: "MIGRATION.md", title: "Migration plan", blurb: "How Phean and NewsDelta move onto BYO, with schema proofs." },
] as const;

export type Doc = (typeof DOCS)[number];

const DOCS_DIR = path.resolve(process.cwd(), "../../docs");

export function readDoc(doc: Doc): string {
  return readFileSync(path.join(DOCS_DIR, doc.file), "utf8");
}

/** Links between docs point at the .md files; on the site they point at the pages. */
export function rewriteHref(href: string | undefined): string | undefined {
  if (!href) return href;
  const [file, hash] = href.split("#");
  const doc = DOCS.find((candidate) => file === candidate.file || file?.endsWith(`/${candidate.file}`));
  if (doc) return `/docs/${doc.slug}/${hash ? `#${hash}` : ""}`;
  if (href.startsWith("../") || (!href.startsWith("http") && !href.startsWith("#"))) {
    return `https://github.com/orweis/byo/tree/main/${href.replace(/^(\.\.\/)+/, "").replace(/^docs\//, "docs/")}`;
  }
  return href;
}
