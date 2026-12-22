import "server-only";
import { Redis } from "@upstash/redis";
import { CRON_INTERVAL_MINUTES } from "@/lib/cron/reminder-schedule";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { recordOpsAlert } from "@/lib/ops/alerts";
import { jobHealthAlertsOn } from "@/lib/ops/job-health/switch";

export const REMINDER_HEARTBEAT_KEY = "reminder_cron:last_success";
const HEARTBEAT_TTL_SECONDS = 60 * 60 * 24;

export const REMINDER_FUTURE_TOLERANCE_MINUTES = 5;

export const REMINDER_DEGRADED_AFTER_MINUTES = CRON_INTERVAL_MINUTES * 2;
export const REMINDER_STALE_AFTER_MINUTES = CRON_INTERVAL_MINUTES * 3;

export type ReminderHeartbeat = {
  at: string;
  invokedAt?: string;
  previousInvokedAt?: string;
  durationMs?: number;
  emailAttempted?: number;
  emailSucceeded?: number;
  emailFailed?: number;
  smsAttempted?: number;
  smsSucceeded?: number;
  smsFailed?: number;
};

function getRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? new Redis({ url, token }) : null;
}

function coerceHeartbeat(raw: unknown): ReminderHeartbeat | null {
  try {
    const hb =
      typeof raw === "string" ? (JSON.parse(raw) as ReminderHeartbeat) : raw;
    if (!hb || typeof hb !== "object") return null;
    const at = (hb as ReminderHeartbeat).at;
    return typeof at === "string" && at.length > 0
      ? (hb as ReminderHeartbeat)
      : null;
  } catch {
    return null;
  }
}

export function mergeReminderHeartbeat(
  current: ReminderHeartbeat | null,
  candidate: ReminderHeartbeat,
  nowMs: number = Date.now(),
): ReminderHeartbeat {
  const horizon = nowMs + REMINDER_FUTURE_TOLERANCE_MINUTES * 60_000;
  const t = (iso: string | undefined): number | null => {
    if (!iso) return null;
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return null;
    return ms > horizon ? null : ms;
  };
  if (!current || t(current.at) === null) return { ...candidate };

  const curAt = t(current.at);
  const candAt = t(candidate.at);
  const curInv = t(current.invokedAt);
  const candInv = t(candidate.invokedAt);
  const curPrevInv = t(current.previousInvokedAt);

  const at =
    curAt !== null && candAt !== null
      ? (candAt >= curAt ? candidate.at : current.at)
      : (candidate.at ?? current.at);

  const base = at === candidate.at ? candidate : current;

  let invokedAt = current.invokedAt;
  let previousInvokedAt = current.previousInvokedAt;

  if (candInv !== null) {
    if (curInv === null) {
      invokedAt = candidate.invokedAt;
      previousInvokedAt = candidate.previousInvokedAt;
    } else if (candInv > curInv) {
      invokedAt = candidate.invokedAt;
      previousInvokedAt = current.invokedAt;
    } else if (candInv < curInv) {
      if (curPrevInv === null || candInv > curPrevInv) {
        previousInvokedAt = candidate.invokedAt;
      }
    }
  }

  return {
    ...base,
    at,
    ...(invokedAt ? { invokedAt } : {}),
    ...(previousInvokedAt ? { previousInvokedAt } : {}),
  };
}

const HEARTBEAT_MERGE_LUA = `
-- Every timestamp this module writes is a canonical ISO-8601 UTC string from
-- Date.prototype.toISOString(), so LEXICOGRAPHIC order equals chronological
-- order, but ONLY for values that are genuinely well-formed. A stored value
-- can be valid JSON and still hold a corrupt timestamp, and corrupt values tend
-- to sort AFTER real ones ("not-a-date", and digit-shaped impossibilities like
-- "9999-99-99T99:99:99.000Z"). Either would pin the heartbeat in a broken state
-- forever: Lua would keep it, Date.parse would reject it, and health would read
-- "missing" after every successful run with no way to recover.
--
-- So a stored timestamp is orderable only if it matches the FULL canonical form
-- AND its components are in range. The ranges below mirror what Date.parse
-- actually accepts (month 1-12, day 1-31, it rolls Feb 31 over rather than
-- rejecting it, hour 0-24, minute/second 0-59; it rejects month 99 and
-- second 60).
--
-- The asymmetry is deliberate: this validator must never be MORE permissive
-- than Date.parse, because accepting something JS later rejects is exactly the
-- wedge described above. Being slightly STRICTER is harmless. It only means
-- the value is treated as absent and the current run replaces it, so the
-- heartbeat still heals.
--
-- Hour 24 is therefore rejected OUTRIGHT rather than range-allowed. Date.parse
-- accepts "T24:00:00.000Z" but rejects "T24:59:59.000Z", hour 24 is legal only
-- when minute, second and millisecond are all zero. Encoding that
-- cross-component rule buys nothing here: toISOString() NEVER emits hour 24
-- (it normalises to 00:00 of the next day), so no timestamp this module writes
-- can contain it, and rejecting it is the strict-and-safe direction.
local maxIso = ARGV[3]
local function ts(v)
  if v == nil or v == cjson.null or type(v) ~= 'string' then return nil end
  local y, mo, d, h, mi, sec =
    string.match(v, '^(%d%d%d%d)%-(%d%d)%-(%d%d)T(%d%d):(%d%d):(%d%d)%.%d%d%dZ$')
  if y == nil then return nil end
  mo = tonumber(mo); d = tonumber(d)
  h = tonumber(h); mi = tonumber(mi); sec = tonumber(sec)
  if mo < 1 or mo > 12 then return nil end
  if d < 1 or d > 31 then return nil end
  if h > 23 or mi > 59 or sec > 59 then return nil end
  -- Plausibility bound. Without it a future-dated value wins every comparison,
  -- is never replaced, and has its TTL refreshed forever.
  if maxIso ~= nil and v > maxIso then return nil end
  return v
end
local raw = redis.call('GET', KEYS[1])
local cand = cjson.decode(ARGV[1])
local cur = nil
if raw then
  local ok, decoded = pcall(cjson.decode, raw)
  -- A stored heartbeat whose completion timestamp is unusable is not a
  -- heartbeat we can order against; treat it as absent so this run replaces it.
  if ok and type(decoded) == 'table' and ts(decoded.at) ~= nil then cur = decoded end
end
if cur == nil then
  redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
  return 1
end
local out = {}
for k, v in pairs(cur) do out[k] = v end
-- recency: the later completion wins, so it never regresses
local ca = ts(cand.at)
local ua = ts(cur.at)
if ca ~= nil and (ua == nil or ca >= ua) then
  for k, v in pairs(cand) do out[k] = v end
  out.at = ca
  out.invokedAt = cur.invokedAt
  out.previousInvokedAt = cur.previousInvokedAt
end
-- cadence: ordered by INVOCATION, never by completion or arrival
local ci = ts(cand.invokedAt)
local ui = ts(cur.invokedAt)
local up = ts(cur.previousInvokedAt)
if ci ~= nil then
  if ui == nil then
    out.invokedAt = ci
    out.previousInvokedAt = ts(cand.previousInvokedAt)
  elseif ci > ui then
    out.invokedAt = ci
    out.previousInvokedAt = ui
  elseif ci < ui then
    out.invokedAt = ui
    if up == nil or ci > up then out.previousInvokedAt = ci end
  end
end
redis.call('SET', KEYS[1], cjson.encode(out), 'EX', ARGV[2])
return 1
`;

export async function recordReminderRunSuccess(
  heartbeat: ReminderHeartbeat,
): Promise<void> {
  try {
    const redis = getRedis();
    if (!redis) return;
    const maxPlausibleIso = new Date(
      Date.now() + REMINDER_FUTURE_TOLERANCE_MINUTES * 60_000,
    ).toISOString();
    await redis.eval(
      HEARTBEAT_MERGE_LUA,
      [REMINDER_HEARTBEAT_KEY],
      [
        JSON.stringify(heartbeat),
        String(HEARTBEAT_TTL_SECONDS),
        maxPlausibleIso,
      ],
    );
  } catch {
  }
}

export async function readReminderHeartbeat(): Promise<ReminderHeartbeat | null> {
  try {
    const redis = getRedis();
    if (!redis) return null;
    const raw = await redis.get<ReminderHeartbeat | string>(REMINDER_HEARTBEAT_KEY);
    if (!raw) return null;
    const hb = typeof raw === "string" ? (JSON.parse(raw) as ReminderHeartbeat) : raw;
    return hb && typeof hb.at === "string" ? hb : null;
  } catch {
    return null;
  }
}

export type ReminderSchedulerHealth =
  | "healthy"
  | "degraded"
  | "stale"
  | "missing";

export type ReminderCadenceEvidence = "measured" | "unavailable";

export type ReminderFailingAxis = "recency" | "cadence" | "both";

export type ReminderSchedulerStatus = {
  status: ReminderSchedulerHealth;
  lastSuccessAt: string | null;
  ageMinutes: number | null;
  invokedAt: string | null;
  previousInvokedAt: string | null;
  observedIntervalMinutes: number | null;
  cadenceEvidence: ReminderCadenceEvidence;
  failingAxis: ReminderFailingAxis | null;
  cadenceMinutes: number;
  degradedAfterMinutes: number;
  staleAfterMinutes: number;
};

const HEALTH_RANK: Record<ReminderSchedulerHealth, number> = {
  healthy: 0,
  degraded: 1,
  stale: 2,
  missing: 3,
};

function worseHealth(
  a: ReminderSchedulerHealth,
  b: ReminderSchedulerHealth,
): ReminderSchedulerHealth {
  return HEALTH_RANK[a] >= HEALTH_RANK[b] ? a : b;
}

function classifyElapsedMs(ms: number): ReminderSchedulerHealth {
  if (ms <= REMINDER_DEGRADED_AFTER_MINUTES * 60_000) return "healthy";
  if (ms <= REMINDER_STALE_AFTER_MINUTES * 60_000) return "degraded";
  return "stale";
}

export function computeReminderSchedulerStatus(
  heartbeat: ReminderHeartbeat | null,
  nowMs: number,
): ReminderSchedulerStatus {
  const base = {
    cadenceMinutes: CRON_INTERVAL_MINUTES,
    degradedAfterMinutes: REMINDER_DEGRADED_AFTER_MINUTES,
    staleAfterMinutes: REMINDER_STALE_AFTER_MINUTES,
  };
  const parsedRaw = heartbeat?.at ? Date.parse(heartbeat.at) : NaN;
  const futureHorizon = nowMs + REMINDER_FUTURE_TOLERANCE_MINUTES * 60_000;
  const parsed =
    !Number.isNaN(parsedRaw) && parsedRaw > futureHorizon ? NaN : parsedRaw;
  if (Number.isNaN(parsed)) {
    return {
      status: "missing",
      lastSuccessAt: null,
      ageMinutes: null,
      invokedAt: null,
      previousInvokedAt: null,
      observedIntervalMinutes: null,
      cadenceEvidence: "unavailable",
      failingAxis: null,
      ...base,
    };
  }
  const ageMs = Math.max(0, nowMs - parsed);
  const ageMinutes = Math.ceil(ageMs / 60000);

  const invRaw = heartbeat?.invokedAt;
  const prevInvRaw = heartbeat?.previousInvokedAt;
  const inHorizon = (ms: number): number =>
    !Number.isNaN(ms) && ms > futureHorizon ? NaN : ms;
  const invParsed = inHorizon(invRaw ? Date.parse(invRaw) : NaN);
  const prevInvParsed = inHorizon(prevInvRaw ? Date.parse(prevInvRaw) : NaN);
  const cadenceMeasured =
    !Number.isNaN(invParsed) &&
    !Number.isNaN(prevInvParsed) &&
    prevInvParsed <= invParsed;
  const intervalMs = cadenceMeasured
    ? Math.max(0, invParsed - prevInvParsed)
    : null;
  const observedIntervalMinutes =
    intervalMs === null ? null : Math.ceil(intervalMs / 60000);

  const recencyStatus = classifyElapsedMs(ageMs);
  const cadenceStatus = intervalMs === null ? null : classifyElapsedMs(intervalMs);
  const status =
    cadenceStatus === null ? recencyStatus : worseHealth(recencyStatus, cadenceStatus);

  const recencyFailed = recencyStatus !== "healthy";
  const cadenceFailed = cadenceStatus !== null && cadenceStatus !== "healthy";
  const failingAxis: ReminderFailingAxis | null =
    status === "healthy"
      ? null
      : recencyFailed && cadenceFailed
        ? "both"
        : cadenceFailed
          ? "cadence"
          : "recency";

  return {
    status,
    lastSuccessAt: heartbeat!.at,
    ageMinutes,
    invokedAt: invRaw && !Number.isNaN(invParsed) ? invRaw : null,
    previousInvokedAt: cadenceMeasured ? prevInvRaw! : null,
    observedIntervalMinutes,
    cadenceEvidence: cadenceMeasured ? "measured" : "unavailable",
    failingAxis,
    ...base,
  };
}

const REMINDER_SCHEDULER_DEGRADED_EVENT = "reminder_scheduler_degraded";
const REMINDER_SCHEDULER_STALE_EVENT = "reminder_scheduler_stale";
const REMINDER_SCHEDULER_MISSING_EVENT = "reminder_scheduler_missing";
const HEALTH_ALERT_ROUTE =
  "lib/cron/reminder-heartbeat:recordReminderSchedulerHealthAlert";

export type ReminderSchedulerHealthAlertResult = {
  status: ReminderSchedulerHealth;
  alerted: boolean;
  deduped: boolean;
};

export type ReminderSchedulerAlertEvent =
  | typeof REMINDER_SCHEDULER_DEGRADED_EVENT
  | typeof REMINDER_SCHEDULER_STALE_EVENT
  | typeof REMINDER_SCHEDULER_MISSING_EVENT;

export type ReminderSchedulerAlertPlan =
  | { shouldAlert: false; reason: "healthy" | "deduped" }
  | {
      shouldAlert: true;
      event: ReminderSchedulerAlertEvent;
      severity: "warning" | "critical";
    };

export function reminderSchedulerAlertEventFor(
  status: ReminderSchedulerHealth,
): ReminderSchedulerAlertEvent | null {
  switch (status) {
    case "healthy":
      return null;
    case "degraded":
      return REMINDER_SCHEDULER_DEGRADED_EVENT;
    case "stale":
      return REMINDER_SCHEDULER_STALE_EVENT;
    case "missing":
      return REMINDER_SCHEDULER_MISSING_EVENT;
  }
}

export type ReminderAlertSeverity = "warning" | "critical";

const SEVERITY_RANK: Record<ReminderAlertSeverity, number> = {
  warning: 0,
  critical: 1,
};

export function isAtLeastAsSevere(
  existing: ReminderAlertSeverity,
  desired: ReminderAlertSeverity,
): boolean {
  return SEVERITY_RANK[existing] >= SEVERITY_RANK[desired];
}

export type ExistingUnresolvedAlert = { severity: ReminderAlertSeverity } | null;

export function decideReminderSchedulerAlert(
  status: ReminderSchedulerStatus,
  existingUnresolved: ExistingUnresolvedAlert,
): ReminderSchedulerAlertPlan {
  const event = reminderSchedulerAlertEventFor(status.status);
  if (event === null) {
    return { shouldAlert: false, reason: "healthy" };
  }
  const severity: ReminderAlertSeverity =
    status.status === "degraded" ? "warning" : "critical";
  if (existingUnresolved && isAtLeastAsSevere(existingUnresolved.severity, severity)) {
    return { shouldAlert: false, reason: "deduped" };
  }
  return { shouldAlert: true, event, severity };
}

export function reminderSchedulerAlertSafeDetails(
  status: ReminderSchedulerStatus,
  nowMs: number,
): Record<string, unknown> {
  return {
    status: status.status,
    last_success_at: status.lastSuccessAt,
    age_minutes: status.ageMinutes,
    invoked_at: status.invokedAt,
    previous_invoked_at: status.previousInvokedAt,
    observed_interval_minutes: status.observedIntervalMinutes,
    cadence_evidence: status.cadenceEvidence,
    failing_axis: status.failingAxis,
    cadence_minutes: status.cadenceMinutes,
    degraded_after_minutes: status.degradedAfterMinutes,
    stale_after_minutes: status.staleAfterMinutes,
    checked_at: new Date(nowMs).toISOString(),
  };
}

function reminderSchedulerAlertMessage(
  status: ReminderSchedulerStatus,
): string {
  const remedy =
    "Check the external scheduler (cron-job.org), the CRON_SECRET configuration, and recent Vercel logs; resolve this alert after the scheduler is confirmed healthy.";
  if (status.status === "missing") {
    return `The external appointment-reminder scheduler has no recorded successful run (missing heartbeat). Appointment reminders may be silently stopped. ${remedy}`;
  }
  const cause =
    status.failingAxis === "cadence"
      ? `the last two successful runs were ${status.observedIntervalMinutes} minutes apart (the most recent was only ${status.ageMinutes} minutes ago, so the scheduler is still firing, just too slowly)`
      : status.failingAxis === "both"
        ? `the last successful run was ${status.ageMinutes} minutes ago AND the last two runs were ${status.observedIntervalMinutes} minutes apart`
        : `the last successful run was ${status.ageMinutes} minutes ago`;
  const impact =
    "The 2h reminder window is only as wide as twice the expected cadence, so at this rate some appointments can stop receiving a 2h reminder.";
  return status.status === "degraded"
    ? `The external appointment-reminder scheduler is not meeting its required cadence: ${cause}. ${impact} ${remedy}`
    : `The external appointment-reminder scheduler is failing its cadence contract: ${cause}. Appointment reminders may be delayed or stopped. ${remedy}`;
}

async function openSchedulerAlerts(admin: ReturnType<typeof createAdminClient>): Promise<{ severity: string }[]> {
  const { data, error } = await admin
    .from("ops_alerts")
    .select("severity")
    .in("event", [REMINDER_SCHEDULER_DEGRADED_EVENT, REMINDER_SCHEDULER_STALE_EVENT, REMINDER_SCHEDULER_MISSING_EVENT])
    .is("resolved_at", null);
  return error ? [] : (data ?? []);
}

export async function recordReminderSchedulerHealthAlert(
  nowMs: number = Date.now(),
): Promise<ReminderSchedulerHealthAlertResult> {
  const status = computeReminderSchedulerStatus(
    await readReminderHeartbeat(),
    nowMs,
  );
  if (status.status === "healthy") {
    return { status: "healthy", alerted: false, deduped: false };
  }
  const unhealthy: "degraded" | "stale" | "missing" = status.status;
  const event = reminderSchedulerAlertEventFor(unhealthy) as ReminderSchedulerAlertEvent;

  let existingUnresolved: ExistingUnresolvedAlert = null;
  try {
    const admin = createAdminClient();
    const { data: existing } = await admin
      .from("ops_alerts")
      .select("id, severity")
      .eq("event", event)
      .is("resolved_at", null);
    // Constraint: an open alert stands for the whole outage only while recovery closes these alerts.
    const sameOutage = jobHealthAlertsOn() ? await openSchedulerAlerts(admin) : [];
    const severities = [...(existing ?? []), ...sameOutage]
      .map((row) => (row as { severity?: string }).severity)
      .filter((s): s is ReminderAlertSeverity => s === "warning" || s === "critical");
    if (severities.length > 0) {
      existingUnresolved = {
        severity: severities.includes("critical") ? "critical" : "warning",
      };
    }
  } catch {
    existingUnresolved = null;
  }

  const plan = decideReminderSchedulerAlert(status, existingUnresolved);
  if (!plan.shouldAlert) {
    return {
      status: status.status,
      alerted: false,
      deduped: plan.reason === "deduped",
    };
  }

  await recordOpsAlert({
    severity: plan.severity,
    event: plan.event,
    message: reminderSchedulerAlertMessage(status),
    route: HEALTH_ALERT_ROUTE,
    safeDetails: reminderSchedulerAlertSafeDetails(status, nowMs),
  });
  return { status: status.status, alerted: true, deduped: false };
}
