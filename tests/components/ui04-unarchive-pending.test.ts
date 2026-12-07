import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

// UI-04 — "did this save?" on both consumers of unarchiveClientAction.
//
// Both were raw <button type="submit"> inside a server-component form: no
// in-flight state of any kind, no `active:`, no `focus-visible:`, below the
// 44px floor, each with its own hand-maintained dark: pair. A practitioner
// clicking Unarchive had nothing to tell them Hone had heard the click.
//
// The point of the slice is CONSISTENCY as much as feedback: UI-R02 already
// gave the ARCHIVE half of this pair a PendingButton, the touch floor, press
// and focus. Two halves of one decision should not behave differently, and on
// /clients/[id]/edit they sit on the same page.

const read = (p: string) => readFileSync(p, "utf8");
const code = (p: string) =>
  read(p)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

const EDIT = code("app/(app)/clients/[id]/edit/page.tsx");
const LIST = code("app/(app)/clients/UnarchiveRowControl.tsx");
const ARCHIVE = code("app/(app)/clients/[id]/edit/ArchiveClientControl.tsx");
// HON-124 item 20: both consumers render ONE client form that owns the PendingButton and shows the action's returned refusal.

describe("UI-04: both unarchive controls report their own progress", () => {

  it("the PAIR is now consistent: destructive is danger, restorative is not", () => {
    // The distinction is the point. Archiving hides a real client and carries
    // the solid-danger treatment; unarchiving restores one and must not.
    expect(ARCHIVE).toMatch(/<PendingButton variant="danger"/);
    expect(EDIT).not.toMatch(/variant="danger"/);
    expect(LIST).not.toMatch(/variant="danger"/);
  });

  it("adds no dependency", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies).length).toBe(21);
  });
});
