import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CANON_COLUMNS,
  CANON_EXCLUDED,
  CANON_VERSION,
  canonNormalize,
  canonToInput,
  canonToken,
  planRetry,
  readingValueKey,
  type CanonInput,
  type CanonReplacement,
} from "@/lib/machines/multiplex-convert-canon";

const EL = { stageKey: null, fieldKey: "displayed_el", value: { kind: "value" as const, value: 12 } };
const BASE: CanonInput = {
  minutesPerformed: 20, probeOptionKey: "sterex-gold-two-piece-f3-short", probeLotNumber: "LOT-1", probeLotConfirmed: true, probeInventoryItemId: null,
  areas: [{ area: "Chin", laterality: "left" }], toleranceRating: 3, hairsTreated: 12, comments: "note", observationChips: ["Fine hair"], readings: [EL],
};

describe("canonNormalize: one spelling per stored value (what the create stores is what the canon says)", () => {
  // Each row: a form value and what the create's own normalizer stores for it. A retry compares through THIS, so a form that sends the left spelling matches a replacement that holds the right one.
  const clinicalVariants: Array<[string, CanonInput, Partial<CanonReplacement["shared"]>]> = [
    ["numbing notes empty with status used", { numbingStatus: "used", numbingNotes: "" }, { numbingStatus: "used", numbingNotes: null }],
    ["numbing notes whitespace with status used", { numbingStatus: "used", numbingNotes: "   " }, { numbingNotes: null }],
    ["numbing notes text with status used", { numbingStatus: "used", numbingNotes: " cream " }, { numbingNotes: "cream" }],
    ["numbing notes text with status none: discarded", { numbingStatus: "none", numbingNotes: "cream" }, { numbingStatus: "none", numbingNotes: null }],
    ["numbing notes text with status empty: discarded", { numbingStatus: "", numbingNotes: "cream" }, { numbingStatus: null, numbingNotes: null }],
    ["numbing status null and notes null", { numbingStatus: null, numbingNotes: null }, { numbingStatus: null, numbingNotes: null }],
    ["reaction type empty", { reactionType: "" }, { reactionType: null }],
    ["reaction notes whitespace", { reactionNotes: "  " }, { reactionNotes: null }],
    ["reaction notes text", { reactionNotes: " red " }, { reactionNotes: "red" }],
    ["caution note implies the flag", { cautionForNextSession: false, cautionNote: " hot " }, { cautionForNextSession: true, cautionNote: "hot" }],
    ["caution flag with no note", { cautionForNextSession: true, cautionNote: "" }, { cautionForNextSession: true, cautionNote: null }],
    ["tolerance null", { toleranceRating: null }, { toleranceRating: null }],
    ["lot whitespace clears the lot, the confirmation and the link", { probeLotNumber: "  ", probeLotConfirmed: true, probeInventoryItemId: "item-1" }, { probeLot: null, probeLotConfirmed: false, probeInventoryItemId: null }],
    ["lot text is trimmed", { probeLotNumber: " LOT-9 " }, { probeLot: "LOT-9" }],
    ["probe empty drops the link", { probeOptionKey: "", probeInventoryItemId: "item-1" }, { probeKey: null, probeInventoryItemId: null }],
    ["comments whitespace", { comments: "   " }, { comments: null }],
    ["chips reordered and duplicated", { observationChips: ["Fine hair", "Fine hair"] }, {}],
    ["minutes non-finite", { minutesPerformed: Number.NaN }, { minutesPerformed: null }],
  ];
  it.each(clinicalVariants)("%s", (_name, over, expected) => {
    const c = canonNormalize({ ...BASE, ...over });
    expect(c.shared).toMatchObject(expected);
  });
  it("areas: order and case of nothing matters; blank rows are dropped", () => {
    const a = canonNormalize({ ...BASE, areas: [{ area: "Chin", laterality: "left" }, { area: "Cheeks", laterality: "right" }, { area: " ", laterality: "left" }] });
    const b = canonNormalize({ ...BASE, areas: [{ area: "Cheeks", laterality: "right" }, { area: "Chin", laterality: "left" }] });
    expect(a).toEqual(b);
  });
  it("reading values: decimals by value, -0 is 0, text exactly as recorded (whitespace and unicode kept), a reason by its reason", () => {
    expect(readingValueKey({ kind: "value", value: 0.033 })).toBe("n:0.033");
    expect(readingValueKey({ kind: "value", value: 0.1 + 0.2 })).toBe(`n:${0.1 + 0.2}`);
    expect(readingValueKey({ kind: "value", value: -0 })).toBe("n:0");
    expect(readingValueKey({ kind: "value", value: 1.23456789012345678 })).toBe(readingValueKey({ kind: "value", value: 1.2345678901234568 }));
    expect(readingValueKey({ kind: "text", value: " Lt. 2  " })).toBe("t: Lt. 2  ");
    expect(readingValueKey({ kind: "text", value: "é" })).not.toBe(readingValueKey({ kind: "text", value: "é" }));
    expect(readingValueKey({ kind: "absent", reason: "not-recorded" })).toBe("a:not-recorded");
    const reasonOnly = canonNormalize({ ...BASE, readings: [{ stageKey: "s1", fieldKey: "f", value: { kind: "absent", reason: "not-recorded" } }] });
    expect(reasonOnly.readings).toEqual([["s1|f", "a:not-recorded"]]);
  });
  it("IDEMPOTENT: normalizing the canonical value changes nothing, for every variant", () => {
    for (const [, over] of clinicalVariants) {
      const once = canonNormalize({ ...BASE, ...over });
      expect(canonNormalize(canonToInput(once))).toEqual(once);
    }
    const odd = canonNormalize({ ...BASE, readings: [{ stageKey: null, fieldKey: "a", value: { kind: "text", value: " x " } }, { stageKey: "st", fieldKey: "b", value: { kind: "value", value: -0 } }] });
    expect(canonNormalize(canonToInput(odd))).toEqual(odd);
  });
  it("a LEGACY stored value the create would refuse still normalizes (never refuses forever)", () => {
    const c = canonNormalize({ ...BASE, reactionType: "not-in-the-list", numbingStatus: "mystery", toleranceRating: 9, numbingNotes: "" });
    expect(c.shared.reactionType).toBe("not-in-the-list");
    expect(c.shared.numbingStatus).toBe("mystery");
    expect(c.shared.numbingNotes).toBeNull();
    expect(canonNormalize(canonToInput(c))).toEqual(c);
  });
});

describe("the version token", () => {
  it("is prefixed with the canon version and is the digest of the canonical value", () => {
    const c = canonNormalize(BASE);
    expect(canonToken(c)).toMatch(new RegExp(`^${CANON_VERSION}:[0-9a-f]{32}$`));
    expect(canonToken(canonNormalize({ ...BASE, comments: " note " }))).toBe(canonToken(c));
    expect(canonToken(canonNormalize({ ...BASE, comments: "other" }))).not.toBe(canonToken(c));
  });
  it("a token of another canon version never matches", () => {
    const c = canonNormalize(BASE);
    expect(canonToken(c).replace(/^v2:/, "v1:")).not.toBe(canonToken(c));
  });
});

describe("planRetry: the two tables", () => {
  const T = canonNormalize(BASE);
  const tok = canonToken(T);
  const form = (over: CanonInput = {}) => canonNormalize({ ...BASE, ...over });
  const plan = (token: string | null | undefined, f: CanonReplacement, t: CanonReplacement = T) => planRetry({ submittedToken: token, tokenOfT: canonToken(t), canonT: t, canonForm: f });
  it("EQUAL finishes whatever the token (an answer lost after the write committed)", () => {
    expect(plan(undefined, form())).toEqual({ kind: "finish" });
    expect(plan(tok, form())).toEqual({ kind: "finish" });
    expect(plan("v2:stale", form())).toEqual({ kind: "finish" });
  });
  it("STALE token and a differing form: refused, no token handed back", () => {
    expect(plan("v2:stale", form({ comments: "x" }))).toEqual({ kind: "refuse", why: "changed_elsewhere", token: "none" });
    expect(plan("v2:stale", form({ readings: [] }))).toEqual({ kind: "refuse", why: "changed_elsewhere", token: "none" });
  });
  it("NO token and a differing form: refused with NO token (reload required), in every readings variant; never an overwrite", () => {
    const two = canonNormalize({ ...BASE, readings: [EL, { stageKey: null, fieldKey: "frequency", value: { kind: "value" as const, value: 1.85 } }] });
    for (const token of [undefined, null, ""]) {
      expect(plan(token, form({ comments: "x" }))).toEqual({ kind: "refuse", why: "changed_elsewhere", token: "none" });
      expect(plan(token, form({ readings: [] }))).toEqual({ kind: "refuse", why: "changed_elsewhere", token: "none" });
      expect(plan(token, form({ readings: [{ ...EL, value: { kind: "value" as const, value: 14 } }] }))).toEqual({ kind: "refuse", why: "changed_elsewhere", token: "none" });
      expect(plan(token, form(), two)).toEqual({ kind: "refuse", why: "changed_elsewhere", token: "none" });
    }
  });
  it("finish carries nothing to write: no token, no apply flags", () => {
    expect(plan(tok, form())).toStrictEqual({ kind: "finish" });
    expect(plan(undefined, form())).toStrictEqual({ kind: "finish" });
  });
  it("VALID token: a removed reading is refused and keeps the token; otherwise the diff is applied", () => {
    expect(plan(tok, form({ readings: [] }))).toEqual({ kind: "refuse", why: "readings_removed", token: "submitted" });
    const two = canonNormalize({ ...BASE, readings: [EL, { stageKey: null, fieldKey: "frequency", value: { kind: "value", value: 1.85 } }] });
    expect(plan(canonToken(two), form(), two)).toEqual({ kind: "refuse", why: "readings_removed", token: "submitted" });
    expect(plan(tok, form({ comments: "x" }))).toEqual({ kind: "apply", shared: true, readings: false });
    expect(plan(tok, form({ readings: [{ ...EL, value: { kind: "value", value: 14 } }] }))).toEqual({ kind: "apply", shared: false, readings: true });
    expect(plan(tok, form({ comments: "x", readings: [{ ...EL, value: { kind: "value", value: 14 } }] }))).toEqual({ kind: "apply", shared: true, readings: true });
    // A reading ADDED is an apply, not a removal.
    expect(plan(tok, form({ readings: [EL, { stageKey: null, fieldKey: "frequency", value: { kind: "value", value: 1.85 } }] }))).toEqual({ kind: "apply", shared: false, readings: true });
  });
  it("EVERY combination yields one outcome, and no refusal ever hands back a version the caller did not send", () => {
    const forms = [form(), form({ comments: "x" }), form({ readings: [] }), form({ readings: [{ ...EL, value: { kind: "value", value: 14 } }] })];
    for (const token of [undefined, null, tok, "v2:stale"]) {
      for (const f of forms) {
        const r = plan(token, f);
        if (r.kind === "refuse") expect(["none", "submitted"]).toContain(r.token);
        if (r.kind === "refuse" && r.token === "submitted") expect(token).toBe(tok);
        if (token === "v2:stale" && r.kind !== "finish") expect(r).toMatchObject({ kind: "refuse", token: "none" });
      }
    }
  });
});

describe("the closed world of columns", () => {
  const types = readFileSync("lib/types/database.ts", "utf8");
  const columnsOf = (name: string): string[] => {
    const m = types.match(new RegExp(`export type ${name} = \\{([\\s\\S]*?)\\n\\};?\\n`));
    if (!m) throw new Error(`type ${name} not found`);
    return [...m[1]!.matchAll(/^\s+(\w+)\??:/gm)].map((x) => x[1]!);
  };
  const tables: Array<[string, string]> = [["session_blocks", "SessionBlock"], ["session_block_areas", "SessionBlockArea"], ["electrolysis_entries", "ElectrolysisEntry"]];
  it.each(tables)("every %s column is compared by the canon or excluded with a reason", (table, typeName) => {
    const cols = columnsOf(typeName);
    expect(cols.length).toBeGreaterThan(5);
    const compared = Object.keys(CANON_COLUMNS[table] ?? {});
    const excluded = Object.keys(CANON_EXCLUDED[table] ?? {});
    expect(cols.filter((c) => !compared.includes(c) && !excluded.includes(c)), `unclassified ${table} columns: decide each in lib/machines/multiplex-convert-canon.ts`).toEqual([]);
    expect(compared.filter((c) => excluded.includes(c)), "a column is both compared and excluded").toEqual([]);
    expect([...compared, ...excluded].filter((c) => !cols.includes(c)), "a classified column that no longer exists").toEqual([]);
    for (const [col, why] of Object.entries(CANON_EXCLUDED[table] ?? {})) expect(why.length, `${table}.${col} needs a reason`).toBeGreaterThan(10);
  });
  it("every canon field is fed by a compared column, and every compared column names a real canon field", () => {
    const fields = Object.keys(canonNormalize(BASE).shared);
    const fed = new Set(Object.values(CANON_COLUMNS).flatMap((t) => Object.values(t)));
    expect(fields.filter((f) => !fed.has(f as never))).toEqual([]);
    expect([...fed].filter((f) => !fields.includes(f))).toEqual([]);
  });
});
