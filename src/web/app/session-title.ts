// Mirrors untitledSessionTitle in src/server/sessions.ts (not imported: that module pulls in the database client).
export const PLACEHOLDER_TITLE = "Nova sessão";

/** A session has no real title until OpenCode names it after the first prompt. */
export const isUntitled = (title: string | undefined) => !title || title === PLACEHOLDER_TITLE;
