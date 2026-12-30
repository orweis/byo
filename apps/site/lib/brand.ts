import { readFileSync } from "node:fs";
import path from "node:path";

/** The pictures live in the repository's brand/, so the readme and the site show the same ones. Read at build time. */
export function brandSvg(name: "dock" | "loop" | "mark"): { __html: string } {
  return { __html: readFileSync(path.resolve(process.cwd(), "../../brand", `${name}.svg`), "utf8") };
}
