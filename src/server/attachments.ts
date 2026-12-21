// Images attached to a prompt live in the session workspace, outside git, so the agent can open them by path.
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
/** Base64 grows the image by a third; the rest leaves room for the JSON around it. */
export const MAX_REQUEST_BODY_BYTES = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 512 * 1024;
export const ATTACHMENT_DIR = ".harness/attachments";

export type AttachmentKind = "png" | "jpg" | "gif" | "webp";

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_ENCODED_LENGTH = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 8;
const SAFE_RELATIVE_PATH = /^\.harness\/attachments\/[0-9a-f-]{36}\.(?:png|jpg|gif|webp)$/;

/** Kind decided by the file's own bytes; the declared MIME type is never trusted. */
export function sniffImage(bytes: Uint8Array): AttachmentKind | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "gif";
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) return "webp";
  return null;
}

export type ParsedImageAttachment =
  | { ok: true; kind: AttachmentKind; base64: string }
  | { ok: false; error: "invalid" | "too_large" | "not_an_image" };

/** Validates the encoded payload before decoding and sniffs the decoded bytes. */
export function parseImageAttachment(value: unknown): ParsedImageAttachment {
  if (typeof value !== "string" || !value) return { ok: false, error: "invalid" };
  if (value.length > MAX_ENCODED_LENGTH) return { ok: false, error: "too_large" };
  if (value.length % 4 !== 0 || !BASE64.test(value)) return { ok: false, error: "invalid" };
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length) return { ok: false, error: "invalid" };
  if (bytes.length > MAX_ATTACHMENT_BYTES) return { ok: false, error: "too_large" };
  const kind = sniffImage(bytes);
  if (!kind) return { ok: false, error: "not_an_image" };
  return { ok: true, kind, base64: value };
}

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

/**
 * Shell snippet executed inside the executor container. It writes the decoded stdin into the
 * workspace attachments directory and keeps `.harness/` out of git status through the shared
 * repository exclude file, so attachments never block a pull request or archive check.
 */
export function buildAttachmentWriteScript(relativePath: string, workspace = "/session/workspace"): string {
  if (!SAFE_RELATIVE_PATH.test(relativePath)) throw new Error("Invalid attachment path");
  const root = workspace.replace(/\/+$/, "");
  return [
    "set -eu",
    `cd ${quote(root)}`,
    "umask 077",
    `mkdir -p ${quote(ATTACHMENT_DIR)}`,
    "if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then",
    "  common=$(git rev-parse --git-common-dir)",
    `  case "$common" in /*) ;; *) common=${quote(root)}"/$common" ;; esac`,
    '  mkdir -p "$common/info"',
    '  grep -qxF ".harness/" "$common/info/exclude" 2>/dev/null || printf "%s\\n" ".harness/" >> "$common/info/exclude"',
    "fi",
    `base64 -d > ${quote(relativePath)}`,
  ].join("\n");
}
