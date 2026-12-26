// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { adoptStudioClock } from "@/lib/booking/studio-clock";
import { formatInZone, type ZonedFormat } from "@/lib/booking/tz";
import { isUsableTimeZone } from "@/lib/desk/time";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const Native = Intl.DateTimeFormat;
const at = new Date("2027-01-01T02:00:00Z");
afterEach(() => { Intl.DateTimeFormat = Native; });

function shown(timeZone: string, format: "time" | "date" = "date", when = at) {
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(createElement(FormattedDateTime, { iso: when.toISOString(), format, timeZone })));
  const text = (host.textContent ?? "").replace(/\s+/g, " ");
  act(() => root.unmount());
  return text;
}

it("keeps the explicit zone and current options for general callers", () => {
  const options: ZonedFormat & { timeZone: string } = { month: "long", timeZone: "Asia/Tokyo" };
  expect(formatInZone(at, "UTC", "en-US", options)).toBe("January");
  expect(formatInZone(at, "America/Toronto", "en-US", options)).toBe("December");
  expect(formatInZone(at, "UTC", "fr-FR", options)).toBe("janvier");
  const extended = { ...options, toJSON: () => "same" };
  expect(formatInZone(at, "UTC", "en-US", extended)).toBe("January");
  expect(formatInZone(at, "America/Toronto", "en-US", extended)).toBe("December");
  options.month = "short";
  expect(formatInZone(at, "UTC", "en-US", options)).toBe("Jan");
  options.dateStyle = "long";
  expect(() => formatInZone(at, "UTC", "en-US", options)).toThrow(TypeError);
  expect(() => formatInZone(at, "Not/AZone", "en-US", {})).toThrow(RangeError);
});

it("checks transitions, expiry and changed server rules within a batch of labels", () => {
  let constructed = 0;
  Intl.DateTimeFormat = new Proxy(Native, {
    construct(target, args) {
      constructed++;
      return Reflect.construct(target, args);
    },
  });
  const timeZone = "America/Halifax";
  const start = at.getTime();
  const next = new Date(start + 3_600_000);
  const until = start + 7_200_000;
  const label = (when: Date) => shown(timeZone, "time", when);
  const nativeName = label(at);
  expect(nativeName).toMatch(/^10:00 PM /);
  adoptStudioClock({ timeZone, until, offsets: [[start, -210], [next.getTime(), -180]] });
  expect(label(at)).toBe("10:30 PM GMT-3:30");
  expect(label(next)).toBe("12:00 AM GMT-3");
  expect(label(new Date(until))).toMatch(/^12:00 AM /);
  adoptStudioClock({ timeZone, until, offsets: [[start, -240]] });
  expect(label(at)).toBe(nativeName);
  expect(constructed).toBeLessThanOrEqual(6);
});

it("only reuses the current zone and format until the next microtask", async () => {
  let locale = "fr-FR";
  let dates = 0;
  Intl.DateTimeFormat = new Proxy(Native, {
    construct(target, [requested, options]) {
      if (options?.month) dates++;
      return new target(requested ?? locale, options);
    },
  });
  const french = shown("UTC");
  expect(french).toMatch(/janv/);
  expect(shown("UTC")).toBe(french);
  expect(dates).toBe(1);
  expect(shown("America/Toronto")).toMatch(/déc/);
  expect(shown("UTC")).toBe(french);
  expect(dates).toBe(3);
  expect(shown("UTC", "time")).toMatch(/^0?2:00 /);
  expect(shown("UTC")).toBe(french);
  expect(dates).toBe(4);
  await Promise.resolve();
  locale = "en-US";
  expect(shown("UTC")).toBe("Jan 1, 2027");
});

it("revalidates after an Intl replacement, retries errors and leaves desk validation independent", () => {
  const original = shown("UTC");
  let reject = true;
  Intl.DateTimeFormat = new Proxy(Native, {
    construct(target, [requested, options]) {
      if (reject) throw new RangeError();
      return new target(requested ?? "fr-FR", options);
    },
  });
  expect(shown("UTC")).toBe(at.toLocaleString([], { month: "short", day: "numeric", year: "numeric" }));
  reject = false;
  expect(shown("UTC")).toMatch(/janv/);
  reject = true;
  expect(isUsableTimeZone("UTC")).toBe(false);
  expect(() => formatInZone(at, "UTC", undefined, { month: "short", day: "numeric", year: "numeric" })).toThrow(RangeError);
  Intl.DateTimeFormat = Native;
  expect(shown("UTC")).toBe(original);
});
