/**
 * Renders the readme's pictures and the social preview from the SVGs in this folder:
 *
 *   npm install --no-save playwright && node brand/render.mjs
 *
 * They are PNGs because GitHub shows an SVG without its font. Run `pnpm install` first: the font
 * comes from the site's packages.
 */
import { copyFileSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const at = (file) => fileURLToPath(new URL(file, import.meta.url));
const svg = (file) => readFileSync(at(file), "utf8");

const browser = await chromium.launch();

async function shot(query, art, out, scale) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: scale });
  await page.addInitScript((source) => (window.ART = source), art);
  await page.goto(`${new URL("./banner.html", import.meta.url)}${query}`);
  await page.evaluate(() => document.fonts.ready);
  await page.locator(".shot").screenshot({ path: at(out), omitBackground: true });
  await page.close();
}

await shot("", svg("dock.svg"), "banner.png", 2);
await shot("?loop", svg("loop.svg"), "loop.png", 2);
// GitHub asks for 1280 x 640, under 1 MB.
await shot("?social", svg("dock.svg"), "social-preview.png", 1);
await browser.close();

// Next.js serves the site's icon from app/.
copyFileSync(at("mark.svg"), at("../apps/site/app/icon.svg"));
