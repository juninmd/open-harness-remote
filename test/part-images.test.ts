import { describe, expect, test } from "bun:test";
import { partImages } from "../src/web/pages/session/images";

const png = "iVBORw0KGgo=";

describe("partImages", () => {
  test("reads MCP image content from a tool result", () => {
    const images = partImages({ type: "tool", tool: "playwright_screenshot", state: { content: [{ type: "text", text: "ok" }, { type: "image", data: png, mimeType: "image/png" }] } });
    expect(images).toEqual([{ src: `data:image/png;base64,${png}`, alt: "Imagem de playwright_screenshot" }]);
  });

  test("reads data-URL file attachments and Anthropic-style sources", () => {
    expect(partImages({ type: "file", mime: "image/jpeg", url: `data:image/jpeg;base64,${png}`, filename: "a.jpg" })[0]?.alt).toBe("a.jpg");
    expect(partImages({ type: "tool", state: { content: [{ type: "image", source: { type: "base64", media_type: "image/webp", data: png } }] } })).toHaveLength(1);
  });

  test("never renders remote URLs, SVG or malformed base64", () => {
    expect(partImages({ type: "file", mime: "image/png", url: "https://evil.example/pixel.png" })).toEqual([]);
    expect(partImages({ type: "file", mime: "image/svg+xml", url: `data:image/svg+xml;base64,${png}` })).toEqual([]);
    expect(partImages({ type: "tool", state: { content: [{ type: "image", data: "not base64!!", mimeType: "image/png" }] } })).toEqual([]);
    expect(partImages({ type: "tool", state: { content: [{ type: "image", data: png, mimeType: "text/html" }] } })).toEqual([]);
  });

  test("de-duplicates identical images and ignores plain text results", () => {
    const item = { type: "image", data: png, mimeType: "image/png" };
    expect(partImages({ type: "tool", state: { content: [item, item], attachments: [item] } })).toHaveLength(1);
    expect(partImages({ type: "tool", state: { output: "done" } })).toEqual([]);
  });
});
