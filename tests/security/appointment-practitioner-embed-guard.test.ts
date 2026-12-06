import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readdirSync, statSync } from "node:fs";

const ROOTS = ["app", "lib", "components"] as const;
const REPO = join(__dirname, "..", "..");

const ASSIGNMENT_FK = "appointments_practitioner_same_studio_fk";

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

const FILES = ROOTS.flatMap((r) => walk(join(REPO, r)));

type Embed = { file: string; select: string };

function appointmentSelects(): Embed[] {
  const found: Embed[] = [];
  for (const file of FILES) {
    const src = readFileSync(file, "utf8");
    if (!src.includes('from("appointments")') && !src.includes("from('appointments')")) {
      continue;
    }
    for (const m of src.matchAll(/["'`]([^"'`]*practitioners[^"'`]*)["'`]/g)) {
      const s = m[1];
      if (!/practitioners\s*[(!]/.test(s)) continue;
      found.push({ file: file.slice(REPO.length + 1), select: s });
    }
  }
  return found;
}

describe("PostgREST: appointments -> practitioners embeds must name their FK", () => {
  const embeds = appointmentSelects();

  it("finds the embeds at all (the guard is not vacuous)", () => {
    expect(embeds.length).toBeGreaterThanOrEqual(8);
  });

  it("every one names appointments_practitioner_same_studio_fk", () => {
    const offenders = embeds.filter(
      (e) => !e.select.includes(`practitioners!${ASSIGNMENT_FK}`),
    );
    expect(
      offenders.map((o) => `${o.file}: ${o.select.slice(0, 120)}`),
      "a bare `practitioners(...)` embed on an appointments query raises PGRST201 " +
        "since 0174 added three attribution FKs. Name the constraint: " +
        `practitioners!${ASSIGNMENT_FK}(...)`,
    ).toEqual([]);
  });

  it("the named FK is the ASSIGNMENT one, not an attribution column", () => {
    for (const e of embeds) {
      for (const wrong of [
        "appointments_created_by_practitioner_same_studio_fk",
        "appointments_cancelled_by_practitioner_same_studio_fk",
        "appointments_outside_availability_authorizer_same_studio_fk",
      ]) {
        expect(
          e.select.includes(wrong),
          `${e.file} embeds the practitioner through ${wrong}, which is the ` +
            "ATTRIBUTION FK, not the assigned practitioner",
        ).toBe(false);
      }
    }
  });
});
