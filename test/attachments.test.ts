import { describe, expect, test } from "bun:test";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ATTACHMENT_DIR, MAX_ATTACHMENT_BYTES, buildAttachmentWriteScript, parseImageAttachment, sniffImage } from "../src/server/attachments";
import { Kubernetes } from "../src/server/kubernetes";

const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("image attachment validation", () => {
  test("sniffs raster kinds from the file bytes", () => {
    expect(sniffImage(pngBytes)).toBe("png");
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpg");
    expect(sniffImage(Buffer.from("GIF89a"))).toBe("gif");
    expect(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8"))).toBe("webp");
    expect(sniffImage(Buffer.from("<svg></svg>"))).toBeNull();
    expect(sniffImage(Buffer.from("plain text"))).toBeNull();
  });

  test("accepts valid base64 up to 5 MB and rejects malformed, oversized or non-image payloads", () => {
    expect(parseImageAttachment(pngBytes.toString("base64"))).toEqual({ ok: true, kind: "png", base64: pngBytes.toString("base64") });
    expect(parseImageAttachment(undefined)).toEqual({ ok: false, error: "invalid" });
    expect(parseImageAttachment("")).toEqual({ ok: false, error: "invalid" });
    expect(parseImageAttachment("not base64!!")).toEqual({ ok: false, error: "invalid" });
    expect(parseImageAttachment(Buffer.from("hello").toString("base64"))).toEqual({ ok: false, error: "not_an_image" });
    const tooBig = Buffer.concat([pngBytes, Buffer.alloc(MAX_ATTACHMENT_BYTES)]);
    expect(parseImageAttachment(tooBig.toString("base64"))).toEqual({ ok: false, error: "too_large" });
  });
});

describe("workspace attachment write script", () => {
  test("writes the decoded bytes and keeps .harness out of git status through the shared exclude file", async () => {
    const root = mkdtempSync(join(tmpdir(), "harness-attachment-"));
    try {
      const init = Bun.spawnSync(["git", "init", "-q", root]);
      expect(init.exitCode).toBe(0);
      const relative = `${ATTACHMENT_DIR}/${crypto.randomUUID()}.png`;
      const script = buildAttachmentWriteScript(relative, root);
      const process = Bun.spawn(["sh", "-ec", script], {
        stdin: new Blob([pngBytes.toString("base64")]),
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(await process.exited).toBe(0);
      expect(await new Response(process.stderr).text()).toBe("");
      expect(readFileSync(join(root, relative))).toEqual(pngBytes);
      const status = Bun.spawnSync(["git", "-C", root, "status", "--porcelain"]);
      expect(status.stdout.toString().trim()).toBe("");
      expect(readFileSync(join(root, ".git", "info", "exclude"), "utf8")).toContain(".harness/");
      expect(() => buildAttachmentWriteScript("../escape.png", root)).toThrow("Invalid attachment path");
      // Running the script again does not duplicate the exclude entry.
      const second = Bun.spawn(["sh", "-ec", buildAttachmentWriteScript(`${ATTACHMENT_DIR}/${crypto.randomUUID()}.gif`, root)], {
        stdin: new Blob(["R0lGODlh".concat(Buffer.from("AAAA").toString("base64"))]),
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(await second.exited).toBe(0);
      const exclude = readFileSync(join(root, ".git", "info", "exclude"), "utf8");
      expect(exclude.split(".harness/").length - 1).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("Kubernetes image attachment storage", () => {
  test("validates the pod uid before and after writing through exec stdin", async () => {
    const id = crypto.randomUUID();
    const calls: { args: string[]; body?: string | object }[] = [];
    let uid = "pod-a";
    const kube = new Kubernetes("harness-test") as any;
    kube.kubectl = async (args: string[], body?: string | object) => {
      calls.push({ args, body });
      if (args[0] === "get" && args[1] === "pod") {
        return JSON.stringify({
          metadata: { uid, labels: { "harness-remote/session": id } },
          status: { conditions: [{ type: "Ready", status: "True" }] },
        });
      }
      return "";
    };
    const base64 = pngBytes.toString("base64");
    const path = await kube.saveImageAttachment(id, "pod-a", "png", base64);
    expect(path).toMatch(/^\.harness\/attachments\/[0-9a-f-]{36}\.png$/);
    const exec = calls.find(call => call.args[0] === "exec")!;
    expect(exec.args.slice(0, 7)).toEqual(["exec", "-i", `session-${id}`, "-c", "opencode", "--", "sh"]);
    expect(exec.args).toContain(buildAttachmentWriteScript(path));
    expect(exec.body).toBe(base64);

    uid = "pod-b";
    await expect(kube.saveImageAttachment(id, "pod-a", "png", base64)).rejects.toThrow("executor has changed");
  });

  test("the manager exposes the attachment route before storing a validated image", () => {
    const source = readFileSync(new URL("../src/server/index.ts", import.meta.url), "utf8");
    expect(source).toContain("/attachments$");
    expect(source).toContain("parseImageAttachment");
    expect(source).toContain("saveImageAttachment");
    expect(source).toContain("A imagem passa de 5 MB.");
  });
});
