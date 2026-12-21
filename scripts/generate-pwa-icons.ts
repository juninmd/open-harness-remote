/**
 * Regenerates the PWA raster icon set from src/web/public/icon.svg.
 * Run with `bun scripts/generate-pwa-icons.ts` (uses the Playwright Chromium already in devDependencies).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const PUBLIC_DIR = join(import.meta.dir, "..", "src", "web", "public");
const ICONS_DIR = join(PUBLIC_DIR, "icons");
const BACKGROUND = "#0a0b0e";
const svg = readFileSync(join(PUBLIC_DIR, "icon.svg"), "utf8");
const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

function ico(png: Buffer, size: number): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size;
  entry[1] = size >= 256 ? 0 : size;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(header.length + entry.length, 12);
  return Buffer.concat([header, entry, png]);
}

mkdirSync(ICONS_DIR, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  async function render(size: number, inset: number, background: boolean): Promise<Buffer> {
    const logo = Math.round(size * inset);
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<html><body style="margin:0;width:${size}px;height:${size}px;display:grid;place-items:center;background:${background ? BACKGROUND : "transparent"}">` +
      `<img src="${dataUrl}" width="${logo}" height="${logo}" style="display:block"></body></html>`,
    );
    const bytes = await page.screenshot({ type: "png", omitBackground: !background, clip: { x: 0, y: 0, width: size, height: size } });
    return Buffer.from(bytes);
  }

  const icon192 = await render(192, 1, false);
  const icon512 = await render(512, 1, false);
  const maskable512 = await render(512, 0.8, true);
  const apple180 = await render(180, 1, true);
  const favicon32 = await render(32, 1, false);

  writeFileSync(join(ICONS_DIR, "icon-192.png"), icon192);
  writeFileSync(join(ICONS_DIR, "icon-512.png"), icon512);
  writeFileSync(join(ICONS_DIR, "maskable-512.png"), maskable512);
  writeFileSync(join(ICONS_DIR, "apple-touch-icon.png"), apple180);
  writeFileSync(join(PUBLIC_DIR, "favicon-32.png"), favicon32);
  writeFileSync(join(PUBLIC_DIR, "favicon.ico"), ico(favicon32, 32));
} finally {
  await browser.close();
}
