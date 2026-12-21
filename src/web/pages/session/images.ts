/**
 * Extracts displayable images from OpenCode message parts (tool results such as Playwright screenshots,
 * file attachments). Only inline raster data is ever rendered: no remote URLs (they would leak the
 * viewer's IP / referrer to arbitrary hosts) and no SVG (scriptable).
 */
export type PartImage = { src: string; alt: string };

const MIME = /^image\/(png|jpeg|gif|webp)$/i;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const DATA_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/i;
export const MAX_IMAGE_BASE64 = 8 * 1024 * 1024;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function fromItem(item: unknown, fallbackAlt: string): PartImage | undefined {
  const row = record(item);
  if (!row) return undefined;
  const alt = typeof row.filename === "string" && row.filename ? row.filename : typeof row.name === "string" && row.name ? row.name : fallbackAlt;
  const url = typeof row.url === "string" ? row.url : typeof row.uri === "string" ? row.uri : undefined;
  if (url) {
    const match = DATA_URL.exec(url);
    if (match && match[2]!.length <= MAX_IMAGE_BASE64) return { src: `data:${match[1]!.toLowerCase()};base64,${match[2]}`, alt };
  }
  const source = record(row.source);
  const data = typeof row.data === "string" ? row.data : typeof source?.data === "string" ? source.data : undefined;
  const mime = [row.mimeType, row.mime, row.media_type, row.mediaType, source?.media_type, source?.mimeType]
    .find((value): value is string => typeof value === "string" && MIME.test(value));
  const isImage = row.type === "image" || Boolean(mime);
  if (data && isImage && mime && data.length <= MAX_IMAGE_BASE64 && BASE64.test(data)) {
    return { src: `data:${mime.toLowerCase()};base64,${data}`, alt };
  }
  return undefined;
}

export function partImages(part: { type?: string; state?: { content?: unknown; output?: unknown; attachments?: unknown }; [key: string]: unknown }): PartImage[] {
  const label = typeof part.tool === "string" ? `Imagem de ${part.tool}` : "Imagem";
  const found: (PartImage | undefined)[] = [];
  if (part.type === "file" || part.type === "image") found.push(fromItem(part, label));
  const state = part.state;
  if (state) {
    for (const list of [state.content, state.attachments, state.output]) {
      if (Array.isArray(list)) for (const item of list) found.push(fromItem(item, label));
      else found.push(fromItem(list, label));
    }
  }
  const seen = new Set<string>();
  return found.filter((image): image is PartImage => {
    if (!image || seen.has(image.src)) return false;
    seen.add(image.src);
    return true;
  });
}
