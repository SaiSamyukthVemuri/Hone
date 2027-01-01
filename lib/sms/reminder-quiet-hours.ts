export type QuietHoursReminderKind = "24h" | "2h";
export type DstResolution = "exact" | "gap" | "overlap";
export type WallClock = { year: number; month: number; day: number; hour: number; minute: number };

export const ALLOWED_FROM_MINUTE = 8 * 60;
export const ALLOWED_UNTIL_MINUTE = 21 * 60;
const MIN = 60_000;
const HOUR = 60 * MIN;
const SCAN_TICK = 15 * MIN;
const MIN_BAND = 2 * SCAN_TICK;
const RANGE_STEP = 5 * MIN;
const SHIFTED_BAND: Record<QuietHoursReminderKind, number> = { "24h": 3 * HOUR, "2h": HOUR };
const IN_HOURS_SLACK: Record<QuietHoursReminderKind, number> = { "24h": HOUR, "2h": 15 * MIN };

export const SMS_REMINDER_SCAN_MINUTES: Record<QuietHoursReminderKind, { start: number; end: number }> = {
  "24h": { start: 14 * 60, end: 35 * 60 },
  "2h": { start: -15, end: 5 * 60 },
};

export function smsReminderScanWindowIso(kind: QuietHoursReminderKind, nowMs: number): { startIso: string; endIso: string } {
  const w = SMS_REMINDER_SCAN_MINUTES[kind];
  return { startIso: new Date(nowMs + w.start * MIN).toISOString(), endIso: new Date(nowMs + w.end * MIN).toISOString() };
}

const formatters = new Map<string, Intl.DateTimeFormat | null>();
function formatter(timeZone: string): Intl.DateTimeFormat | null {
  if (!formatters.has(timeZone)) {
    let f: Intl.DateTimeFormat | null = null;
    try {
      f = timeZone
        ? new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })
        : null;
    } catch {
      f = null;
    }
    formatters.set(timeZone, f);
  }
  return formatters.get(timeZone) ?? null;
}

const wallLayout = ["year", "-", "month", "-", "day", ", ", "hour", ":", "minute"];
const wallPattern = /^(\d{4})-(\d{2})-(\d{2}), (\d{2}):(\d{2})$/;
const hasWallLayout = new WeakMap<Intl.DateTimeFormat, boolean>();

function formattedWall(ms: number, f: Intl.DateTimeFormat): string {
  try {
    return f.format(ms);
  } catch {
    return "";
  }
}

function wallAt(ms: number, f: Intl.DateTimeFormat): WallClock {
  if (hasWallLayout.get(f)) {
    const match = wallPattern.exec(formattedWall(ms, f));
    if (match) {
      const [, year, month, day, hour, minute] = match;
      return { year: +year, month: +month, day: +day, hour: +hour === 24 ? 0 : +hour, minute: +minute };
    }
    hasWallLayout.set(f, false);
  }
  return wallFromParts(ms, f);
}

function wallFromParts(ms: number, f: Intl.DateTimeFormat): WallClock {
  const parts = f.formatToParts(new Date(ms));
  if (!hasWallLayout.has(f)) {
    const ordered = parts.length === wallLayout.length && parts.every((part, i) =>
      i % 2 === 0 ? part.type === wallLayout[i] : part.type === "literal" && part.value === wallLayout[i],
    );
    const sample = parts.map((part) => part.value).join("");
    hasWallLayout.set(f, ordered && wallPattern.test(sample) && formattedWall(ms, f) === sample);
  }
  const p: Record<string, number> = {};
  for (const part of parts) if (part.type !== "literal") p[part.type] = Number(part.value);
  return { year: p.year, month: p.month, day: p.day, hour: p.hour === 24 ? 0 : p.hour, minute: p.minute };
}

const asUtc = (w: WallClock) => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
const offsetAt = (ms: number, f: Intl.DateTimeFormat) => asUtc(wallAt(ms, f)) - Math.floor(ms / MIN) * MIN;

export function wallClockToInstant(wall: WallClock, timeZone: string): { ms: number; resolution: DstResolution } | null {
  const f = formatter(timeZone);
  if (!f) return null;
  const target = asUtc(wall);
  const before = offsetAt(target - 24 * HOUR, f);
  const after = offsetAt(target + 24 * HOUR, f);
  const hits = [...new Set([before, after])].map((o) => target - o).filter((ms) => asUtc(wallFromParts(ms, f)) === target).sort((a, b) => a - b);
  if (hits.length === 0) return { ms: target - before, resolution: "gap" };
  return { ms: hits[0], resolution: hits.length > 1 ? "overlap" : "exact" };
}

function minuteOfDay(ms: number, f: Intl.DateTimeFormat): number {
  const w = wallAt(ms, f);
  return w.hour * 60 + w.minute;
}

function atLocal(dayOf: number, f: Intl.DateTimeFormat, timeZone: string, dayShift: number, minute: number): number {
  const w = wallAt(dayOf, f);
  const day = new Date(Date.UTC(w.year, w.month - 1, w.day + dayShift));
  return wallClockToInstant(
    { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: Math.floor(minute / 60), minute: minute % 60 },
    timeZone,
  )!.ms;
}

function localDay(ms: number, f: Intl.DateTimeFormat): string {
  const w = wallAt(ms, f);
  return `${w.year}-${w.month}-${w.day}`;
}

export type ReminderPlan = {
  kind: QuietHoursReminderKind;
  timezone: string;
  startsAtMs: number;
  nominalMs: number;
  plannedMs: number;
  dueFromMs: number;
  dueUntilMs: number;
  reason: "in_hours" | "moved_later" | "moved_earlier" | "skipped_previous_evening";
  dst: DstResolution;
};

export function planReminderSend(kind: QuietHoursReminderKind, startsAtMs: number, timeZone: string): ReminderPlan | null {
  const f = formatter(timeZone);
  if (!f || !Number.isFinite(startsAtMs)) return null;
  let nominalMs = startsAtMs - 2 * HOUR;
  let dst: DstResolution = "exact";
  if (kind === "24h") {
    const w = wallAt(startsAtMs, f);
    const prev = new Date(Date.UTC(w.year, w.month - 1, w.day - 1));
    const resolved = wallClockToInstant({ year: prev.getUTCFullYear(), month: prev.getUTCMonth() + 1, day: prev.getUTCDate(), hour: w.hour, minute: w.minute }, timeZone)!;
    nominalMs = resolved.ms;
    dst = resolved.resolution;
  }
  const base = { kind, timezone: timeZone, startsAtMs, nominalMs, dst };
  const m = minuteOfDay(nominalMs, f);
  if (m >= ALLOWED_FROM_MINUTE && m < ALLOWED_UNTIL_MINUTE) {
    const dayFrom = atLocal(nominalMs, f, timeZone, 0, ALLOWED_FROM_MINUTE);
    const dayUntil = atLocal(nominalMs, f, timeZone, 0, ALLOWED_UNTIL_MINUTE);
    const slack = IN_HOURS_SLACK[kind];
    let dueFromMs = Math.max(nominalMs - slack, dayFrom);
    let dueUntilMs = Math.min(nominalMs + slack + 1, dayUntil, startsAtMs);
    if (nominalMs - slack < dayFrom) dueUntilMs = Math.min(Math.max(dueUntilMs, dayFrom + SHIFTED_BAND[kind]), dayUntil, startsAtMs);
    if (dueUntilMs - dueFromMs < MIN_BAND) {
      dueFromMs = Math.max(Math.min(dueFromMs, dueUntilMs - MIN_BAND), dayFrom);
      dueUntilMs = Math.min(Math.max(dueUntilMs, dueFromMs + MIN_BAND), dayUntil, startsAtMs);
    }
    return { ...base, plannedMs: nominalMs, dueFromMs, dueUntilMs, reason: "in_hours" };
  }
  const later = atLocal(nominalMs, f, timeZone, m >= ALLOWED_UNTIL_MINUTE ? 1 : 0, ALLOWED_FROM_MINUTE);
  const earlier = atLocal(nominalMs, f, timeZone, m < ALLOWED_FROM_MINUTE ? -1 : 0, ALLOWED_UNTIL_MINUTE);
  if (later < startsAtMs && later - nominalMs < nominalMs - earlier) {
    return { ...base, plannedMs: later, dueFromMs: later, dueUntilMs: Math.min(later + SHIFTED_BAND[kind], startsAtMs), reason: "moved_later" };
  }
  if (kind === "2h" && localDay(earlier, f) !== localDay(startsAtMs, f)) {
    return { ...base, plannedMs: earlier, dueFromMs: nominalMs, dueUntilMs: nominalMs, reason: "skipped_previous_evening" };
  }
  return { ...base, plannedMs: earlier, dueFromMs: earlier - SHIFTED_BAND[kind], dueUntilMs: earlier, reason: "moved_earlier" };
}

export type ReminderSendDecision =
  | { action: "send"; plan: ReminderPlan }
  | { action: "wait"; plan: ReminderPlan }
  | { action: "skip"; reason: "no_allowed_time_left" | "previous_evening_only"; log: boolean; plan: ReminderPlan }
  | { action: "skip"; reason: "appointment_started"; log: false; plan: ReminderPlan }
  | { action: "skip"; reason: "invalid_timezone"; log: false; plan: null };

const planCache = new Map<string, ReminderPlan | null>();
function cachedPlan(kind: QuietHoursReminderKind, startsAtMs: number, timeZone: string): ReminderPlan | null {
  const key = `${kind}|${startsAtMs}|${timeZone}`;
  let plan = planCache.get(key);
  if (plan === undefined) {
    if (planCache.size >= 50_000) planCache.clear();
    plan = planReminderSend(kind, startsAtMs, timeZone);
    planCache.set(key, plan);
  }
  return plan;
}

export function decideReminderSend(kind: QuietHoursReminderKind, startsAtMs: number, timeZone: string, nowMs: number): ReminderSendDecision {
  const plan = cachedPlan(kind, startsAtMs, timeZone);
  if (!plan) return { action: "skip", reason: "invalid_timezone", log: false, plan: null };
  if (nowMs >= startsAtMs) {
    if (plan.reason === "moved_later" && plan.dueUntilMs === startsAtMs && nowMs < startsAtMs + SCAN_TICK) return { action: "skip", reason: "no_allowed_time_left", log: true, plan };
    return { action: "skip", reason: "appointment_started", log: false, plan };
  }
  if (plan.reason === "skipped_previous_evening") {
    return { action: "skip", reason: "previous_evening_only", log: nowMs >= plan.nominalMs && nowMs < plan.nominalMs + SCAN_TICK, plan };
  }
  if (nowMs >= plan.dueFromMs && nowMs < plan.dueUntilMs) return { action: "send", plan };
  if (nowMs < plan.dueUntilMs) return { action: "wait", plan };
  const logAt = Math.max(plan.dueUntilMs, plan.nominalMs);
  return { action: "skip", reason: "no_allowed_time_left", log: nowMs >= logAt && nowMs < logAt + SCAN_TICK, plan };
}

export function reminderDispatchAllowed(kind: QuietHoursReminderKind, startsAtMs: number, timeZone: string, nowMs: number): boolean {
  const plan = cachedPlan(kind, startsAtMs, timeZone);
  const f = formatter(timeZone);
  if (!plan || !f || plan.reason === "skipped_previous_evening") return false;
  if (nowMs < plan.dueFromMs || nowMs >= plan.dueUntilMs || nowMs >= startsAtMs) return false;
  const m = minuteOfDay(nowMs, f);
  return m >= ALLOWED_FROM_MINUTE && m < ALLOWED_UNTIL_MINUTE;
}

export type DueStartRange = { fromMs: number; untilMs: number };

export function dueStartRanges(kind: QuietHoursReminderKind, timeZone: string, nowMs: number, fromMs: number, toMs: number): DueStartRange[] | null {
  if (!formatter(timeZone)) return null;
  const out: DueStartRange[] = [];
  const isDue = (start: number) => {
    const d = decideReminderSend(kind, start, timeZone, nowMs);
    return d.action === "send" || (d.action === "skip" && d.log);
  };
  for (let step = Math.floor(fromMs / RANGE_STEP) * RANGE_STEP; step <= toMs; step += RANGE_STEP) {
    if (!isDue(step) && !isDue(step + RANGE_STEP - 1)) continue;
    const from = step - RANGE_STEP, until = step + 2 * RANGE_STEP;
    const last = out.at(-1);
    if (last && last.untilMs >= from) last.untilMs = until;
    else out.push({ fromMs: from, untilMs: until });
  }
  return out;
}

export function unionDueStartRanges(lists: DueStartRange[][]): DueStartRange[] {
  const all = lists.flat().sort((x, y) => x.fromMs - y.fromMs);
  const out: DueStartRange[] = [];
  for (const r of all) {
    const last = out.at(-1);
    if (last && last.untilMs >= r.fromMs) last.untilMs = Math.max(last.untilMs, r.untilMs);
    else out.push({ ...r });
  }
  return out;
}

export function describeReminderPlan(plan: ReminderPlan) {
  return {
    reminder_kind: plan.kind,
    timezone: plan.timezone,
    starts_at: new Date(plan.startsAtMs).toISOString(),
    nominal_send_at: new Date(plan.nominalMs).toISOString(),
    planned_send_at: new Date(plan.plannedMs).toISOString(),
    reason: plan.reason,
    dst: plan.dst,
  };
}
