/**
 * Regenerates the PWA raster icon set from src/web/public/icon.svg (and the full-bleed
 * maskable variant for maskable/apple icons).
 * Run with `bun scripts/generate-pwa-icons.ts` (uses Playwright Chromium; set
 * HARNESS_E2E_CHROME to reuse a system Chrome).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const PUBLIC_DIR = join(import.meta.dir, "..", "src", "web", "public");
const ICONS_DIR = join(PUBLIC_DIR, "icons");
// Deep terracotta matches the brand tile behind transparent corners.
const BACKGROUND = "#ad4a2a";
const toDataUrl = (name: string) =>
  `data:image/svg+xml;base64,${Buffer.from(readFileSync(join(PUBLIC_DIR, name), "utf8")).toString("base64")}`;
const iconUrl = toDataUrl("icon.svg");
const maskableUrl = toDataUrl("icon-maskable.svg");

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
const executablePath = process.env.HARNESS_E2E_CHROME;
const browser = await chromium.launch({
  headless: true,
  executablePath,
  args: executablePath ? ["--no-sandbox", "--disable-dev-shm-usage"] : undefined,
});
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  async function render(source: string, size: number, background: boolean): Promise<Buffer> {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<html><body style="margin:0;width:${size}px;height:${size}px;display:grid;place-items:center;background:${background ? BACKGROUND : "transparent"}">` +
      `<img src="${source}" width="${size}" height="${size}" style="display:block"></body></html>`,
    );
    const bytes = await page.screenshot({ type: "png", omitBackground: !background, clip: { x: 0, y: 0, width: size, height: size } });
    return Buffer.from(bytes);
  }

  const icon192 = await render(iconUrl, 192, false);
  const icon512 = await render(iconUrl, 512, false);
  const maskable512 = await render(maskableUrl, 512, true);
  const apple180 = await render(maskableUrl, 180, true);
  const favicon32 = await render(iconUrl, 32, false);

  writeFileSync(join(ICONS_DIR, "icon-192.png"), icon192);
  writeFileSync(join(ICONS_DIR, "icon-512.png"), icon512);
  writeFileSync(join(ICONS_DIR, "maskable-512.png"), maskable512);
  writeFileSync(join(ICONS_DIR, "apple-touch-icon.png"), apple180);
  writeFileSync(join(PUBLIC_DIR, "favicon-32.png"), favicon32);
  writeFileSync(join(PUBLIC_DIR, "favicon.ico"), ico(favicon32, 32));
} finally {
  await browser.close();
}
