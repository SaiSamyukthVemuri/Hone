// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepUnsettled, readUnsettled, textMark } from "@/lib/billing/unsettled-submissions";

const VISIT = "22222222-2222-4222-8222-222222222222";
beforeEach(() => { window.sessionStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("an unsettled id survives a reload of the page, for its own visit only", async () => {
  keepUnsettled(VISIT, { "charge|paid_cash|4000|cad": "id-1" });
  vi.resetModules();
  const reloaded = await import("@/lib/billing/unsettled-submissions");
  expect(reloaded.readUnsettled(VISIT)).toEqual({ "charge|paid_cash|4000|cad": "id-1" });
  expect(reloaded.readUnsettled("another-visit")).toEqual({});
});

it("a settled visit leaves nothing in the browser", () => {
  keepUnsettled(VISIT, { a: "id-1" });
  keepUnsettled(VISIT, {});
  expect(window.sessionStorage).toHaveLength(0);
  expect(readUnsettled(VISIT)).toEqual({});
});

it("an id older than 12 hours is not used", () => {
  vi.useFakeTimers();
  keepUnsettled(VISIT, { a: "id-1" });
  vi.advanceTimersByTime(11 * 3600_000);
  expect(readUnsettled(VISIT)).toEqual({ a: "id-1" });
  vi.advanceTimersByTime(3600_000);
  expect(readUnsettled(VISIT)).toEqual({});
});

it("a browser that refuses storage still keeps the id while the page is open", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("QuotaExceededError"); });
  keepUnsettled(VISIT, { a: "id-1" });
  expect(readUnsettled(VISIT)).toEqual({ a: "id-1" });
  vi.restoreAllMocks();
  keepUnsettled(VISIT, {});
  expect(readUnsettled(VISIT)).toEqual({});
});

it.each(["{", "null", "[]", '{"at":"x","subs":{}}', '{"at":1}'])("unreadable content (%s) is no id", (raw) => {
  keepUnsettled(VISIT, { a: "id-1" });
  window.sessionStorage.setItem(window.sessionStorage.key(0)!, raw);
  expect(readUnsettled(VISIT)).toEqual({});
});

it("two reasons get two marks, and the mark does not contain the text", () => {
  expect(textMark("Treatment stopped early")).not.toBe(textMark("Treatment stopped late!"));
  expect(textMark("Treatment stopped early")).toBe(textMark("Treatment stopped early"));
  expect(textMark("Treatment stopped early")).not.toMatch(/treatment/i);
});
