import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// CLAUDE.md §2: migration state is DERIVED (`npm run migration:state`) and hosted state is DECLARED in exactly one place
// (docs/production/migration-state.json). These three long-lived docs kept restating "the max is NNNN / the next is NNNN"
// anyway; by Dec 2026 they said 0165 and 0157 while the real max was 0404. This keeps them pointing at the authority.
// Dated history ("0165 ... applied 2026-08-02", an apply record "hosted max `0171` → `0172`") is fine; a sentence that names
// a current max or next number is not.
const DOCS = ["README.md", "docs/09_DATABASE_AND_RLS.md", "docs/10_DEPLOYMENT_AND_ENV.md"];
const RESTATED = /\b(?:(?:production|hosted|repo|repository|migration)\s+(?:migration\s+)?max(?:imum)?|next\s+(?:free\s+)?(?:migration\s+)?(?:number|is))\b[^\n]{0,40}?\b0\d{3}\b/i;

export function restatedLines(text: string): string[] {
  return text.split("\n").filter((l) => RESTATED.test(l) && !/`?0\d{3}`?\s*(?:→|->)/.test(l));
}

describe("long-lived docs point at the migration-state authority instead of restating a number", () => {
  for (const doc of DOCS) {
    it(doc, () => {
      expect(restatedLines(readFileSync(doc, "utf8"))).toEqual([]);
    });
  }

  it("the pattern catches the spellings that went stale", () => {
    for (const bad of [
      "Production migration max **0165**",
      "the production migration max = 0165",
      "**Current repo max `0165`, so the next is `0166`**",
      "next number is `0164`.",
      "(hosted max is 0157)",
      "- **Production migration max is `0157`** (hosted == repo",
    ])
      expect(restatedLines(bad), bad).toEqual([bad]);
    for (const ok of [
      "`0165` (revoke ...) was applied 2026-08-02 and is frozen",
      "take the number from `npm run migration:state`",
      "> 2026-08-09T02:41:35Z→02:41:45Z, hosted max `0171` → **`0172`**. Verified",
    ])
      expect(restatedLines(ok), ok).toEqual([]);
  });
});
