import { describe, expect, it } from "vitest";
import { safeNameInText } from "@/lib/sms/name-in-text";

const PHONES = [
  "4165550199", "+1 (416) 555-0199", "416.555.0199", "416_555_0199", "416/555/0199", "416:555:0199", "416 www 555 www 0199", "416,555,0199",
  "416+555+0199", "416!555!0199", "416|555|0199", "416&555&0199", "416'555’0199", "4 1 6 5 5 5 0 1 9 9", "416\u{200b}555\u{200b}0199", "416\u{2013}555\u{2013}0199",
  "４１６５５５０１９９", "٤١٦٥٥٥٠١٩٩",
];
const digits = (name: string | null) => (name ?? "").replace(/\P{Nd}/gu, "");

describe("a studio's name in a text", () => {
  it.each(PHONES)("%s: no phone number is left, and the words are", (phone) => {
    const name = safeNameInText(`Rose ${phone} Studio`);
    expect(digits(name)).toBe("");
    expect(name).toMatch(/^Rose .*Studio$/);
    expect(safeNameInText(phone), "nothing else in the name").toBeNull();
  });
  it.each(["Rose https://example.test/x", "Rose www.example.test", "Rose example.test", "Rose example。test", "Rose HTTPS://EXAMPLE.TEST"])("%s: no link", (raw) => {
    expect(safeNameInText(raw)).not.toMatch(/https?:|www\.|[.。]\p{L}/iu);
  });
  it("no line break, hidden or control character, and no more than the length a name may have", () => {
    expect(safeNameInText("Rose\r\nReply YES\u{7} \u{202e}studio")).toBe("Rose Reply YES studio");
    expect([...safeNameInText("a".repeat(500))!].length).toBeLessThan(100);
  });
  it.each(["Studio 24", "Électrolyse Zoé & Co.", "St. John's Skin (Main St.)", "Studio 360, Suite 12"])("an ordinary name stays as it is: %s", (raw) => {
    expect(safeNameInText(raw)).toBe(raw);
  });
});
