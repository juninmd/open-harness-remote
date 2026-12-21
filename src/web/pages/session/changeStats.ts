export type ChangeKind = "code" | "test" | "generated";

const TEST = /(^|\/)(__tests__|tests?|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const GENERATED =
  /(^|\/)(dist|build|generated)\/|\.(lock|snap|min\.js)$|(^|\/)(bun\.lock|pnpm-lock\.yaml|package-lock\.json)$|\.d\.ts$/;

export function changeKind(path: string): ChangeKind {
  if (GENERATED.test(path)) return "generated";
  return TEST.test(path) ? "test" : "code";
}

export function totalsByKind(files: { path: string; additions: number; deletions: number }[]) {
  const out: Record<ChangeKind, { add: number; del: number }> = {
    code: { add: 0, del: 0 },
    test: { add: 0, del: 0 },
    generated: { add: 0, del: 0 },
  };
  for (const file of files) {
    const bucket = out[changeKind(file.path)];
    bucket.add += file.additions;
    bucket.del += file.deletions;
  }
  return out;
}
