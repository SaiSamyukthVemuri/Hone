import { describe, expect, it } from "vitest";
import { GSM7_BASIC, GSM7_EXTENSION, GSM7_SEGMENT_UNITS, gsm7CharUnits, gsm7Units, smsParts } from "@/lib/sms/gsm7";
describe("the GSM-7 alphabet", () => {
  it("has the standard's sizes, with no duplicates and no overlap", () => {
    const basic = [...GSM7_BASIC];
    const ext = [...GSM7_EXTENSION];
    expect(basic).toHaveLength(127);
    expect(new Set(basic).size).toBe(127);
    expect(ext).toHaveLength(10);
    expect(ext.filter((c) => basic.includes(c))).toEqual([]);
    expect(GSM7_SEGMENT_UNITS).toBe(160);
  });
  it("counts one unit for the basic set, two for the extension table, and refuses the rest", () => {
    for (const c of ["A", "z", "0", " ", "É", "é", "è", "Ø", "Ñ", "ß", "Δ", "£", "¤", "§", "¿", "à"]) {
      expect(gsm7CharUnits(c), c).toBe(1);
    }
    for (const c of ["[", "]", "{", "}", "|", "~", "^", "\\", "€"]) expect(gsm7CharUnits(c), c).toBe(2);
    for (const c of ["ç", "ê", "á", "ú", "’", "“", "–", "…", "✨", "美", "`"]) expect(gsm7CharUnits(c), c).toBeNull();
  });
  it("measures a text, and refuses it whole when any character is outside", () => {
    expect(gsm7Units("")).toBe(0);
    expect(gsm7Units("Élan [Spa] €5")).toBe(4 + 1 + 7 + 1 + 3);
    expect(gsm7Units("Façade")).toBeNull();
  });
  it.each([["", 1], ["a".repeat(160), 1], ["a".repeat(161), 2], ["a".repeat(306), 2], ["a".repeat(307), 3], ["ç".repeat(70), 1], ["ç".repeat(71), 2], ["ç".repeat(135), 3], ["😀".repeat(36), 2]])("counts the parts Twilio bills (case %#)", (text, parts) => {
    expect(smsParts(text)).toBe(parts);
  });
});
