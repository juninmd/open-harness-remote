/** The next file after `current` (wrapping) that is not marked as viewed; null when none is left. */
export function nextUnviewed(paths: readonly string[], current: string | undefined, viewed: ReadonlySet<string>): string | null {
  const start = current ? paths.indexOf(current) : -1;
  for (let step = 1; step <= paths.length; step++) {
    const path = paths[(start + step + paths.length) % paths.length];
    if (path !== current && !viewed.has(path)) return path;
  }
  return null;
}
