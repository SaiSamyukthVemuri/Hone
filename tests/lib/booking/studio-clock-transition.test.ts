import { expect, it, vi } from "vitest";
import { studioClockTable } from "@/lib/booking/studio-clock-table";
import * as server from "@/lib/booking/tz";
import { actAsBrowser, actAsServer } from "@/tests/helpers/browser-clock";

const clockOptions = { hour: "2-digit", minute: "2-digit", hour12: false } as const;

it("keeps midnight on the studio day even when Intl uses 24:00", () => {
  const native = Intl.DateTimeFormat;
  try {
    Intl.DateTimeFormat = new Proxy(native, {
      construct(target, [locale, options]) {
        return new target(locale, options?.hour12 === false
          ? { ...options, hour12: undefined, hourCycle: "h24" }
          : options);
      },
    });
    const timeZone = "Asia/Kathmandu";
    const midnight = new Date("2024-03-09T18:15:00Z");
    expect(new Intl.DateTimeFormat("en-CA", { ...clockOptions, timeZone }).format(midnight)).toBe("24:00");
    expect(server.localTimeString(midnight, timeZone)).toBe("00:00");
    expect(server.utcInstantFromLocal("2024-03-10", "00:00", timeZone)).toEqual(midnight);
  } finally {
    Intl.DateTimeFormat = native;
  }
});

const zone = "America/St_Johns";
const day = "2024-03-10";

function checkTransition(tz: typeof server) {
  for (const [time, utc] of [["01:59", "05:29"], ["03:00", "05:30"]]) {
    const at = new Date(`${day}T${utc}:00Z`);
    expect(tz.localDateString(at, zone)).toBe(day);
    expect(tz.localTimeString(at, zone)).toBe(time);
    expect(tz.utcInstantFromLocal(day, time, zone)).toEqual(at);
  }
}

it("round-trips both sides of the spring clock change in a half-hour zone", () => checkTransition(server));

it("uses the studio clock at the exact transition minute in a browser with stale rules", async () => {
  const midnight = new Date("2024-03-10T03:30:00Z");
  const clock = studioClockTable(zone, midnight);
  if (!clock) throw new Error("Missing studio clock");
  vi.resetModules();
  const { adoptStudioClock } = await import("@/lib/booking/studio-clock");
  const browser = await import("@/lib/booking/tz");
  try {
    vi.stubGlobal("window", {});
    actAsBrowser(zone, "America/Panama");
    expect(new Intl.DateTimeFormat("en-CA", { ...clockOptions, timeZone: zone }).format(midnight)).toBe("22:30");
    adoptStudioClock(clock);
    checkTransition(browser);
  } finally {
    actAsServer();
    vi.unstubAllGlobals();
  }
});
