import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  LOOKALIKES,
  RESERVED_STUDIO_NAME_RE,
  RESERVED_STUDIO_SLUGS,
  RESERVED_STUDIO_SLUG_PREFIX,
  STUDIO_SLUG_RE,
  isReservedStudioName,
  isReservedStudioSlug,
} from "@/lib/studios/reserved-identity";
import { parseNewStudioInput } from "@/lib/studios/new-studio";
// @ts-expect-error - .mjs utility ships without type declarations
import { defaultIgnorableSqlClass } from "../../../scripts/default-ignorable-sql-class.mjs";

// AUD1878-04: a self-serve buyer must not be able to give their studio a booking link or a name that reads as
// Hone's own. The app refuses through lib/studios/reserved-identity.ts; migration 0436 refuses the same values
// for a direct Data API write. This file pins the two copies together and pins the rules themselves.

const migration = readdirSync("supabase/migrations").find((f) => f.startsWith("0436_"));
const SQL = migration ? readFileSync(`supabase/migrations/${migration}`, "utf8") : "";

function between(begin: string, end: string): string {
  const a = SQL.indexOf(begin);
  const b = SQL.indexOf(end, a + 1);
  if (a < 0 || b < 0) throw new Error(`markers ${begin} / ${end} not found in 0436`);
  return SQL.slice(a + begin.length, b);
}

describe("the reserved slug list agrees with migration 0436", () => {
  it("lists exactly the same reserved words, in the same order", () => {
    const sqlWords = [...between("-- reserved-slugs:begin", "-- reserved-slugs:end").matchAll(/'([^']*)'/g)].map((m) => m[1]);
    expect(sqlWords).toEqual([...RESERVED_STUDIO_SLUGS]);
  });

  it("refuses the same brand prefix", () => {
    const body = between("-- reserved-slugs:end", "$$;");
    expect(body).toContain(`like '${RESERVED_STUDIO_SLUG_PREFIX}%'`);
  });

  it("enforces the same slug shape", () => {
    expect(SQL).toContain(`'${STUDIO_SLUG_RE.source}'`);
  });

  it("strips exactly the Unicode Default_Ignorable code points, rebuilt from the property now", () => {
    const ranges: Array<[number, number]> = [];
    let start = -1;
    for (let cp = 0; cp <= 0x110000; cp += 1) {
      const hit = cp < 0x110000 && /\p{Default_Ignorable_Code_Point}/u.test(String.fromCodePoint(cp));
      if (hit && start < 0) start = cp;
      if (!hit && start >= 0) {
        ranges.push([start, cp - 1]);
        start = -1;
      }
    }
    const esc = (cp: number) =>
      cp > 0xffff ? `\\U${cp.toString(16).toUpperCase().padStart(8, "0")}` : `\\u${cp.toString(16).toUpperCase().padStart(4, "0")}`;
    const rebuilt = ranges.map(([a, b]) => (a === b ? esc(a) : `${esc(a)}-${esc(b)}`)).join("");
    const m = /regexp_replace\(p_name, '\[([^\]]+)\]', '', 'g'\)/.exec(SQL);
    expect(m, "0436 strips one character class from the name").not.toBeNull();
    expect(m![1]).toBe(rebuilt);
    expect(defaultIgnorableSqlClass()).toBe(rebuilt);
  });

  it("refuses Hone with ANY Default_Ignorable code point inside the word", () => {
    const missed: string[] = [];
    for (let cp = 0; cp < 0x110000; cp += 1) {
      const c = String.fromCodePoint(cp);
      if (!/\p{Default_Ignorable_Code_Point}/u.test(c)) continue;
      if (!isReservedStudioName(`Ho${c}ne Support`)) missed.push(cp.toString(16));
    }
    expect(missed).toEqual([]);
  });

  it("judges the folded name with the same final pattern and leading strip as the app", () => {
    const body = between("create function public.hone_studio_name_is_reserved(", "$$;");
    expect(body).toContain("s := regexp_replace(s, '^[^a-z0-9]+', '');");
    const sqlPattern = /return s ~ '([^']+)';/.exec(body)?.[1];
    expect(sqlPattern).toBe("^hone([^a-z0-9]|$)");
    const sqlRe = new RegExp(sqlPattern!);
    for (const folded of ["hone", "hone studio", "hone-x", "hone.", "honest", "hone1", "honey", "xhone", ""]) {
      expect(sqlRe.test(folded), folded).toBe(RESERVED_STUDIO_NAME_RE.test(folded));
    }
  });

  it("folds the same lookalike letters as the app, in both directions", () => {
    const m = /translate\(s, '([^']+)', '([^']+)'\)/.exec(SQL);
    expect(m).not.toBeNull();
    const [from, to] = [[...m![1]], [...m![2]]];
    expect(from).toHaveLength(to.length);
    const sqlMap = Object.fromEntries(from.map((c, i) => [c, to[i]]));
    expect(sqlMap).toEqual({ ...LOOKALIKES });
    expect(LOOKALIKES["\u03B7"]).toBe("n");
    expect(LOOKALIKES["\u0397"]).toBe("h");
  });
});

describe("the reserved slug list", () => {
  it("is sorted, lowercase, unique and every word is a valid slug", () => {
    expect([...RESERVED_STUDIO_SLUGS]).toEqual([...RESERVED_STUDIO_SLUGS].sort());
    expect(new Set(RESERVED_STUDIO_SLUGS).size).toBe(RESERVED_STUDIO_SLUGS.length);
    for (const w of RESERVED_STUDIO_SLUGS) expect(STUDIO_SLUG_RE.test(w), w).toBe(true);
  });

  it.each(["hone", "support", "help", "security", "official", "billing", "admin", "api", "www"])(
    "reserves the brand word %s",
    (w) => expect(isReservedStudioSlug(w)).toBe(true),
  );

  it.each(["hone-support", "hone-billing", "hone-x"])("reserves the Hone prefix: %s", (s) =>
    expect(isReservedStudioSlug(s)).toBe(true),
  );

  it.each(["honest-physio", "willow-studio", "studio-hone", "supportive-care"])("leaves %s free", (s) =>
    expect(isReservedStudioSlug(s)).toBe(false),
  );

  it("accepts the self-serve starter slug shape studio-<uuid>", () => {
    expect(STUDIO_SLUG_RE.test("studio-0b6f7c1e-3a7d-4a51-9e43-6c2f8d1b9a00")).toBe(true);
  });
});

describe("the reserved studio name rule", () => {
  it.each([
    "Hone",
    "hone",
    " Hone Support",
    "HONE - Billing",
    "Hone's Team",
    "Hone.",
    "\u2605 Hone Official",
    "\uFF28\uFF4F\uFF4E\uFF45 Support", // fullwidth
    "\u041D\u043En\u0435 Support", // Cyrillic H, o and e
    "H\u200Bone Security", // zero-width space
    "\u0397\u039F\u039D\u0395", // Greek capitals
    "H\u200Eone Support", // left-to-right mark
    "H\u202Eone Support", // right-to-left override
    "H\u2066one\u2069 Support", // bidi isolate
    "H\u2061one Support", // function application
    "H\u2064one Support", // invisible plus
    "H\u034Fone Support", // combining grapheme joiner
    "H\uFE0Fone Support", // variation selector 16
    "H\u{E0100}one Support", // supplementary variation selector
    "H\u180Eone Support", // Mongolian vowel separator
    "\u04BBone Support", // Cyrillic shha
    "\u04BAone Support", // Cyrillic capital shha
    "Ho\u03B7e Support", // Greek small eta, drawn like n
  ])("refuses %j", (name) => expect(isReservedStudioName(name)).toBe(true));

  it.each(["Honest Physio", "Honey Laser", "Studio Hone", "Phone Spa", "Hone2Fit", "Willow", "H\u00F6ne Studio"])("allows %j", (name) =>
    expect(isReservedStudioName(name)).toBe(false),
  );
});

describe("admin new-studio parsing uses the shared rules", () => {
  const VALID = {
    name: "Willow Studio",
    slug: "willow",
    ownerDisplayName: "Laura",
    ownerEmail: "laura@example.test",
    timezone: "America/Toronto",
  };

  it.each(["hone", "support", "billing", "hone-help", "www"])("refuses the reserved slug %s", (slug) => {
    const r = parseNewStudioInput({ ...VALID, slug });
    expect(!r.ok && r.error).toMatch(/reserved/i);
  });

  it("refuses a name that starts with Hone", () => {
    const r = parseNewStudioInput({ ...VALID, name: "Hone Support" });
    expect(!r.ok && r.error).toMatch(/can't start with Hone/i);
  });

  it("CONTROL: an ordinary studio is accepted", () => {
    expect(parseNewStudioInput(VALID).ok).toBe(true);
  });
});
