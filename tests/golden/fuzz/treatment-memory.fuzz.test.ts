// Golden path: treatment-memory (chart a visit, complete it, see the memory next time). Fuzzes the pure boundaries a charting save crosses.
//
// Boundaries covered:
//   * validateTreatmentArea (lib/sessions/area-validation.ts): > 60 chars after trim is refused; a canonical area in any casing comes back in
//     canonical casing; non-canonical text is refused unless the practitioner chose "Other", and custom text is stored verbatim (trimmed only).
//   * normalizeChips (lib/observation-chips.ts): whatever is posted or stored, the result is a deduplicated subset of the canonical chips.
//   * isCanonicalRetryKey (lib/machines/retry-key.ts): the save's retry key is used verbatim for lookup and write, so any whitespace or non-ASCII
//     character must be refused rather than trimmed.
//
// NOT covered:
//   * validateReadings / outside() in app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts are module-private in a "use server" file, so
//     the reading-range boundary cannot be imported without an app change. Testing a copy would only test the copy.
//   * The next-visit note has no length cap (audit-2026-12-07, treatment-memory "Fuzz"); there is nothing to assert against.
import { describe, expect, it } from "vitest";
import { TREATMENT_AREA_MAX, isCanonicalTreatmentArea, validateTreatmentArea } from "@/lib/sessions/area-validation";
import { AREAS, OTHER_AREA } from "@/lib/constants";
import { OBSERVATION_CHIPS, OBSERVATION_CHIP_ALIASES, normalizeChips, resolveDisplayChips } from "@/lib/observation-chips";
import { isCanonicalRetryKey } from "@/lib/machines/retry-key";
import { CORPUS, NON_STRINGS, UNICODE, counterexample, hostileVariants, rng, show } from "./corpus";


describe("treatment-memory fuzz: treatment area", () => {
  const canonicalByLower = new Map(AREAS.map((a) => [a.toLowerCase(), a]));
  const inputs = () => {
    const r = rng(0x7e1);
    const out = hostileVariants([...AREAS], 8, 0x7e1);
    for (let i = 0; i < 300; i++) out.push(r.string(r.int(90)));
    out.push("x".repeat(TREATMENT_AREA_MAX), "x".repeat(TREATMENT_AREA_MAX + 1), ` ${"y".repeat(TREATMENT_AREA_MAX)} `);
    return out;
  };

  // The whole contract, as one predicate over (input, areaIsCustom).
  const honoured = (fn: typeof validateTreatmentArea) => ([raw, custom]: [string, boolean]) => {
    const out = fn(raw, custom);
    const t = raw.trim();
    if (t.length === 0) return out.ok && out.value === null;
    if (t.length > TREATMENT_AREA_MAX) return !out.ok;
    const canon = canonicalByLower.get(t.toLowerCase());
    if (canon) return out.ok && out.value === canon;
    return custom ? out.ok && out.value === t && out.custom : !out.ok;
  };
  const pairs = () => inputs().flatMap((s) => [[s, false], [s, true]] as Array<[string, boolean]>);

  it("refuses over-long and unrecognised areas, and stores custom text verbatim", () => {
    const bad = counterexample(pairs(), honoured(validateTreatmentArea));
    expect(bad, show(bad)).toBeUndefined();
  });

  it("valid areas pass, normalised to canonical casing", () => {
    for (const a of AREAS) {
      expect(validateTreatmentArea(a, false)).toEqual({ ok: true, value: a, custom: a === OTHER_AREA });
      expect(validateTreatmentArea(`  ${a.toUpperCase()} `, false)).toEqual({ ok: true, value: a, custom: a === OTHER_AREA });
      expect(isCanonicalTreatmentArea(a.toLowerCase())).toBe(true);
    }
    expect(validateTreatmentArea("Left inner wrist", true)).toEqual({ ok: true, value: "Left inner wrist", custom: true });
  });

  it("non-vacuity: a copy without the length cap is caught", () => {
    const uncapped: typeof validateTreatmentArea = (raw, custom) => validateTreatmentArea(raw, custom, Number.MAX_SAFE_INTEGER);
    expect(counterexample(pairs(), honoured(uncapped))).toBeDefined();
  });
});

describe("treatment-memory fuzz: observation chips", () => {
  const canonical = new Set(OBSERVATION_CHIPS);

  it("keeps only canonical chips, deduplicated, whatever is posted", () => {
    const r = rng(0x7e2);
    const pool: unknown[] = [...hostileVariants([...OBSERVATION_CHIPS], 4, 0x7e2), "constructor", " __proto__ ", "toString", "hasOwnProperty", ...NON_STRINGS];
    const arrays: unknown[] = [...NON_STRINGS, ...CORPUS];
    for (let i = 0; i < 300; i++) arrays.push(Array.from({ length: r.int(12) }, () => r.pick(pool)));
    const bad = counterexample(arrays, (v) => {
      const out = normalizeChips(v);
      return Array.isArray(out) && out.every((c) => canonical.has(c)) && new Set(out).size === out.length;
    });
    expect(bad, show(bad)).toBeUndefined();
  });

  it("an inherited Object key is not a chip and never throws, in chips or in a legacy comment", () => {
    for (const k of ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty", "Constructor "]) {
      expect(normalizeChips([k])).toEqual([]);
      const shown = resolveDisplayChips([], `slight redness, ${k}`);
      expect(shown.chips).toEqual([]);
      expect(shown.note.toLowerCase()).toContain(k.trim().toLowerCase());
    }
  });

  it("valid chips and their aliases pass, in canonical form", () => {
    expect(normalizeChips([...OBSERVATION_CHIPS])).toEqual([...OBSERVATION_CHIPS]);
    for (const c of OBSERVATION_CHIPS) expect(normalizeChips([` ${c.toUpperCase()} `, c])).toEqual([c]);
    for (const [alias, target] of Object.entries(OBSERVATION_CHIP_ALIASES)) expect(normalizeChips([alias])).toEqual([target]);
  });
});

describe("treatment-memory fuzz: retry key", () => {
  const holds = (fn: (v: unknown) => boolean) => (v: unknown) => {
    const accepted = fn(v);
    if (!accepted) return true;
    // Accepted means: already canonical, so trimming or normalising it is a no-op.
    return typeof v === "string" && v === v.trim() && /^[\x21-\x7e]+$/.test(v) && v.length >= 8 && v.length <= 128;
  };

  it("refuses whitespace, non-ASCII and out-of-range lengths anywhere in the key", () => {
    const uuid = "3f1c2b9e-6a1d-4f0e-9c55-2d7c0b1a8e44";
    const r = rng(0x7e3);
    const inputs: unknown[] = [...hostileVariants([uuid], 60, 0x7e3), ...NON_STRINGS, "a".repeat(129), "abcdefg"];
    for (const u of UNICODE) inputs.push(`${uuid}${u}`, `${u}${uuid}`);
    for (const ws of [" ", "\t", "\n", " ", " ", "　", "﻿"]) inputs.push(`${ws}${uuid}`, `${uuid}${ws}`, uuid.replace("-", ws));
    for (let i = 0; i < 300; i++) inputs.push(r.string(r.int(140)));
    const bad = counterexample(inputs, holds(isCanonicalRetryKey));
    expect(bad, show(bad)).toBeUndefined();
  });

  it("every key the app mints passes unchanged", () => {
    for (let i = 0; i < 200; i++) expect(isCanonicalRetryKey(crypto.randomUUID())).toBe(true);
    expect(isCanonicalRetryKey("a".repeat(128))).toBe(true);
    expect(isCanonicalRetryKey("A1_b-c2d")).toBe(true);
  });

  it("non-vacuity: a copy that trims first is caught", () => {
    const trimming = (v: unknown) => typeof v === "string" && isCanonicalRetryKey(v.trim());
    expect(counterexample([" 3f1c2b9e-6a1d-4f0e-9c55-2d7c0b1a8e44", "\t12345678"], holds(trimming))).toBeDefined();
  });
});
