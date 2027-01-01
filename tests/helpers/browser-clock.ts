import { vi } from "vitest";

const NativeFormat = Intl.DateTimeFormat;
const ownZone = process.env.TZ;

let zone: { real: string; believed: string; device: string } | null = null;

function believe<T extends Intl.DateTimeFormatOptions | undefined>(options: T): T {
  return zone && options?.timeZone === zone.real ? { ...options, timeZone: zone.believed } : options;
}

// The clock is chosen when a formatter is used, not when it is made, so one that app code keeps for later follows the device in front of it.
function formatter(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const made = new Map<string | undefined, Intl.DateTimeFormat>([[options?.timeZone, new NativeFormat(locales, options)]]);
  if (!options?.timeZone) return made.get(undefined)!;
  const now = () => {
    const believed = believe(options);
    if (!made.has(believed.timeZone)) made.set(believed.timeZone, new NativeFormat(locales, believed));
    return made.get(believed.timeZone)!;
  };
  return new Proxy(made.get(options.timeZone)!, {
    get: (_target, key) => {
      const value = Reflect.get(now(), key, now());
      return typeof value === "function" ? value.bind(now()) : value;
    },
  });
}

Intl.DateTimeFormat = new Proxy(NativeFormat, {
  construct: (_target, [locales, options]) => formatter(locales, options),
  apply: (_target, _self, [locales, options]) => formatter(locales, options),
});
for (const name of ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"] as const) {
  const native = Date.prototype[name];
  Date.prototype[name] = function (this: Date, locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
    return native.call(this, locales, believe(options));
  };
}

function live(next: typeof zone) {
  zone = next;
  if (next) process.env.TZ = next.device;
  else if (ownZone === undefined) delete process.env.TZ;
  else process.env.TZ = ownZone;
}

/** From here on this process is a device, in the studio's zone unless said otherwise, whose time zone table gives the studio's zone the rules of `believed`. */
export function actAsBrowser(real: string, believed: string, device: string = believed) {
  live({ real, believed, device });
}

export function actAsServer() {
  live(null);
}

/** Runs server code with the server's own, current time zone table. */
export async function onServer<T>(work: () => Promise<T>): Promise<T> {
  const browser = zone;
  live(null);
  try {
    return await work();
  } finally {
    live(browser);
  }
}

/** Studios, a zone whose rules stand in for an out of date table, and the offset the law gives on each day (hours, after 3 AM). */
export const STUDIOS = [
  { tz: "America/Vancouver", outOfDate: "America/Los_Angeles", days: [["2027-01-15", -7], ["2027-07-15", -7], ["2027-03-14", -7], ["2027-11-07", -7]] },
  { tz: "America/Toronto", outOfDate: "America/Panama", days: [["2027-01-15", -5], ["2027-07-15", -4], ["2027-03-14", -4], ["2027-11-07", -5]] },
  { tz: "America/Chicago", outOfDate: "America/Regina", days: [["2027-01-15", -6], ["2027-07-15", -5], ["2027-03-14", -5], ["2027-11-07", -6]] },
  { tz: "America/Los_Angeles", outOfDate: "America/Phoenix", days: [["2027-01-15", -8], ["2027-07-15", -7], ["2027-03-14", -7], ["2027-11-07", -8]] },
] as const;

export const CASES = STUDIOS.flatMap(({ tz, outOfDate, days }) =>
  days.flatMap(([day, offset]) => [
    { tz, day, offset, browser: "out of date", believed: outOfDate as string },
    { tz, day, offset, browser: "current", believed: tz as string },
  ]),
);

/** The instant of a studio wall time, worked out by hand from the offset above. */
export function instant(day: string, time: string, offsetHours: number): string {
  return new Date(Date.parse(`${day}T${time}:00.000Z`) - offsetHours * 3_600_000).toISOString();
}

export function freezeNow(now = "2026-12-22T17:00:00.000Z") {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
}
