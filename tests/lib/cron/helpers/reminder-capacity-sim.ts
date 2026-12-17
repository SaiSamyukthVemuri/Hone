import { createReminderScanCoordinator, runReminderScanBatch, type ReminderScanPass } from "@/lib/cron/reminder-scan-coordinator";
import { reminderWindowIso } from "@/lib/cron/reminder-schedule";
import { createSendPacer, EMAIL_SENDS_PER_SECOND } from "@/lib/cron/send-pacer";
import { virtualTime } from "./virtual-time";

// Synthetic load only: generated ids and times, no studio, client or provider data.
export type SimProfile = { practitioners: number; util: number };
export const PROFILES = { light: { practitioners: 1, util: 0.5 }, busy: { practitioners: 2, util: 0.6 } } as const satisfies Record<string, SimProfile>;
export type SimOptions = {
  studios: number;
  profile: SimProfile;
  cadenceMin: number;
  sendMs: number;
  readMs: number;
  smsShare?: number;
  emailPerSecond?: number | null;
  lateBookingShare?: number;
  retryableFailureShare?: number;
};
type Appt = { id: string; starts_at: string; ms: number; sms: boolean; visibleFrom: number; failsFirst: boolean };
export type PassMiss = { due: number; missed: number };
export type SimResult = Record<ReminderScanPass, PassMiss> & {
  appointments: number;
  peakSlot: number;
  lateBookings: PassMiss;
  retried: PassMiss;
  over429: number;
  reasons: Record<string, number>;
};

const HOUR = 3_600_000;
const MAX_ATTEMPTS = 3;
const hex = (n: number) => n.toString(16).padStart(12, "0");

function fakeRedis() {
  const kv = new Map<string, string>();
  return {
    async set(key: string, value: string, opts: { nx: true; ex: number }) { if (opts.nx && kv.has(key)) return null; kv.set(key, value); return "OK"; },
    async eval(script: string, keys: string[], args: (string | number)[]) {
      const own = kv.get(keys[0]) === String(args[0]);
      if (script.includes("pexpireat")) { if (!own) return 0; kv.set(keys[1], String(args[1])); kv.set(keys[2], String(args[3])); return 1; }
      if (script.includes("'del'")) { if (own) kv.delete(keys[0]); return own ? 1 : 0; }
      if (script.includes("'expire'") && !script.includes("{0,''}")) return own ? 1 : 0;
      return own ? [1, kv.get(keys[1]) ?? ""] : [0, ""];
    },
  };
}

function build(o: SimOptions) {
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const day = Date.UTC(2027, 0, 12);
  const zones = [-5, -5, -5, -5, -6, -6, -6, -7, -8, -8];
  const appts: Appt[] = [];
  let n = 0;
  for (let st = 0; st < o.studios; st++) {
    const off = zones[st % zones.length];
    for (let p = 0; p < o.profile.practitioners; p++) for (let slot = 0; slot < 16; slot++) {
      if (rnd() > o.profile.util) continue;
      const ms = day + (9 * 60 + slot * 30 - off * 60) * 60_000;
      const late = rnd() < (o.lateBookingShare ?? 0);
      appts.push({ id: `00000000-0000-4000-8000-${hex(++n)}`, starts_at: new Date(ms).toISOString(), ms, sms: rnd() < (o.smsShare ?? 0.6),
        visibleFrom: late ? ms - 24 * HOUR - 30 * 60_000 : -Infinity, failsFirst: rnd() < (o.retryableFailureShare ?? 0) });
    }
  }
  appts.sort((a, b) => a.ms - b.ms || (a.id < b.id ? -1 : 1));
  const perSlot = new Map<number, number>();
  for (const a of appts) perSlot.set(a.ms, (perSlot.get(a.ms) ?? 0) + 1);
  return { appts, day, peakSlot: Math.max(0, ...perSlot.values()) };
}

function firstAtOrAfter(appts: Appt[], ms: number): number {
  let lo = 0, hi = appts.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (appts[mid].ms < ms) lo = mid + 1; else hi = mid; }
  return lo;
}

export async function simulateReminderCapacity(o: SimOptions): Promise<SimResult> {
  const { appts, day, peakSlot } = build(o);
  const passes: ReminderScanPass[] = ["email24h", "email2h", "sms24h", "sms2h"];
  const sent = Object.fromEntries(passes.map((p) => [p, new Set<string>()])) as Record<ReminderScanPass, Set<string>>;
  const attempts = Object.fromEntries(passes.map((p) => [p, new Map<string, number>()])) as Record<ReminderScanPass, Map<string, number>>;
  const coordinator = createReminderScanCoordinator(fakeRedis() as never);
  const vt = virtualTime(day - 30 * HOUR);
  const emailPerSecond = o.emailPerSecond === undefined ? EMAIL_SENDS_PER_SECOND : o.emailPerSecond;
  const providerLimit = 10;
  const emailStarts: number[] = [];
  let over429 = 0;
  const reasons: Record<string, number> = {};
  for (let t = vt.now(); t <= day + 24 * HOUR; t += o.cadenceMin * 60_000) {
    if (vt.now() < t) vt.set(t);
    const pacer = emailPerSecond === null ? null : createSendPacer(emailPerSecond, vt);
    const r = await vt.run(runReminderScanBatch<Appt>({
      coordinator,
      now: vt.now,
      sleep: vt.sleep,
      readPage: async (pass, q) => {
        await vt.sleep(o.readMs);
        const clock = vt.now();
        const lo = Date.parse(q.startIso), hi = Date.parse(q.endIso);
        const sms = pass.startsWith("sms");
        const band = sms ? reminderWindowIso(pass === "sms2h" ? "2h" : "24h", clock) : null;
        const out: Appt[] = [];
        for (let i = firstAtOrAfter(appts, q.after ? Date.parse(q.after.startsAt) : lo); i < appts.length && out.length < q.limit; i++) {
          const a = appts[i];
          if (a.ms > hi) break;
          if (a.ms < lo || a.visibleFrom > clock) continue;
          if (sms && (!a.sms || a.ms < Date.parse(band!.startIso) || a.ms > Date.parse(band!.endIso))) continue;
          if (sent[pass].has(a.id) || (attempts[pass].get(a.id) ?? 0) >= MAX_ATTEMPTS) continue;
          if (q.after && (a.starts_at < q.after.startsAt || (a.starts_at === q.after.startsAt && a.id <= q.after.id))) continue;
          out.push(a);
        }
        return out;
      },
      handle: async (pass, c) => {
        if (pass.startsWith("email") && pacer) await pacer.wait();
        const start = vt.now();
        const tries = (attempts[pass].get(c.id) ?? 0) + 1;
        attempts[pass].set(c.id, tries);
        let ok = !(c.failsFirst && tries === 1);
        if (pass.startsWith("email")) {
          while (emailStarts.length && emailStarts[0] <= start - 1000) emailStarts.shift();
          if (emailStarts.length >= providerLimit) { over429++; ok = false; }
          emailStarts.push(start);
        }
        await vt.sleep(o.sendMs);
        if (ok) sent[pass].add(c.id);
        return { kind: "processed", attempted: true };
      },
    }));
    reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
  }
  const target = appts.filter((a) => a.ms >= day && a.ms < day + 24 * HOUR);
  const miss = (pass: ReminderScanPass, keep: (a: Appt) => boolean = () => true): PassMiss => {
    const due = target.filter((a) => (!pass.startsWith("sms") || a.sms) && keep(a));
    return { due: due.length, missed: due.filter((a) => !sent[pass].has(a.id)).length };
  };
  return {
    email24h: miss("email24h"), email2h: miss("email2h"), sms24h: miss("sms24h"), sms2h: miss("sms2h"),
    appointments: target.length, peakSlot,
    lateBookings: miss("email24h", (a) => a.visibleFrom !== -Infinity),
    retried: miss("email2h", (a) => a.failsFirst),
    over429, reasons,
  };
}

export const missRate = (m: PassMiss) => (m.due ? m.missed / m.due : 0);
