// @vitest-environment jsdom
import { expect, it } from "vitest";
import { adoptStudioClock } from "@/lib/booking/studio-clock";
import { formatInZone, zoneLabel, type ZonedFormat } from "@/lib/booking/tz";
import { isUsableTimeZone } from "@/lib/desk/time";

const at = new Date("2027-01-01T02:00:00Z");

it("uses the current options, locale and explicit zone for each label", () => {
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
});

it("checks each instant against the latest studio clock, including when browser rules disagree", () => {
  const timeZone = "America/Halifax";
  const options = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
  const until = at.getTime() + 3_600_000;
  const label = (when: Date) => formatInZone(when, timeZone, "en-CA", options);
  const nativeName = zoneLabel(at, timeZone);
  expect(label(at)).toBe("22:00");
  adoptStudioClock({ timeZone, until, offsets: [[at.getTime(), -210]] });
  expect(label(at)).toBe("22:30");
  expect(zoneLabel(at, timeZone)).toBe("GMT-3:30");
  expect(label(new Date(until))).toBe("23:00");
  adoptStudioClock({ timeZone, until, offsets: [[at.getTime(), -240]] });
  expect(label(at)).toBe("22:00");
  expect(zoneLabel(at, timeZone)).toBe(nativeName);
});

it("respects a replaced Intl implementation and a new default locale on the next turn", async () => {
  const Native = Intl.DateTimeFormat;
  const month = () => formatInZone(at, "UTC", undefined, { month: "long" });
  const original = month();
  expect(isUsableTimeZone("UTC")).toBe(true);
  let locale = "fr-FR";
  let constructed = 0;
  try {
    Intl.DateTimeFormat = new Proxy(Native, {
      construct(target, [requested, options]) {
        if (requested === "en-US") throw new RangeError();
        constructed++;
        return new target(requested ?? locale, options);
      },
    });
    expect(month()).toBe("janvier");
    expect(month()).toBe("janvier");
    expect(constructed).toBe(1);
    expect(isUsableTimeZone("UTC")).toBe(false);
    await Promise.resolve();
    locale = "en-US";
    expect(month()).toBe("January");
  } finally {
    Intl.DateTimeFormat = Native;
  }
  expect(month()).toBe(original);
  expect(isUsableTimeZone("UTC")).toBe(true);
  expect(isUsableTimeZone("Not/AZone")).toBe(false);
  expect(() => formatInZone(at, "Not/AZone", "en-US", {})).toThrow(RangeError);
});
