import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
vi.setConfig({ testTimeout: 30_000 });
import { exportSpec } from "@/lib/export/resource-registry";
import {
  describeSites,
  supabaseWriteSites,
  writesToColumn,
} from "../../security/helpers/supabase-write-census";
const ROOT = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
    .join("\n");
}
const FORM = read("components/client-form.tsx");
const NEW_ACTION = read("app/(app)/clients/new/actions.ts");
const EDIT_ACTION = read("app/(app)/clients/[id]/actions.ts");
describe("client form no longer edits legacy skin notes", () => {
  const src = code(FORM);
  it("renders no editable skin_notes control", () => {
    expect(src).not.toMatch(/update\(\s*"skin_notes"/);
    expect(src).not.toMatch(/values\.skin_notes/);
  });
  it("drops skin_notes from the form value contract entirely", () => {
    expect(src).not.toMatch(/skin_notes:\s*string/);
    expect(src).not.toMatch(/skin_notes:\s*""/);
  });
  it("no longer offers the skin-condition quick chips", () => {
    expect(src).not.toContain("COMMON_SKIN_CONDITIONS");
  });
  it("still edits the OTHER profile fields (this is a targeted retirement)", () => {
    for (const field of ["allergies", "fitzpatrick_type", "pronouns", "email"]) {
      expect(src, `${field} must remain editable`).toContain(field);
    }
  });
});
describe("no runtime writer persists clients.skin_notes", () => {
  it.each([
    ["new-client action", NEW_ACTION],
    ["edit-client action", EDIT_ACTION],
  ])("%s does not write the column", (_label, src) => {
    const c = code(src);
    expect(c).not.toMatch(/skin_notes:\s*nullableString/);
    expect(c).not.toMatch(/skin_notes:\s*formData\.get/);
    expect(c).not.toMatch(/skin_notes\s*:/);
  });
  it("the runtime tree contains ZERO writers of clients.skin_notes", () => {
    const { definite } = writesToColumn("clients", "skin_notes");
    expect(
      definite,
      `clients.skin_notes is written at:\n${describeSites(definite)}`,
    ).toEqual([]);
  });
  it("no UNRESOLVABLE write could be hiding one", () => {
    const { unresolved } = writesToColumn("clients", "skin_notes");
    expect(
      unresolved,
      "the census could not analyse these write sites, so it cannot prove " +
        `clients.skin_notes is unwritten:\n${describeSites(unresolved)}`,
    ).toEqual([]);
  });
  it("ANTI-VACUITY: the census really does see writers in this tree", () => {
    const all = supabaseWriteSites();
    expect(all.length).toBeGreaterThan(20);
    const clientWrites = all.filter((s) => s.table === "clients");
    expect(
      clientWrites.length,
      "no writes to `clients` were found at all — the analyzer has gone blind, " +
        "not the writers away",
    ).toBeGreaterThan(0);
    const columns = new Set(clientWrites.flatMap((s) => s.columns));
    expect(columns.size).toBeGreaterThan(3);
    expect(columns.has("skin_notes")).toBe(false);
  });
});
describe("legacy data is preserved and clearly labelled", () => {
  it("the data export still retains the historical column", () => {
    expect(exportSpec("clients").includedColumns).toContain("skin_notes");
  });
});
