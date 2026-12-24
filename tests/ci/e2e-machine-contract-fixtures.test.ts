import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  SYNTHETIC_DEMO_PROFILE,
  SYNTHETIC_SINGLE_PROBE,
} from "@/lib/machines/synthetic-profile";
const E2E_DIR = path.resolve(__dirname, "../../e2e");
function catalogueOptionality(): Map<string, Set<boolean>> {
  const m = new Map<string, Set<boolean>>();
  for (const profile of [SYNTHETIC_DEMO_PROFILE, SYNTHETIC_SINGLE_PROBE]) {
    for (const mode of profile.modes) {
      for (const field of mode.fields) {
        const seen = m.get(field.key) ?? new Set<boolean>();
        seen.add(field.optional === true);
        m.set(field.key, seen);
      }
    }
  }
  return m;
}
type FixtureField = { file: string; fieldKey: string; optional: boolean };
function fixtureFields(): FixtureField[] {
  const out: FixtureField[] = [];
  for (const name of readdirSync(E2E_DIR)) {
    if (!name.endsWith(".spec.ts")) continue;
    const src = readFileSync(path.join(E2E_DIR, name), "utf8");
    if (!/sync_machine_profile_contract|publishMachineContractFixture/.test(src)) continue;
    for (const m of src.matchAll(/\{[^{}]*?field_key:\s*"([^"]+)"[^{}]*?\}/gs)) {
      out.push({
        file: name,
        fieldKey: m[1]!,
        optional: /optional:\s*true/.test(m[0]),
      });
    }
  }
  return out;
}
describe("e2e machine contract fixtures agree with the catalogue", () => {
  const catalogue = catalogueOptionality();
  const fields = fixtureFields();
  it("the scan found fixtures at all", () => {
    expect(fields.length, "no e2e contract fixture fields were found").toBeGreaterThan(5);
    expect(
      new Set(fields.map((f) => f.file)).size,
      "fixtures were found in only one spec, so no cross-spec rule is being tested",
    ).toBeGreaterThan(1);
    expect(catalogue.size).toBeGreaterThan(0);
  });
  it("every spec publishes through the helper, so two specs that start together do not collide", () => {
    const direct = readdirSync(E2E_DIR).filter((name) => name.endsWith(".spec.ts") && /select\s+public\.sync_machine_profile_contract/i.test(readFileSync(path.join(E2E_DIR, name), "utf8")));
    expect(direct).toEqual([]);
  });
  it("no fixture publishes a field as REQUIRED that the catalogue calls optional", () => {
    const wrong = fields
      .filter((f) => {
        const declared = catalogue.get(f.fieldKey);
        if (!declared || declared.size !== 1) return false;
        return [...declared][0] === true && !f.optional;
      })
      .map((f) => `${f.file}: ${f.fieldKey}`);
    expect(
      wrong,
      "these fixtures omit `optional: true`, so the publish defaults the field to REQUIRED — the fixture then stands in for a stricter machine than the product, and collides with any other spec publishing the same contract identity",
    ).toEqual([]);
  });
  it("and no fixture publishes a field as optional that the catalogue requires", () => {
    const wrong = fields
      .filter((f) => {
        const declared = catalogue.get(f.fieldKey);
        if (!declared || declared.size !== 1) return false;
        return [...declared][0] === false && f.optional;
      })
      .map((f) => `${f.file}: ${f.fieldKey}`);
    expect(
      wrong,
      "these fixtures declare a required field optional, so a capture missing it would be accepted here and refused by the product",
    ).toEqual([]);
  });
  it("every field_key published by two specs is published the SAME way", () => {
    const byKey = new Map<string, Map<boolean, string[]>>();
    for (const f of fields) {
      const m = byKey.get(f.fieldKey) ?? new Map<boolean, string[]>();
      m.set(f.optional, [...(m.get(f.optional) ?? []), f.file]);
      byKey.set(f.fieldKey, m);
    }
    const split = [...byKey.entries()]
      .filter(([, m]) => m.size > 1)
      .map(
        ([key, m]) =>
          `${key}: ${[...m.entries()]
            .map(([opt, files]) => `optional=${opt} in ${[...new Set(files)].join(", ")}`)
            .join(" vs ")}`,
      );
    expect(
      split,
      "a published contract is immutable per (profile, version, mode), so whichever of these specs runs second on a shared stack is refused in its FIXTURE, before its first assertion",
    ).toEqual([]);
  });
});
