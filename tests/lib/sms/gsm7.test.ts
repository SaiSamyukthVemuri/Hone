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

describe("SMS part reservations for US and Canadian destinations", () => {
  it.each([
    ["A", 160, 1, 1], ["A", 161, 2, 2], ["A", 304, 2, 2],
    ["A", 305, 3, 2], ["A", 306, 3, 2], ["A", 307, 3, 3],
    ["A", 456, 3, 3], ["A", 457, 4, 3],
    ["ç", 70, 1, 1], ["ç", 71, 2, 2], ["ç", 132, 2, 2],
    ["ç", 133, 3, 2], ["ç", 134, 3, 2], ["ç", 135, 3, 3],
    ["ç", 198, 3, 3], ["ç", 199, 4, 3],
    ["€", 80, 1, 1], ["€", 81, 2, 2], ["€", 152, 2, 2], ["€", 153, 3, 3],
    ["😀", 35, 1, 1], ["😀", 36, 2, 2], ["😀", 66, 2, 2], ["😀", 67, 3, 3],
  ] as const)("reserves %s at length %i for each sender type", (character, length, tollFree, ordinary) => {
    const body = character.repeat(length);
    expect(smsParts(body, "toll_free")).toBe(tollFree);
    expect(smsParts(body, "standard")).toBe(ordinary);
    expect(smsParts(body)).toBe(ordinary);
  });

  it.each([
    ["a".repeat(151) + "^" + "b".repeat(151), "toll_free"],
    ["a".repeat(152) + "^" + "b".repeat(152), "standard"],
    ["a".repeat(65) + "😀" + "b".repeat(65), "toll_free"],
    ["a".repeat(66) + "😀" + "b".repeat(66), "standard"],
    ["a".repeat(65) + "e\u0301" + "b".repeat(65), "toll_free"],
  ] as const)("keeps an extension or a single grapheme together (case %#)", (body, route) => {
    expect(smsParts(body, route)).toBe(3);
  });
  it("counts a very long combined sequence at least by its full UTF-16 length", () => {
    expect(smsParts("e" + "\u0301".repeat(198), "toll_free")).toBeGreaterThanOrEqual(4);
  });
});
