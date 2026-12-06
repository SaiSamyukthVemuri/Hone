import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const LEDGER = readFileSync(
  join(__dirname, "..", "..", "docs/production/migration-ledger.md"),
  "utf8",
);

const ENTRY_0179 = (() => {
  const HEAD = "## 0179 — ACTOR FK INTEGRITY";
  const i = LEDGER.indexOf(HEAD);
  if (i === -1) {
    throw new Error(
      "migration-ledger.md has no '## 0179 — ACTOR FK INTEGRITY' entry; 0179's permanent apply evidence is missing",
    );
  }
  const rest = LEDGER.slice(i + HEAD.length);
  const next = rest.search(/\n## /);
  return next === -1 ? LEDGER.slice(i) : LEDGER.slice(i, i + HEAD.length + next);
})();

describe("0179 — the frozen ledger entry", () => {
  it("records the census and the documented partial closure", () => {
    expect(ENTRY_0179).toMatch(/39 changed \+ 25 unchanged \+/);
    expect(ENTRY_0179).toMatch(/MATCH SIMPLE/);
    expect(ENTRY_0179).toMatch(/electrolysis_entries\.deleted_by/);
  });
});
