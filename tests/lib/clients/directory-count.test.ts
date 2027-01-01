import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { readDirectoryCount, type DirectoryCountSupabase } from "@/lib/clients/directory-read";

function fake(result: { count: number | null; error: unknown } | "throw") {
  const calls: Array<[string, ...unknown[]]> = [];
  const q: Record<string, unknown> = {};
  for (const m of ["eq", "is", "not"]) q[m] = (...args: unknown[]) => { calls.push([m, ...args]); return q; };
  q.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
    result === "throw" ? Promise.reject(new Error("boom")).then(ok, bad) : Promise.resolve(result).then(ok, bad);
  const db = { from: (t: string) => ({ select: (cols: string, o: unknown) => { calls.push(["select", t, cols, o]); return q; } }) };
  return { db: db as unknown as DirectoryCountSupabase, calls };
}

describe("directory tab counts", () => {
  it("counts the other view head-only, scoped to the studio and the archived state", async () => {
    const { db, calls } = fake({ count: 4, error: null });
    expect(await readDirectoryCount(db, "studio-1", true)).toBe(4);
    expect(calls).toEqual([
      ["select", "clients", "id", { count: "exact", head: true }],
      ["eq", "studio_id", "studio-1"],
      ["eq", "awaiting_first_booking", false],
      ["not", "archived_at", "is", null],
    ]);
    const active = fake({ count: 7, error: null });
    expect(await readDirectoryCount(active.db, "studio-1", false)).toBe(7);
    expect(active.calls.at(-1)).toEqual(["is", "archived_at", null]);
  });

  it("an error, a throw or a missing count gives no number, so the badge is hidden", async () => {
    expect(await readDirectoryCount(fake({ count: null, error: { message: "denied" } }).db, "s", true)).toBeNull();
    expect(await readDirectoryCount(fake({ count: 3, error: { message: "denied" } }).db, "s", true)).toBeNull();
    expect(await readDirectoryCount(fake({ count: null, error: null }).db, "s", true)).toBeNull();
    expect(await readDirectoryCount(fake("throw").db, "s", true)).toBeNull();
  });

  it("the tab renders a badge only for a number", () => {
    const page = readFileSync("app/(app)/clients/page.tsx", "utf8");
    expect(page).toMatch(/\{typeof counts\[tab\.value\] === "number" && \(/);
    expect(page).toMatch(/readDirectoryCount\(supabase as unknown as DirectoryCountSupabase, studio\.id, !archived\)/);
  });
});
