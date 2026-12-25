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
  it("counts the other views head-only, scoped to the studio and the view's state", async () => {
    const { db, calls } = fake({ count: 4, error: null });
    expect(await readDirectoryCount(db, "studio-1", "archived")).toBe(4);
    expect(calls).toEqual([
      ["select", "clients", "id", { count: "exact", head: true }],
      ["eq", "studio_id", "studio-1"],
      ["eq", "awaiting_first_booking", false],
      ["not", "archived_at", "is", null],
    ]);
    const active = fake({ count: 7, error: null });
    expect(await readDirectoryCount(active.db, "studio-1", "active")).toBe(7);
    expect(active.calls.slice(-2)).toEqual([["is", "archived_at", null], ["is", "paused_at", null]]);
    const paused = fake({ count: 2, error: null });
    expect(await readDirectoryCount(paused.db, "studio-1", "paused")).toBe(2);
    expect(paused.calls.slice(-2)).toEqual([["is", "archived_at", null], ["not", "paused_at", "is", null]]);
  });

  it("an error, a throw or a missing count gives no number, so the badge is hidden", async () => {
    expect(await readDirectoryCount(fake({ count: null, error: { message: "denied" } }).db, "s", "archived")).toBeNull();
    expect(await readDirectoryCount(fake({ count: 3, error: { message: "denied" } }).db, "s", "archived")).toBeNull();
    expect(await readDirectoryCount(fake({ count: null, error: null }).db, "s", "archived")).toBeNull();
    expect(await readDirectoryCount(fake("throw").db, "s", "archived")).toBeNull();
  });

  it("the tab renders a badge only for a number", () => {
    const page = readFileSync("app/(app)/clients/page.tsx", "utf8");
    expect(page).toMatch(/\{typeof counts\[tab\.value\] === "number" && \(/);
    expect(page).toMatch(/otherViews\.map\(\(v\) => readDirectoryCount\(supabase as unknown as DirectoryCountSupabase, studio\.id, v\)\)/);
  });
});
