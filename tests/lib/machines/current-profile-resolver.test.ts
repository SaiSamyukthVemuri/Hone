import { readdirSync, readFileSync } from "node:fs";
import nodePath from "node:path";

import { describe, expect, it } from "vitest";

import {
  activeProfiles,
  currentProfile,
  type MachineProfile,
} from "@/lib/machines/profile-contract";

const profile = (
  profileId: string,
  version: number,
  availability: MachineProfile["availability"],
): MachineProfile =>
  ({
    profileId,
    version,
    family: "Fixture",
    manufacturer: "Fixture",
    model: `${profileId}@${version}`,
    availability,
    availabilityReason: "fixture",
    verification: "manufacturer-documented",
    frequency: { kind: "unverified", note: "fixture" },
    modes: [],
    evidence: [],
    openQuestions: [],
  }) as unknown as MachineProfile;

describe("currentProfile resolves the HIGHEST version", () => {
  it("picks v2 when v1 is listed FIRST", () => {
    const out = currentProfile(
      [profile("p", 1, "active"), profile("p", 2, "active")],
      "p",
    );
    expect(out?.version, "the first match was returned, not the current one").toBe(2);
  });

  it("and picks v2 when v2 is listed first, so order cannot flatter it", () => {
    const out = currentProfile(
      [profile("p", 2, "active"), profile("p", 1, "active")],
      "p",
    );
    expect(out?.version).toBe(2);
  });

  it("resolves a BLOCKED profile too, which is the whole reason it is separate", () => {
    const out = currentProfile(
      [profile("p", 1, "blocked"), profile("p", 2, "blocked")],
      "p",
    );
    expect(out?.version).toBe(2);
    expect(out?.availability).toBe("blocked");
  });

  it("resolves a LEGACY-ONLY profile too", () => {
    const out = currentProfile([profile("p", 3, "legacy-only")], "p");
    expect(out?.version).toBe(3);
  });

  it("returns undefined for an id it does not hold", () => {
    expect(currentProfile([profile("p", 1, "active")], "other")).toBeUndefined();
  });

  it("keeps profiles apart", () => {
    const out = currentProfile(
      [profile("a", 5, "active"), profile("b", 2, "active")],
      "b",
    );
    expect(out?.version).toBe(2);
  });
});

describe("activeProfiles still means current AND active", () => {
  it("offers the current version when it is active", () => {
    const out = activeProfiles([
      profile("p", 1, "active"),
      profile("p", 2, "active"),
    ]);
    expect(out.map((p) => p.version)).toEqual([2]);
  });

  it("offers NOTHING when the current version is blocked, even if v1 was active", () => {
    const out = activeProfiles([
      profile("p", 1, "active"),
      profile("p", 2, "blocked"),
    ]);
    expect(
      out,
      "a blocked current version fell back to an active older one",
    ).toEqual([]);
  });
});

describe("and EVERY site uses it, so they cannot diverge again", () => {
  const read = (rel: string) =>
    readFileSync(nodePath.resolve(__dirname, "../../..", rel), "utf8");

  const FIRST_MATCH =
    /\.find\(\s*\((\w+)\)\s*=>\s*\1\.profileId\s*===\s*([^)]*?)\s*,?\s*\)/g;

  const stripComments = (src: string) =>
    src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");

  const offenders = (src: string): string[] => {
    const out: string[] = [];
    for (const m of stripComments(src).matchAll(FIRST_MATCH)) {
      if (!/\.version === /.test(m[2]!)) out.push(m[0]!);
    }
    return out;
  };

  const walk = (rel: string): string[] => {
    const abs = nodePath.resolve(__dirname, "../../..", rel);
    const out: string[] = [];
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const next = `${rel}/${e.name}`;
      if (e.isDirectory()) out.push(...walk(next));
      else if (/\.tsx?$/.test(e.name)) out.push(next);
    }
    return out;
  };

  const SITES = [
    "components/machines/machine-recorded-setups.tsx",
    "components/machines/machine-prior-setup.tsx",
    "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
    "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
  ];

  it("each resolves through the shared current or exact recorded-version resolver", () => {
    for (const rel of SITES) {
      expect(read(rel), `${rel} does not use the resolver`).toMatch(
        /(?:currentProfile|recordedProfile)\(/,
      );
    }
  });

  it("and none of them resolves a profile by its own find", () => {
    for (const rel of SITES) {
      expect(
        offenders(read(rel)),
        `${rel} resolves a profile with its own find, which takes the FIRST match`,
      ).toEqual([]);
    }
  });

  it("and NOTHING in app, lib or components does, which is what makes the list complete", () => {
    const found: string[] = [];
    for (const rel of [...walk("app"), ...walk("lib"), ...walk("components")]) {
      if (offenders(read(rel)).length > 0) found.push(rel);
    }
    expect(found, "a surface resolves a profile id by its own find").toEqual([]);
  });

  it("and the sweep can still SEE the banned form, so an empty result means absence", () => {
    expect(
      offenders("const x = list.find((q) => q.profileId === wanted);"),
      "the sweep no longer recognises the defect it exists to ban",
    ).toHaveLength(1);
    expect(
      offenders(
        "const x = cat().find(\n  (p) => p.profileId === input.profileId,\n);",
      ),
      "the sweep misses the multi-line form, which is how all four sites are written",
    ).toHaveLength(1);
    expect(
      offenders(
        "const x = list.find((p) => p.profileId === id && p.version === v);",
      ),
      "the sweep now flags an exact-version lookup, which is not this defect",
    ).toEqual([]);
    expect(
      offenders("// const x = list.find((p) => p.profileId === id);"),
      "the sweep reads commented-out code as live",
    ).toEqual([]);
    expect(
      walk("lib").length,
      "the tree walk returned nothing, so the sweep above was vacuous",
    ).toBeGreaterThan(50);
  });
});
