import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  decideReminderSend,
  planReminderSend,
  smsReminderScanWindowIso,
  wallClockToInstant,
} from "@/lib/sms/reminder-quiet-hours";

const MIN = 60_000;
const HOUR = 60 * MIN;
const ZONES = ["America/Toronto", "Pacific/Auckland", "Asia/Kolkata"] as const;

function local(ms: number, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}
const minuteOfDay = (ms: number, tz: string) => {
  const [h, m] = local(ms, tz).slice(11).split(":").map(Number);
  return h * 60 + m;
};
const allowed = (ms: number, tz: string) => minuteOfDay(ms, tz) >= 8 * 60 && minuteOfDay(ms, tz) < 21 * 60;

function offsetMinutes(ms: number, tz: string) {
  const [d, t] = local(ms, tz).split(" ");
  const [y, mo, da] = d.split("-").map(Number);
  const [h, mi] = t.split(":").map(Number);
  return Math.round((Date.UTC(y, mo - 1, da, h, mi) - Math.floor(ms / MIN) * MIN) / MIN);
}
function transitions(tz: string, year: number): Array<{ at: number; kind: "spring" | "fall" }> {
  const out: Array<{ at: number; kind: "spring" | "fall" }> = [];
  let prev = offsetMinutes(Date.UTC(year, 0, 1), tz);
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 15 * MIN) {
    const o = offsetMinutes(t, tz);
    if (o !== prev) out.push({ at: t, kind: o > prev ? "spring" : "fall" });
    prev = o;
  }
  return out;
}
function simulate(kind: "24h" | "2h", startsAtMs: number, tz: string | (() => string)) {
  const zone = typeof tz === "string" ? () => tz : tz;
  const sends: number[] = [];
  const skipLogs: number[] = [];
  const first = Math.floor((startsAtMs - 40 * HOUR) / (15 * MIN)) * 15 * MIN;
  for (let now = first; now <= startsAtMs; now += 15 * MIN) {
    if (sends.length) break;
    const d = decideReminderSend(kind, startsAtMs, zone(), now);
    if (d.action === "send") sends.push(now);
    if (d.action === "skip" && d.log) skipLogs.push(now);
  }
  return { sends, skipLogs };
}

describe("wall clock to instant, in the studio's zone", () => {
  it("resolves a normal time exactly, a missing spring time forward by the gap, and a repeated fall time to its first occurrence", () => {
    expect(wallClockToInstant({ year: 2026, month: 12, day: 14, hour: 8, minute: 30 }, "America/Toronto")).toEqual({ ms: Date.parse("2026-12-14T13:30:00Z"), resolution: "exact" });
    expect(wallClockToInstant({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, "America/Toronto")).toEqual({ ms: Date.parse("2026-03-08T07:30:00Z"), resolution: "gap" });
    expect(wallClockToInstant({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, "America/Toronto")).toEqual({ ms: Date.parse("2026-11-01T05:30:00Z"), resolution: "overlap" });
    expect(wallClockToInstant({ year: 2026, month: 12, day: 14, hour: 7, minute: 59 }, "Asia/Kolkata")).toEqual({ ms: Date.parse("2026-12-14T02:29:00Z"), resolution: "exact" });
    expect(wallClockToInstant({ year: 2026, month: 12, day: 14, hour: 8, minute: 0 }, "Pacific/Nowhere")).toBeNull();
  });
});

describe("the plan: nearest allowed time before the appointment, the same every time", () => {
  it("2h before 8:30 AM moves later to 8:00 AM; 2h before 7:30 AM moves back to 9 PM the evening before", () => {
    const a = planReminderSend("2h", Date.parse("2026-12-14T13:30:00Z"), "America/Toronto")!;
    expect([a.reason, local(a.plannedMs, "America/Toronto")]).toEqual(["moved_later", "2026-12-14 08:00"]);
    const b = planReminderSend("2h", Date.parse("2026-12-14T12:30:00Z"), "America/Toronto")!;
    expect([b.reason, local(b.plannedMs, "America/Toronto")]).toEqual(["moved_earlier", "2026-12-13 21:00"]);
    expect(planReminderSend("2h", Date.parse("2026-12-14T13:30:00Z"), "America/Toronto")).toEqual(a);
  });
  it("the 24h reminder is the same local clock time on the previous day", () => {
    const p = planReminderSend("24h", Date.parse("2026-12-15T15:00:00Z"), "America/Toronto")!;
    expect([p.reason, local(p.nominalMs, "America/Toronto")]).toEqual(["in_hours", "2026-12-14 10:00"]);
  });
  it.each(ZONES)("Kolkata-style half-hour boundaries hold in %s: 07:59 and 21:00 are quiet, 08:00 and 20:59 are not", (tz) => {
    for (const [hh, mm, ok] of [[7, 59, false], [8, 0, true], [20, 59, true], [21, 0, false]] as const) {
      const start = wallClockToInstant({ year: 2026, month: 12, day: 15, hour: hh, minute: mm }, tz)!.ms + 2 * HOUR;
      const p = planReminderSend("2h", start, tz)!;
      expect(p.reason === "in_hours", `${tz} ${hh}:${mm}`).toBe(ok);
    }
  });
});

describe("decisions over a sequence of 15-minute scans", () => {
  it.each(ZONES)("%s: every send lands inside 8 AM to 9 PM local and before the appointment, across a whole year of starts", (tz) => {
    const bad: string[] = [];
    for (let start = Date.parse("2026-01-01T00:00:00Z"); start < Date.parse("2027-01-01T00:00:00Z"); start += 97 * MIN) {
      for (const kind of ["24h", "2h"] as const) {
        const { sends, skipLogs } = simulate(kind, start, tz);
        if (sends.length > 1 || skipLogs.length > 1 || sends.length + skipLogs.length !== 1) bad.push(`${kind} ${new Date(start).toISOString()} sends=${sends.length} skips=${skipLogs.length}`);
        for (const s of sends) if (!allowed(s, tz) || s >= start) bad.push(`${kind} ${new Date(start).toISOString()} sent ${local(s, tz)}`);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });
  it.each(ZONES)("%s: whenever a reminder is due, its appointment lies inside that pass's scan window", (tz) => {
    const misses: string[] = [];
    for (let start = Date.parse("2026-01-01T00:00:00Z"); start < Date.parse("2027-01-01T00:00:00Z"); start += 15 * MIN) {
      for (const kind of ["24h", "2h"] as const) {
        const p = planReminderSend(kind, start, tz)!;
        for (let now = Math.ceil(p.dueFromMs / (15 * MIN)) * 15 * MIN; now < p.dueUntilMs; now += 15 * MIN) {
          if (decideReminderSend(kind, start, tz, now).action !== "send") continue;
          const w = smsReminderScanWindowIso(kind, now);
          if (start < Date.parse(w.startIso) || start > Date.parse(w.endIso)) misses.push(`${kind} ${new Date(start).toISOString()} at ${new Date(now).toISOString()}`);
        }
      }
    }
    expect(misses.slice(0, 5)).toEqual([]);
  });
  it("a skipped reminder is logged once, at its nominal time, with the reason", () => {
    const start = Date.parse("2026-12-14T12:00:00Z");
    const { sends, skipLogs } = simulate("2h", start, "America/Toronto");
    expect(sends.length + skipLogs.length).toBe(1);
    const late = decideReminderSend("2h", start, "America/Toronto", Date.parse("2026-12-14T10:00:00Z"));
    expect(late).toMatchObject({ action: "skip", log: true, reason: "no_allowed_time_left" });
    expect(decideReminderSend("2h", start, "America/Toronto", Date.parse("2026-12-14T10:15:00Z"))).toMatchObject({ action: "skip", log: false });
  });
  it("an invalid studio timezone skips that one reminder instead of throwing", () => {
    expect(decideReminderSend("2h", Date.parse("2026-12-14T13:30:00Z"), "Not/AZone", Date.parse("2026-12-14T11:30:00Z"))).toMatchObject({ action: "skip", reason: "invalid_timezone" });
    expect(decideReminderSend("2h", Date.parse("2026-12-14T13:30:00Z"), "", Date.parse("2026-12-14T11:30:00Z"))).toMatchObject({ action: "skip", reason: "invalid_timezone" });
  });
});

describe("daylight-saving changes in Toronto and Auckland", () => {
  for (const tz of ["America/Toronto", "Pacific/Auckland"] as const) {
    const [first, second] = transitions(tz, 2026);
    const spring = [first, second].find((t) => t.kind === "spring")!;
    const fall = [first, second].find((t) => t.kind === "fall")!;
    it(`${tz}: the fixtures really are a spring gap and a fall overlap`, () => {
      expect(spring && fall).toBeTruthy();
      const gapWall = local(spring.at - MIN, tz);
      expect(local(spring.at, tz) > gapWall).toBe(true);
      expect(offsetMinutes(spring.at, tz) - offsetMinutes(spring.at - MIN, tz)).toBe(60);
      expect(offsetMinutes(fall.at - MIN, tz) - offsetMinutes(fall.at, tz)).toBe(60);
    });
    it(`${tz}: a 24h reminder whose clock time falls in the spring gap is sent once, at a logged allowed time, never silently skipped`, () => {
      const missing = local(spring.at - MIN, tz);
      const [d, t] = missing.split(" ");
      const [y, mo, da] = d.split("-").map(Number);
      const [hh] = t.split(":").map(Number);
      const gapWall = { year: y, month: mo, day: da + 1, hour: hh + 1, minute: 30 };
      const start = wallClockToInstant(gapWall, tz)!.ms;
      const plan = planReminderSend("24h", start, tz)!;
      expect(plan.dst).toBe("gap");
      const { sends } = simulate("24h", start, tz);
      expect(sends).toHaveLength(1);
      expect(allowed(sends[0], tz)).toBe(true);
    });
    it(`${tz}: a 24h reminder whose clock time repeats in the fall overlap is sent exactly once`, () => {
      const repeated = fall.at + 30 * MIN;
      const [d, t] = local(repeated, tz).split(" ");
      const [y, mo, da] = d.split("-").map(Number);
      const [hh, mm] = t.split(":").map(Number);
      const start = wallClockToInstant({ year: y, month: mo, day: da + 1, hour: hh, minute: mm }, tz)!.ms;
      expect(planReminderSend("24h", start, tz)!.dst).toBe("overlap");
      let sent = 0;
      for (let now = start - 40 * HOUR; now <= start; now += 15 * MIN) {
        if (sent === 0 && decideReminderSend("24h", start, tz, now).action === "send") sent += 1;
      }
      expect(sent).toBe(1);
      const dueScans = [];
      for (let now = start - 40 * HOUR; now <= start; now += 15 * MIN) if (decideReminderSend("24h", start, tz, now).action === "send") dueScans.push(now);
      expect(dueScans.length).toBeGreaterThan(0);
      expect(dueScans.at(-1)! - dueScans[0]).toBeLessThan(2 * HOUR);
    });
    it(`${tz}: an appointment on the day after each change gets its 24h reminder at the same local clock time`, () => {
      for (const change of [spring, fall]) {
        const [d] = local(change.at + 12 * HOUR, tz).split(" ");
        const [y, mo, da] = d.split("-").map(Number);
        const start = wallClockToInstant({ year: y, month: mo, day: da + 1, hour: 10, minute: 0 }, tz)!.ms;
        const { sends } = simulate("24h", start, tz);
        expect(local(sends[0], tz).slice(11)).toBe("09:00");
        const plan = planReminderSend("24h", start, tz)!;
        expect(local(plan.nominalMs, tz)).toBe(`${d} 10:00`);
      }
    });
  }
});

describe("a studio timezone changed after booking", () => {
  it("the reminder follows the studio's current zone at send time", () => {
    const start = Date.parse("2026-12-15T18:30:00Z");
    let zone = "America/Toronto";
    const before = decideReminderSend("24h", start, zone, Date.parse("2026-12-14T18:30:00Z"));
    expect(before.action).toBe("send");
    zone = "Pacific/Auckland";
    expect(decideReminderSend("24h", start, zone, Date.parse("2026-12-14T18:30:00Z")).action).toBe("wait");
    const { sends } = simulate("24h", start, () => zone);
    expect(local(sends[0], "Pacific/Auckland")).toBe("2026-12-15 08:00");
  });
});

describe("replies to a client's own message are never held", () => {
  it("the inbound STOP/START/HELP route does not use the quiet-hours rule", () => {
    const inbound = readFileSync(path.resolve(__dirname, "../../../app/api/twilio/inbound-sms/route.ts"), "utf8");
    expect(inbound).not.toMatch(/reminder-quiet-hours|decideReminderSend/);
  });
});
