import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const DASH =
  readFileSync(path.join(ROOT, "app/(app)/dashboard/page.tsx"), "utf8") +
  "\n" +
  readFileSync(path.join(ROOT, "app/(app)/dashboard/row-safety-lines.tsx"), "utf8");
const QUERIES = readFileSync(path.join(ROOT, "lib/client-pinned-notes/queries.ts"), "utf8");

const code = (s: string) => s.replace(/\/\/.*$/gm, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
const QUERIES_CODE = code(QUERIES);
const DASH_CODE = code(DASH);

describe("A — every pinned note reaches the roster", () => {
  it("loads the GROUPED collection, not a latest-only map", () => {
    expect(DASH_CODE).toMatch(/getPinnedNotesByClient/);
    expect(DASH_CODE).not.toMatch(/getLatestPinnedNoteByClient/);
    expect(QUERIES_CODE).not.toMatch(/getLatestPinnedNoteByClient/);
    expect(QUERIES_CODE).toMatch(/Promise<Map<string, ClientPinnedNote\[\]>>/);
  });

  it("renders EVERY note, and truncates none of them", () => {
    expect(DASH).toMatch(/pinnedNotes\.map\(/);
    expect(DASH_CODE).not.toMatch(/truncate\(pinnedNote/);
    expect(DASH).toMatch(/whitespace-pre-wrap/);
  });

  it("keeps the amber Pinned semantic", () => {
    expect(DASH).toMatch(/text-amber-800/);
    expect(DASH).toMatch(/Pinned/);
  });

  it("wraps rather than overflowing sideways on a phone", () => {
    expect(DASH).toMatch(/break-words/);
    expect(DASH).toMatch(/min-w-0/);
  });

  it("PAGINATES rather than capping — and never truncates with .limit()", () => {
    expect(QUERIES_CODE).not.toMatch(/\.limit\(/);
    expect(QUERIES_CODE).toMatch(/fetchAllRows</);
    expect(QUERIES_CODE).toMatch(/\.range\(from, to\)/);
    expect(QUERIES_CODE).toMatch(/assertDeterministicOrder\("client_pinned_notes", \["created_at", "id"\]\)/);
    expect(QUERIES_CODE).toMatch(/\.order\("id", \{ ascending: false \}\)/);
  });

  it("does not disturb the client-profile pinned notes", () => {
    expect(QUERIES).toMatch(/export async function getPinnedNotesForClient/);
  });
});
