import type { NextConfig } from "next";

/** A static site: the landing page and the docs, rendered from the repository's docs/ at build time. */
const config: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
};

export default config;
