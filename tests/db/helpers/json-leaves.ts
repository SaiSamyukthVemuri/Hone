export type Leaf = { path: string; value: string | number | boolean | null };

export function jsonLeaves(x: unknown, path = "$"): Leaf[] {
  if (x === null || typeof x !== "object") {
    return typeof x === "string" || typeof x === "number" || typeof x === "boolean" || x === null ? [{ path, value: x }] : [];
  }
  if (Array.isArray(x)) return x.flatMap((v, i) => jsonLeaves(v, `${path}[${i}]`));
  return Object.entries(x as Record<string, unknown>).flatMap(([k, v]) => jsonLeaves(v, `${path}.${k}`));
}

export function leavesLeaking(x: unknown, opts: { numbers?: number[]; texts?: string[] }): string[] {
  return jsonLeaves(x)
    .filter(
      (l) =>
        (typeof l.value === "number" && (opts.numbers ?? []).includes(l.value)) ||
        (typeof l.value === "string" && (opts.texts ?? []).some((t) => (l.value as string).includes(t))),
    )
    .map((l) => l.path);
}
