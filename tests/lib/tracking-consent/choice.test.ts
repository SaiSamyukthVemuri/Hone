import { describe, expect, it } from "vitest";
import { CONSENT_COOKIE, CONSENT_DAYS, choiceFromCookies, encodeChoice, mayRun, parseChoice } from "@/lib/tracking-consent/choice";

const NOW = new Date("2026-12-25T13:00:00Z");
const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
const yes = encodeChoice(["analytics"], NOW);
const cookies = (value: string) => `sb-x=1; ${CONSENT_COOKIE}=${value}; other=2`;
const may = (value: string, over: { gpc?: boolean; now?: Date } = {}) => mayRun("analytics", { cookies: cookies(value), gpc: over.gpc ?? false, now: over.now ?? NOW });

describe("the one question: may optional tracking run", () => {
  it("is yes only after a yes", () => {
    expect(may(yes)).toBe(true);
    expect(may(encodeChoice([], NOW))).toBe(false);
    expect(mayRun("analytics", { cookies: "", gpc: false, now: NOW })).toBe(false);
    expect(mayRun("analytics", { cookies: null, gpc: false, now: NOW })).toBe(false);
  });
  it("a yes to analytics is not a yes to marketing, and the stored form can hold both", () => {
    expect(mayRun("marketing", { cookies: cookies(yes), gpc: false, now: NOW })).toBe(false);
    expect([...parseChoice(encodeChoice(["marketing", "analytics"], NOW), NOW)!].sort()).toEqual(["analytics", "marketing"]);
  });
  it("Global Privacy Control turns a stored yes into a no", () => {
    expect(may(yes, { gpc: true })).toBe(false);
  });
  it("ends after six months, also when the browser keeps the cookie longer", () => {
    expect(may(yes, { now: later(CONSENT_DAYS - 1) })).toBe(true);
    expect(may(yes, { now: later(CONSENT_DAYS) })).toBe(false);
    expect(may(yes, { now: later(-30) })).toBe(false);
  });
  it.each(["", "yes", "1", "1.x.analytics", `2.${yes.split(".")[1]}.analytics`, `${yes}-spying`, `${yes};`, "1.99999999.analytics", "%31.20812.analytics"])("an unreadable or older answer is no answer: %s", (value) => {
    expect(parseChoice(value, NOW)).toBeNull();
    if (!value.endsWith(";")) expect(may(value)).toBe(false);
  });
  it("two different cookies of the same name are no answer", () => {
    const no = encodeChoice([], NOW);
    expect(choiceFromCookies(`${CONSENT_COOKIE}=${yes}; ${CONSENT_COOKIE}=${no}`, NOW)).toBeNull();
    expect(choiceFromCookies(`x${CONSENT_COOKIE}=${yes}`, NOW)).toBeNull();
  });
});
