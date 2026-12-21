import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 0542 records every correction to these clinical fields with the practitioner who made it, and refuses a write
// with no practitioner. A DB fixture that edits one of them must therefore act as a practitioner (the JWT claims
// of a studio member on the admin connection), never as an anonymous admin write.
const AUDITED = ["side", "primary_area", "custom_area_detail", "block_notes", "reaction_notes", "caution_note", "numbing_notes",
  "area", "areas", "comments", "observation_chips", "zone", "observation_notes"];
const BARE = new RegExp(
  "adminQuery\\(\\s*[`\"']\\s*update public\\.(session_blocks|electrolysis_entries|laser_entries)\\s+set\\s+(" + AUDITED.join("|") + ")\\b",
  "g",
);

describe("DB fixtures never edit an audited clinical field without a practitioner", () => {
  it("no tests/db suite runs a bare admin UPDATE of a 0542 field", () => {
    const offenders: string[] = [];
    for (const f of readdirSync("tests/db").filter((n) => n.endsWith(".db.test.ts"))) {
      const src = readFileSync(`tests/db/${f}`, "utf8");
      for (const m of src.matchAll(BARE)) {
        // A refusal probe (expect(adminQuery(...)).rejects) is the guarantee itself, not a fixture.
        if (src.slice(Math.max(0, m.index! - 7), m.index) === "expect(") continue;
        offenders.push(`${f}: ${m[1]}.${m[2]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the browser memory fixture edits observation chips as the studio practitioner", () => {
    const spec = readFileSync("e2e/point-of-care-memory.spec.ts", "utf8");
    const at = spec.search(/update public\.electrolysis_entries\s+set observation_chips/);
    expect(at).toBeGreaterThan(-1);
    const call = spec.slice(at, spec.indexOf(");", at));
    expect(call, "sql(text, params, actorUserId) sets the practitioner's JWT claims").toMatch(/\]\s*,[\s\S]*user_id\s*,?\s*$/);
  });
});
