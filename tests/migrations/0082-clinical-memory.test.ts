import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// Migration 0082 (applied, frozen) CHECK-constrains the reaction vocabulary.
// This pins the live TypeScript enum to the values the database accepts.

const MIGRATION = readFileSync(
  path.resolve(__dirname, "../../supabase/migrations/0082_clinical_memory.sql"),
  "utf8",
);

function codeOnly(src: string): string {
  return src
    .split("\n")
    .filter((line) => !/^\s*--/.test(line))
    .join("\n");
}
const SQL = codeOnly(MIGRATION);

describe("0082: reaction vocabulary", () => {
  it("reaction vocabulary matches lib/sessions/clinical-response.ts", () => {
    const lib = readFileSync(
      path.resolve(__dirname, "../../lib/sessions/clinical-response.ts"),
      "utf8",
    );
    // Scoped to REACTION_TYPES, the single source the 0082 CHECK mirrors: the module's label maps hold other snake_case tokens.
    const enumBlock = lib.slice(
      lib.indexOf("export const REACTION_TYPES = ["),
      lib.indexOf("] as const;"),
    );
    const libValues = [...enumBlock.matchAll(/^\s+"([a-z_]+)",$/gm)].map(
      (m) => m[1],
    );
    for (const v of libValues) {
      expect(SQL).toContain(`'${v}'`);
    }
    expect(libValues).toEqual([
      "none",
      "mild_redness",
      "moderate_redness",
      "swelling",
      "sensitivity",
      "irritation",
      "other",
    ]);
    expect(libValues.length).toBe(7);
  });
});
