// Images in the composer live in the session workspace and the message points the agent at their paths.
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGES = 4;
const ACCEPTED = /^image\/(png|jpe?g|gif|webp)$/i;

export type ImageProblem = "type" | "size" | "limit";

/** Why a file cannot be attached, or null when it can. */
export function imageProblem(file: Pick<File, "type" | "size">, alreadyAttached: number): ImageProblem | null {
  if (!ACCEPTED.test(file.type)) return "type";
  if (file.size > MAX_IMAGE_BYTES) return "size";
  if (alreadyAttached >= MAX_IMAGES) return "limit";
  return null;
}

export const PROBLEM_TEXT: Record<ImageProblem, string> = {
  type: "Use uma imagem PNG, JPEG, GIF ou WebP.",
  size: "A imagem passa de 5 MB.",
  limit: `No máximo ${MAX_IMAGES} imagens por mensagem.`,
};

/** The message the agent receives: the typed text plus where each image can be opened. */
export function withImageReferences(text: string, paths: readonly string[]): string {
  if (!paths.length) return text;
  return `${text.trimEnd()}\n\nImagens anexadas (abra cada arquivo para vê-las):\n${paths.map(path => `- ${path}`).join("\n")}`;
}
