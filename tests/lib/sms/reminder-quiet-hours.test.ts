import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  decideReminderSend,
  dueStartRanges,
  planReminderSend,
  reminderDispatchAllowed,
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
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += HOUR) {
    const o = offsetMinutes(t, tz);
    if (o !== prev) out.push({ at: t, kind: o > prev ? "spring" : "fall" });
    prev = o;
  }
  return out;
}
function sweepStarts(tz: string, stepMin: number): number[] {
  const days = [Date.parse("2026-01-12T00:00:00Z"), Date.parse("2026-06-15T00:00:00Z"), ...TRANSITIONS.get(tz as (typeof ZONES)[number])!.map((t) => t.at - 2 * 24 * HOUR)];
  const out: number[] = [];
  for (const d of days) for (let t = d; t < d + 4 * 24 * HOUR; t += stepMin * MIN) out.push(t);
  return out;
}
const TRANSITIONS = new Map(ZONES.map((z) => [z, transitions(z, 2026)]));
function simulate(kind: "24h" | "2h", startsAtMs: number, tz: string | (() => string), full = false) {
  const zone = typeof tz === "string" ? () => tz : tz;
  const sends: number[] = [];
  const skipLogs: number[] = [];
  const p = full ? null : planReminderSend(kind, startsAtMs, zone());
  const from = p ? Math.min(p.dueFromMs, p.nominalMs) - HOUR : startsAtMs - 33 * HOUR;
  const until = p ? Math.min(startsAtMs, Math.max(p.dueUntilMs, p.nominalMs + 15 * MIN) + HOUR) : startsAtMs;
  const first = Math.floor(from / (15 * MIN)) * 15 * MIN;
  for (let now = first; now <= until; now += 15 * MIN) {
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
  it("2h before 8:30 AM moves later to 8:00 AM; 2h before 7:30 AM is skipped, because its only allowed time is the evening before (Sam, 11 Dec)", () => {
    const a = planReminderSend("2h", Date.parse("2026-12-14T13:30:00Z"), "America/Toronto")!;
    expect([a.reason, local(a.plannedMs, "America/Toronto")]).toEqual(["moved_later", "2026-12-14 08:00"]);
    const b = planReminderSend("2h", Date.parse("2026-12-14T12:30:00Z"), "America/Toronto")!;
    expect(b.reason).toBe("skipped_previous_evening");
    expect(decideReminderSend("2h", Date.parse("2026-12-14T12:30:00Z"), "America/Toronto", Date.parse("2026-12-14T02:00:00Z")).action).not.toBe("send");
    const c = planReminderSend("2h", Date.parse("2026-12-14T13:10:00Z"), "America/Toronto")!;
    expect(c.reason, "owner rule: an appointment after 8:00 AM moves to 8:00 while it has not started").toBe("moved_later");
  });
  it("2h before 11:30 PM moves back to 9 PM the same evening, which is still sent", () => {
    const p = planReminderSend("2h", Date.parse("2026-12-15T04:30:00Z"), "America/Toronto")!;
    expect([p.reason, local(p.plannedMs, "America/Toronto")]).toEqual(["moved_earlier", "2026-12-14 21:00"]);
    const { sends } = simulate("2h", Date.parse("2026-12-15T04:30:00Z"), "America/Toronto");
    expect(sends.map((t) => local(t, "America/Toronto"))).toEqual(["2026-12-14 20:00"]);
  });
  it("the plan is deterministic: the same inputs give the same plan", () => {
    const start = Date.parse("2026-12-14T13:30:00Z");
    expect(planReminderSend("2h", start, "America/Toronto")).toEqual(planReminderSend("2h", start, "America/Toronto"));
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
  it.each(ZONES)("%s: every reminder is sent once inside 8 AM to 9 PM local, or skipped and logged once, around each DST change and on ordinary days", (tz) => {
    const bad: string[] = [];
    for (const start of sweepStarts(tz, 37)) {
      for (const kind of ["24h", "2h"] as const) {
        const { sends, skipLogs } = simulate(kind, start, tz);
        if (sends.length > 1 || skipLogs.length > 1 || sends.length + skipLogs.length !== 1) bad.push(`${kind} ${new Date(start).toISOString()} sends=${sends.length} skips=${skipLogs.length}`);
        for (const s of sends) if (!allowed(s, tz) || s >= start) bad.push(`${kind} ${new Date(start).toISOString()} sent ${local(s, tz)}`);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });
  it.each(ZONES)("%s: whenever a reminder is due or its skip is logged, its appointment lies inside that pass's scan window", (tz) => {
    const misses: string[] = [];
    const inWindow = (kind: "24h" | "2h", start: number, now: number) => {
      const w = smsReminderScanWindowIso(kind, now);
      return start >= Date.parse(w.startIso) && start <= Date.parse(w.endIso);
    };
    for (const start of sweepStarts(tz, 15)) {
      for (const kind of ["24h", "2h"] as const) {
        const p = planReminderSend(kind, start, tz)!;
        const from = Math.ceil(Math.min(p.dueFromMs, p.nominalMs) / (15 * MIN)) * 15 * MIN;
        for (let now = from; now < Math.max(p.dueUntilMs, p.nominalMs + 15 * MIN); now += 15 * MIN) {
          const d = decideReminderSend(kind, start, tz, now);
          if ((d.action === "send" || (d.action === "skip" && d.log)) && !inWindow(kind, start, now)) misses.push(`${kind} ${new Date(start).toISOString()} at ${new Date(now).toISOString()}`);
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
    expect(late).toMatchObject({ action: "skip", log: true, reason: "previous_evening_only" });
    expect(decideReminderSend("2h", start, "America/Toronto", Date.parse("2026-12-14T10:15:00Z"))).toMatchObject({ action: "skip", log: false });
  });
  it("an invalid studio timezone skips that one reminder instead of throwing", () => {
    expect(decideReminderSend("2h", Date.parse("2026-12-14T13:30:00Z"), "Not/AZone", Date.parse("2026-12-14T11:30:00Z"))).toMatchObject({ action: "skip", reason: "invalid_timezone", log: false });
    expect(dueStartRanges("2h", "Not/AZone", Date.parse("2026-12-14T11:30:00Z"), Date.parse("2026-12-14T11:30:00Z"), Date.parse("2026-12-14T16:30:00Z"))).toBeNull();
    expect(decideReminderSend("2h", Date.parse("2026-12-14T13:30:00Z"), "", Date.parse("2026-12-14T11:30:00Z"))).toMatchObject({ action: "skip", reason: "invalid_timezone" });
  });
});

describe("every due band survives one late cron tick", () => {
  it.each(ZONES)("%s: every reminder that is not skipped is due for at least two scans (30 minutes), unless its band runs to the appointment's start (5-minute grid)", (tz) => {
    const short: string[] = [];
    for (const start of sweepStarts(tz, 5)) {
      for (const kind of ["24h", "2h"] as const) {
        const p = planReminderSend(kind, start, tz)!;
        if (p.reason !== "skipped_previous_evening" && p.dueUntilMs !== p.startsAtMs && p.dueUntilMs - p.dueFromMs < 30 * MIN) short.push(`${kind} ${local(start, tz)} ${p.reason} ${(p.dueUntilMs - p.dueFromMs) / MIN}m`);
      }
    }
    expect(short.slice(0, 5)).toEqual([]);
  });
  it("owner rule: a 2h reminder for an appointment at exactly 8:00 AM is skipped, never moved to the night before", () => {
    const start = Date.parse("2026-12-14T13:00:00Z");
    expect(local(start, "America/Toronto")).toBe("2026-12-14 08:00");
    expect(planReminderSend("2h", start, "America/Toronto")!.reason).toBe("skipped_previous_evening");
    const { sends, skipLogs } = simulate("2h", start, "America/Toronto", true);
    expect([sends.length, skipLogs.length]).toEqual([0, 1]);
  });
  it("owner rule: an 8:15 AM appointment's 2h text moves to 8:00; its band runs until the appointment starts, so a scan late past 8:15 logs the skip once", () => {
    const start = Date.parse("2026-12-14T13:15:00Z");
    const p = planReminderSend("2h", start, "America/Toronto")!;
    expect([p.reason, local(p.dueFromMs, "America/Toronto"), p.dueUntilMs]).toEqual(["moved_later", "2026-12-14 08:00", start]);
    const at = (t: string) => decideReminderSend("2h", start, "America/Toronto", Date.parse(t));
    expect(at("2026-12-14T13:00:00Z").action).toBe("send");
    expect(at("2026-12-14T13:14:59Z").action).toBe("send");
    expect(at("2026-12-14T13:15:00Z")).toMatchObject({ action: "skip", reason: "no_allowed_time_left", log: true });
    expect(at("2026-12-14T13:30:00Z")).toMatchObject({ action: "skip", reason: "appointment_started", log: false });
  });
  it("a missed moved 2h band that runs to the start is logged once in the scan after the start, and the read window still reaches it", () => {
    const start = Date.parse("2026-12-14T13:10:00Z");
    const at = (t: string) => decideReminderSend("2h", start, "America/Toronto", Date.parse(t));
    expect(at("2026-12-14T13:12:00Z")).toMatchObject({ action: "skip", reason: "no_allowed_time_left", log: true });
    expect(at("2026-12-14T13:27:00Z")).toMatchObject({ action: "skip", log: false });
    const w = smsReminderScanWindowIso("2h", Date.parse("2026-12-14T13:12:00Z"));
    expect(Date.parse(w.startIso)).toBeLessThanOrEqual(start);
  });
  it("an 8:30 AM appointment's moved band is a full 30 minutes, so one late scan still sends", () => {
    const start = Date.parse("2026-12-14T13:30:00Z");
    const p = planReminderSend("2h", start, "America/Toronto")!;
    expect([p.reason, (p.dueUntilMs - p.dueFromMs) / MIN]).toEqual(["moved_later", 30]);
    expect(decideReminderSend("2h", start, "America/Toronto", Date.parse("2026-12-14T13:16:00Z")).action).toBe("send");
  });
});

describe("the due-start filter used to read candidates", () => {
  it("resolves each boundary once per cold scan, even when two scans cover the same local day", () => {
    const day = Date.parse("2029-01-15T00:00:00Z");
    const parts = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    try {
      for (const start of [day + 14 * HOUR, day + 14 * HOUR + 30 * MIN]) {
        parts.mockClear();
        const ranges = dueStartRanges("2h", "UTC", start - 2 * HOUR, start, start + 10 * MIN);
        expect(ranges).toEqual([{ fromMs: start - 5 * MIN, untilMs: start + 20 * MIN }]);
        for (const boundary of [day + 8 * HOUR, day + 21 * HOUR]) {
          expect(parts.mock.calls.filter(([date]) => Number(date) === boundary)).toHaveLength(1);
        }
      }
    } finally {
      parts.mockRestore();
    }
  });

  it("keeps the previous evening and the new day's opening distinct across the Newfoundland spring change", () => {
    const zone = "America/St_Johns";
    const opening = Date.parse("2027-03-14T10:30:00Z");
    const { startIso, endIso } = smsReminderScanWindowIso("24h", opening);
    const ranges = dueStartRanges("24h", zone, opening, Date.parse(startIso), Date.parse(endIso));
    expect(ranges).toEqual([{ fromMs: Date.parse("2027-03-15T04:25:00Z"), untilMs: Date.parse("2027-03-15T11:40:00Z") }]);

    const evening = decideReminderSend("24h", Date.parse(startIso), zone, opening);
    expect(evening).toMatchObject({ action: "skip", plan: { reason: "moved_earlier", dueUntilMs: Date.parse("2027-03-14T00:30:00Z") } });
    const morning = Date.parse("2027-03-15T10:25:00Z");
    expect(decideReminderSend("24h", morning, zone, opening)).toMatchObject({ action: "send", plan: { reason: "moved_later", dueFromMs: opening } });
    expect(reminderDispatchAllowed("24h", morning, zone, opening - 1)).toBe(false);
    expect(reminderDispatchAllowed("24h", morning, zone, opening)).toBe(true);
  });

  it.each(ZONES)("%s: at every scan, every start whose reminder is due or whose skip is logged lies in the due ranges, and every range is anchored on one within ten minutes of its edge (15-minute grid)", (tz) => {
    const bad: string[] = [];
    const days = TRANSITIONS.get(tz)!.map((t) => t.at - 24 * HOUR);
    days.push(Date.parse("2026-01-12T00:00:00Z"));
    for (const day of days) {
      for (let now = day; now < day + 2 * 24 * HOUR; now += 15 * MIN) {
        for (const kind of ["24h", "2h"] as const) {
          const w = smsReminderScanWindowIso(kind, now);
          const from = Date.parse(w.startIso), to = Date.parse(w.endIso);
          const ranges = dueStartRanges(kind, tz, now, from, to)!;
          const inRanges = (s: number) => ranges.some((r) => s >= r.fromMs && s < r.untilMs);
          const isDue = (s: number) => { const d = decideReminderSend(kind, s, tz, now); return d.action === "send" || (d.action === "skip" && d.log); };
          for (let s = Math.ceil(from / (15 * MIN)) * 15 * MIN; s <= to; s += 15 * MIN) {
            if (isDue(s) && !inRanges(s)) bad.push(`${kind} due start ${local(s, tz)} at ${local(now, tz)} missing`);
          }
          for (const r of ranges) {
            if (![0, 1, 2, 3].some((i) => isDue(r.fromMs + 5 * MIN + i * 2.5 * MIN) || isDue(r.untilMs - 5 * MIN - (i + 1) * 2.5 * MIN))) bad.push(`${kind} range ${local(r.fromMs, tz)} at ${local(now, tz)} not anchored on a due start`);
          }
        }
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  }, 60_000);
});

describe("daylight-saving changes in Toronto and Auckland", () => {
  for (const tz of ["America/Toronto", "Pacific/Auckland"] as const) {
    const [first, second] = TRANSITIONS.get(tz as (typeof ZONES)[number]) ?? transitions(tz, 2026);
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
      for (let now = start - 33 * HOUR; now <= start; now += 15 * MIN) {
        if (sent === 0 && decideReminderSend("24h", start, tz, now).action === "send") sent += 1;
      }
      expect(sent).toBe(1);
      const dueScans: number[] = [];
      for (let now = start - 33 * HOUR; now <= start; now += 15 * MIN) if (decideReminderSend("24h", start, tz, now).action === "send") dueScans.push(now);
      expect(dueScans.length).toBeGreaterThan(0);
      expect(dueScans.every((t, i) => i === 0 || t - dueScans[i - 1] === 15 * MIN), "one unbroken band, not one per repeated hour").toBe(true);
      expect(dueScans.at(-1)! - dueScans[0]).toBeLessThan(3 * HOUR);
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
    const { sends } = simulate("24h", start, () => zone, true);
    expect(local(sends[0], "Pacific/Auckland")).toBe("2026-12-15 08:00");
  });
});

describe("replies to a client's own message are never held", () => {
  it("the inbound STOP/START/HELP route does not use the quiet-hours rule", () => {
    const inbound = readFileSync(path.resolve(__dirname, "../../../app/api/twilio/inbound-sms/route.ts"), "utf8");
    expect(inbound).not.toMatch(/reminder-quiet-hours|decideReminderSend/);
  });
});

describe("window boundaries in the studio's own zone, at selection and at the recheck before the provider call (owner, 12 Dec)", () => {
  const TZ = "America/Toronto";
  const at = (kind: "24h" | "2h", start: string, now: string) => {
    const s = Date.parse(start), n = Date.parse(now);
    return { action: decideReminderSend(kind, s, TZ, n).action, dispatch: reminderDispatchAllowed(kind, s, TZ, n) };
  };
  const SEND = { action: "send", dispatch: true };
  it("the 8:00 start minute: a 2h text for a 9:30 AM appointment is held at 7:59:59 and goes at 8:00:00", () => {
    expect(local(Date.parse("2026-12-14T13:00:00Z"), TZ)).toBe("2026-12-14 08:00");
    expect(at("2h", "2026-12-14T14:30:00Z", "2026-12-14T12:59:59Z")).toEqual({ action: "wait", dispatch: false });
    expect(at("2h", "2026-12-14T14:30:00Z", "2026-12-14T13:00:00Z")).toEqual(SEND);
  });
  it("20:59:59 is allowed and 21:00:00 is not, at selection and at the recheck", () => {
    expect(at("2h", "2026-12-15T03:50:00Z", "2026-12-15T01:59:59Z")).toEqual(SEND);
    expect(at("2h", "2026-12-15T03:50:00Z", "2026-12-15T02:00:00Z")).toEqual({ action: "skip", dispatch: false });
  });
  it("24h text moved later (7:00 AM appointment): band 8:00 to 11:00 the morning before; sendable at 10:45 and 10:59:59, not at 11:00", () => {
    const start = "2026-12-15T12:00:00Z";
    expect(at("24h", start, "2026-12-14T12:59:59Z")).toEqual({ action: "wait", dispatch: false });
    expect(at("24h", start, "2026-12-14T13:00:00Z")).toEqual(SEND);
    expect(at("24h", start, "2026-12-14T15:45:00Z")).toEqual(SEND);
    expect(at("24h", start, "2026-12-14T15:59:59Z")).toEqual(SEND);
    expect(at("24h", start, "2026-12-14T16:00:00Z").action).toBe("skip");
  });
  it("2h text moved later (9:30 AM appointment) and the 10:00 AM in-hours band: both end at 9:00, sendable at 8:59:59, not at 9:00", () => {
    for (const start of ["2026-12-14T14:30:00Z", "2026-12-14T15:00:00Z"]) {
      expect(at("2h", start, "2026-12-14T13:59:59Z")).toEqual(SEND);
      expect(at("2h", start, "2026-12-14T14:00:00Z").action).not.toBe("send");
    }
  });
  it("24h text moved earlier (10:30 PM appointment): band 6 PM to 9 PM the evening before; held at 17:59:59, sent 18:00 to 20:59:59, not at 21:00", () => {
    const start = "2026-12-16T03:30:00Z";
    expect(at("24h", start, "2026-12-14T22:59:59Z")).toEqual({ action: "wait", dispatch: false });
    expect(at("24h", start, "2026-12-14T23:00:00Z")).toEqual(SEND);
    expect(at("24h", start, "2026-12-15T01:59:59Z")).toEqual(SEND);
    expect(at("24h", start, "2026-12-15T02:00:00Z")).toEqual({ action: "skip", dispatch: false });
  });
  it("2h text moved earlier (11:30 PM appointment): band 8 PM to 9 PM; held at 19:59:59, sent at 20:00 and 20:59:59, not at 21:00", () => {
    const start = "2026-12-15T04:30:00Z";
    expect(at("2h", start, "2026-12-15T00:59:59Z")).toEqual({ action: "wait", dispatch: false });
    expect(at("2h", start, "2026-12-15T01:00:00Z")).toEqual(SEND);
    expect(at("2h", start, "2026-12-15T01:59:59Z")).toEqual(SEND);
    expect(at("2h", start, "2026-12-15T02:00:00Z")).toEqual({ action: "skip", dispatch: false });
  });
  it("the recheck refuses once the appointment has started, even inside 8 AM to 9 PM", () => {
    expect(reminderDispatchAllowed("2h", Date.parse("2026-12-14T13:15:00Z"), TZ, Date.parse("2026-12-14T13:14:59Z"))).toBe(true);
    expect(reminderDispatchAllowed("2h", Date.parse("2026-12-14T13:15:00Z"), TZ, Date.parse("2026-12-14T13:15:00Z"))).toBe(false);
  });
  it("Codex 4899749520: the recheck refuses at the END of a moved band that closes before 9 PM and before the appointment", () => {
    const start2h = Date.parse("2026-12-14T09:30:00Z");
    expect(decideReminderSend("2h", start2h, "UTC", Date.parse("2026-12-14T09:00:00Z")).action).toBe("skip");
    expect(reminderDispatchAllowed("2h", start2h, "UTC", Date.parse("2026-12-14T08:59:59Z"))).toBe(true);
    expect(reminderDispatchAllowed("2h", start2h, "UTC", Date.parse("2026-12-14T09:00:00Z"))).toBe(false);
    expect(reminderDispatchAllowed("2h", start2h, "UTC", Date.parse("2026-12-14T09:15:00Z"))).toBe(false);
    const start24 = Date.parse("2026-12-15T06:00:00Z");
    expect(decideReminderSend("24h", start24, "UTC", Date.parse("2026-12-14T11:00:00Z")).action).toBe("skip");
    expect(reminderDispatchAllowed("24h", start24, "UTC", Date.parse("2026-12-14T10:59:59Z"))).toBe(true);
    expect(reminderDispatchAllowed("24h", start24, "UTC", Date.parse("2026-12-14T11:00:00Z"))).toBe(false);
  });
  it("the recheck refuses an unrecognised zone and a reminder whose only allowed time is the evening before", () => {
    expect(reminderDispatchAllowed("2h", Date.parse("2026-12-14T15:00:00Z"), "Not/AZone", Date.parse("2026-12-14T13:00:00Z"))).toBe(false);
    expect(reminderDispatchAllowed("2h", Date.parse("2026-12-14T12:30:00Z"), TZ, Date.parse("2026-12-14T01:00:00Z"))).toBe(false);
  });
  it("spring-forward day (14 Mar 2027, EDT from 2 AM): 8:00 and 21:00 are local EDT edges, not EST ones", () => {
    expect(local(Date.parse("2027-03-14T12:00:00Z"), TZ)).toBe("2027-03-14 08:00");
    const start24 = "2027-03-15T11:00:00Z";
    expect(at("24h", start24, "2027-03-14T11:59:59Z")).toEqual({ action: "wait", dispatch: false });
    expect(at("24h", start24, "2027-03-14T12:00:00Z")).toEqual(SEND);
    expect(at("24h", start24, "2027-03-14T14:59:59Z")).toEqual(SEND);
    expect(at("24h", start24, "2027-03-14T15:00:00Z").action).toBe("skip");
    const start2 = "2027-03-15T02:50:00Z";
    expect(at("2h", start2, "2027-03-15T00:59:59Z")).toEqual(SEND);
    expect(at("2h", start2, "2027-03-15T01:00:00Z")).toEqual({ action: "skip", dispatch: false });
  });
  it("a 24h text whose previous-day clock time is across the spring change keeps the local clock time and still stops at 9 PM EST", () => {
    const start = "2027-03-15T00:30:00Z";
    expect(local(Date.parse(start), TZ)).toBe("2027-03-14 20:30");
    expect(local(planReminderSend("24h", Date.parse(start), TZ)!.nominalMs, TZ)).toBe("2027-03-13 20:30");
    expect(at("24h", start, "2027-03-14T01:59:59Z")).toEqual(SEND);
    expect(at("24h", start, "2027-03-14T02:00:00Z")).toEqual({ action: "skip", dispatch: false });
  });
  it("fall-back day (1 Nov 2026, EST from 2 AM): 20:59:59 EST is allowed and 21:00 EST is not", () => {
    const start = "2026-11-02T03:50:00Z";
    expect(local(Date.parse(start), TZ)).toBe("2026-11-01 22:50");
    expect(at("2h", start, "2026-11-02T01:59:59Z")).toEqual(SEND);
    expect(at("2h", start, "2026-11-02T02:00:00Z")).toEqual({ action: "skip", dispatch: false });
  });
});
