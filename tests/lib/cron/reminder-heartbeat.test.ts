import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createReminderScanCoordinator,
  runReminderScanBatch,
  ReminderScanReadFailure,
  REMINDER_SCAN_PASSES,
  REMINDER_SCAN_TTL_SECONDS,
  type ReminderScanCursor,
  type ReminderScanPass,
  type ReminderScanRedis,
} from "@/lib/cron/reminder-scan-coordinator";
import {
  computeReminderSchedulerStatus,
  decideReminderSchedulerAlert,
  reminderSchedulerAlertEventFor,
  reminderSchedulerAlertSafeDetails,
  isAtLeastAsSevere,
  mergeReminderHeartbeat,
  REMINDER_DEGRADED_AFTER_MINUTES,
  REMINDER_STALE_AFTER_MINUTES,
  REMINDER_FUTURE_TOLERANCE_MINUTES,
  type ExistingUnresolvedAlert,
  type ReminderHeartbeat,
  type ReminderSchedulerAlertPlan,
  type ReminderSchedulerHealth,
  type ReminderSchedulerStatus,
} from "@/lib/cron/reminder-heartbeat";
import { CRON_INTERVAL_MINUTES } from "@/lib/cron/reminder-schedule";
const NOW = Date.parse("2026-06-26T12:00:00.000Z");
const MIN = 60_000;
const DEG = REMINDER_DEGRADED_AFTER_MINUTES;
const STALE = REMINDER_STALE_AFTER_MINUTES;
const iso = (ms: number) => new Date(ms).toISOString();
const ago = (m: number): ReminderHeartbeat => ({ at: iso(NOW - m * MIN) });
const T = (hhmm: string, ss = "00") => `2026-08-13T${hhmm}:${ss}.000Z`;
const M = (hhmm: string, ss = "00") => Date.parse(T(hhmm, ss));
const beat = (lastSuccess: string, previousSuccess?: string): ReminderHeartbeat => ({
  at: T(lastSuccess),
  invokedAt: T(lastSuccess),
  ...(previousSuccess ? { previousInvokedAt: T(previousSuccess) } : {}),
});
const T0 = M("09:00");
const interval = (deltaMs: number): ReminderHeartbeat => ({
  at: iso(T0),
  invokedAt: iso(T0),
  previousInvokedAt: iso(T0 - deltaMs),
});
const FAR = "2099-01-01T00:00:00.000Z";
const NOW2 = M("10:17");
const good: ReminderHeartbeat = { at: T("10:16"), invokedAt: T("10:15") };
const PII =
  /cron_secret|authorization|bearer|email|phone|\bname\b|client|token|message|body|reminder_text/i;
describe("health thresholds derive from the shipped cadence contract", () => {
  it("degraded = 2x cadence, stale = 3x cadence: 30 / 45 for the 15-minute contract", () => {
    expect(CRON_INTERVAL_MINUTES).toBe(15);
    expect(DEG).toBe(CRON_INTERVAL_MINUTES * 2);
    expect(STALE).toBe(CRON_INTERVAL_MINUTES * 3);
    expect(DEG).toBe(30);
    expect(STALE).toBe(45);
    expect(DEG).toBeLessThan(STALE);
    expect(REMINDER_FUTURE_TOLERANCE_MINUTES).toBeGreaterThan(0);
  });
});
type StatusCase = {
  name: string;
  hb: ReminderHeartbeat | null;
  now: number;
  expected: Partial<ReminderSchedulerStatus>;
};
const row = (
  name: string,
  hb: ReminderHeartbeat | null,
  now: number,
  expected: Partial<ReminderSchedulerStatus>,
): StatusCase => ({ name, hb, now, expected });
describe("computeReminderSchedulerStatus", () => {
  it.each<StatusCase>([
    row("healthy for a recent success", ago(10), NOW, {
      status: "healthy",
      ageMinutes: 10,
      lastSuccessAt: ago(10).at,
    }),
    row("healthy exactly at the degraded boundary", ago(DEG), NOW, {
      status: "healthy",
      ageMinutes: DEG,
    }),
    row("DEGRADED one minute past the degraded boundary", ago(DEG + 1), NOW, {
      status: "degraded",
    }),
    row("degraded exactly at the stale boundary", ago(STALE), NOW, { status: "degraded" }),
    row("stale one minute past the stale boundary", ago(STALE + 1), NOW, { status: "stale" }),
    row("stale for a long-ago success", ago(180), NOW, { status: "stale" }),
    row("missing, with no failing axis, when there is no heartbeat", null, NOW, {
      status: "missing",
      lastSuccessAt: null,
      ageMinutes: null,
      failingAxis: null,
    }),
    row("missing for an unparseable timestamp", { at: "not-a-timestamp" }, NOW, {
      status: "missing",
    }),
    row("missing for an empty timestamp", { at: "" }, NOW, { status: "missing" }),
    row("never a negative age (clock skew)", ago(-5), NOW, { ageMinutes: 0, status: "healthy" }),
    row("always reports the cadence + both thresholds", ago(1), NOW, {
      cadenceMinutes: CRON_INTERVAL_MINUTES,
      degradedAfterMinutes: DEG,
      staleAfterMinutes: STALE,
    }),
    row("40-min cadence, recency alone at 08:00 reads healthy", beat("07:50"), M("08:00"), {
      ageMinutes: 10,
      status: "healthy",
    }),
    row("40-min cadence, recency alone at 09:00 reads healthy", beat("08:30"), M("09:00"), {
      ageMinutes: 30,
      status: "healthy",
    }),
    row("40-min cadence, recency alone at 09:30 reads healthy", beat("09:10"), M("09:30"), {
      ageMinutes: 20,
      status: "healthy",
    }),
    row("40-min cadence with evidence at 08:00 is degraded", beat("07:50", "07:10"), M("08:00"), {
      observedIntervalMinutes: 40,
      cadenceEvidence: "measured",
      status: "degraded",
    }),
    row("C2 age 30 + interval 40 => degraded", beat("08:30", "07:50"), M("09:00"), {
      ageMinutes: 30,
      observedIntervalMinutes: 40,
      cadenceEvidence: "measured",
      status: "degraded",
    }),
    row("40-min cadence with evidence at 09:30 is degraded", beat("09:10", "08:30"), M("09:30"), {
      observedIntervalMinutes: 40,
      cadenceEvidence: "measured",
      status: "degraded",
    }),
    row("C1 age 10 + interval 15 => healthy", beat("09:00", "08:45"), M("09:10"), {
      ageMinutes: 10,
      observedIntervalMinutes: 15,
      status: "healthy",
      failingAxis: null,
    }),
    row("C3 age 10 + interval 40 => degraded on cadence", beat("09:00", "08:20"), M("09:10"), {
      ageMinutes: 10,
      observedIntervalMinutes: 40,
      status: "degraded",
      failingAxis: "cadence",
    }),
    row("C4 age 10 + interval 46 => stale", beat("09:00", "08:14"), M("09:10"), {
      ageMinutes: 10,
      observedIntervalMinutes: 46,
      status: "stale",
    }),
    row("C5 age 31 + interval 15 => degraded", beat("08:29", "08:14"), M("09:00"), {
      ageMinutes: 31,
      observedIntervalMinutes: 15,
      status: "degraded",
    }),
    row("C6 age 46 + interval 15 => stale", beat("08:14", "07:59"), M("09:00"), {
      ageMinutes: 46,
      observedIntervalMinutes: 15,
      status: "stale",
    }),
    row("a healthy cadence never rescues bad recency", beat("08:00", "07:45"), M("09:00"), {
      observedIntervalMinutes: 15,
      status: "stale",
      failingAxis: "recency",
    }),
    row("good recency never rescues a bad cadence", beat("09:00", "08:00"), M("09:05"), {
      status: "stale",
    }),
    row("both-bad is attributed to both", beat("08:00", "07:00"), M("09:00"), {
      failingAxis: "both",
    }),
    row("C7 old heartbeat shape is healthy on recency", beat("09:00"), M("09:10"), {
      status: "healthy",
      observedIntervalMinutes: null,
      previousInvokedAt: null,
      cadenceEvidence: "unavailable",
    }),
    row("C7 old heartbeat shape is stale on recency", beat("08:00"), M("09:00"), {
      status: "stale",
      cadenceEvidence: "unavailable",
      failingAxis: "recency",
    }),
    row(
      "C7b an old-shape heartbeat with extra keys still works",
      { at: T("09:00"), emailAttempted: 3, smsFailed: 0 },
      M("09:10"),
      { status: "healthy", cadenceEvidence: "unavailable" },
    ),
    row(
      "C8 unparseable previousInvokedAt fabricates no interval",
      { at: T("09:00"), previousInvokedAt: "not-a-timestamp" },
      M("09:10"),
      { observedIntervalMinutes: null, cadenceEvidence: "unavailable", status: "healthy" },
    ),
    row(
      "C8 empty previousInvokedAt fabricates no interval",
      { at: T("09:00"), previousInvokedAt: "" },
      M("09:10"),
      { observedIntervalMinutes: null, cadenceEvidence: "unavailable", status: "healthy" },
    ),
    row(
      "C8b a FUTURE-dated previousInvokedAt is corrupt, not a 0-minute interval",
      { at: T("09:00"), previousInvokedAt: T("09:30") },
      M("09:10"),
      { observedIntervalMinutes: null, cadenceEvidence: "unavailable" },
    ),
    row("cadence interval exactly 30:00 is healthy", interval(30 * MIN), T0 + MIN, {
      observedIntervalMinutes: 30,
      status: "healthy",
    }),
    row("cadence interval 30:01 is degraded", interval(30 * MIN + 1_000), T0 + MIN, {
      observedIntervalMinutes: 31,
      status: "degraded",
    }),
    row("cadence interval 30:29 displays 31, degraded", interval(30 * MIN + 29_000), T0 + MIN, {
      observedIntervalMinutes: 31,
      status: "degraded",
    }),
    row("cadence interval 29:59 is still healthy", interval(29 * MIN + 59_000), T0 + MIN, {
      status: "healthy",
    }),
    row("cadence interval exactly 45:00 is degraded", interval(45 * MIN), T0 + MIN, {
      observedIntervalMinutes: 45,
      status: "degraded",
    }),
    row("cadence interval 45:01 is stale", interval(45 * MIN + 1_000), T0 + MIN, {
      observedIntervalMinutes: 46,
      status: "stale",
    }),
    row("cadence interval 45:29 is stale", interval(45 * MIN + 29_000), T0 + MIN, {
      status: "stale",
    }),
    row("recency age exactly 30:00 is healthy", { at: iso(T0) }, T0 + 30 * MIN, {
      status: "healthy",
    }),
    row("recency age 30:29 is degraded", { at: iso(T0) }, T0 + 30 * MIN + 29_000, {
      status: "degraded",
    }),
    row("recency age exactly 45:00 is degraded", { at: iso(T0) }, T0 + 45 * MIN, {
      status: "degraded",
    }),
    row("recency age 45:29 is stale", { at: iso(T0) }, T0 + 45 * MIN + 29_000, {
      status: "stale",
    }),
    row(
      "a 31-minute scheduler interval is degraded though completions are 30 apart",
      { at: T("10:32"), invokedAt: T("10:31"), previousInvokedAt: T("10:00") },
      M("10:33"),
      { observedIntervalMinutes: 31, status: "degraded" },
    ),
    row(
      "invocations exactly 30 min apart are healthy even with very different durations",
      { at: T("10:30", "10"), invokedAt: T("10:30"), previousInvokedAt: T("10:00") },
      M("10:31"),
      { observedIntervalMinutes: 30, status: "healthy" },
    ),
    row(
      "a slow run cannot fabricate a slow scheduler",
      { at: T("10:15", "10"), invokedAt: T("10:15"), previousInvokedAt: T("10:00") },
      M("10:16"),
      { observedIntervalMinutes: 15, status: "healthy" },
    ),
    row("a legacy heartbeat (no invocation) has no cadence", { at: T("10:30") }, M("10:31"), {
      cadenceEvidence: "unavailable",
      observedIntervalMinutes: null,
      status: "healthy",
    }),
    row(
      "an invocation-bearing heartbeat with no predecessor is still unavailable",
      { at: T("10:30"), invokedAt: T("10:29") },
      M("10:31"),
      { cadenceEvidence: "unavailable", invokedAt: T("10:29"), previousInvokedAt: null },
    ),
    row("a far-future heartbeat reports missing, not healthy", { at: FAR }, NOW2, {
      status: "missing",
    }),
    row(
      "a far-future invokedAt cannot fabricate cadence evidence",
      { at: T("10:16"), invokedAt: FAR, previousInvokedAt: T("10:00") },
      NOW2,
      { cadenceEvidence: "unavailable", observedIntervalMinutes: null },
    ),
    row("modest clock skew inside the tolerance is accepted", { at: iso(NOW2 + MIN) }, NOW2, {
      status: "healthy",
      ageMinutes: 0,
    }),
    row(
      "skew beyond the named tolerance reports missing",
      { at: iso(NOW2 + (REMINDER_FUTURE_TOLERANCE_MINUTES + 1) * MIN) },
      NOW2,
      { status: "missing" },
    ),
  ])("$name", ({ hb, now, expected }) => {
    expect(computeReminderSchedulerStatus(hb, now)).toMatchObject(expected);
  });
  it("reports degraded across the whole 31-45 minute band", () => {
    for (let age = DEG + 1; age <= STALE; age++) {
      expect(computeReminderSchedulerStatus(ago(age), NOW).status).toBe("degraded");
    }
  });
  it("completion spacing of exactly 30 does not rescue a 31-minute invocation interval", () => {
    expect((M("10:32") - M("10:02")) / 60000).toBe(30);
  });
  it("why ordering and parsing alone are not enough to trust a stored timestamp", () => {
    expect(T("10:16") >= "not-a-date").toBe(false);
    expect("9999-99-99T99:99:99.000Z" >= T("10:16")).toBe(true);
    expect(FAR >= T("10:16")).toBe(true);
    expect(Math.max(0, Math.ceil((NOW2 - Date.parse(FAR)) / 60000))).toBe(0);
    expect(Number.isNaN(Date.parse("9999-12-31T24:59:59.000Z"))).toBe(true);
    expect(Number.isNaN(Date.parse("2026-08-13T24:00:00.000Z"))).toBe(false);
    expect(new Date(Date.UTC(2026, 7, 13, 24, 0, 0)).toISOString()).toBe(
      "2026-08-14T00:00:00.000Z",
    );
  });
});
const statusOf = (s: ReminderSchedulerHealth): ReminderSchedulerStatus =>
  computeReminderSchedulerStatus(
    s === "missing"
      ? null
      : ago(s === "healthy" ? 10 : s === "degraded" ? DEG + 1 : STALE + 60),
    NOW,
  );
describe("statusOf helper actually produces the state it claims (non-vacuity)", () => {
  it.each(["healthy", "degraded", "stale", "missing"] as const)("%s", (state) => {
    expect(statusOf(state).status).toBe(state);
  });
});
describe("alert planning", () => {
  it("maps every unhealthy state to a distinct event, healthy to none", () => {
    expect(reminderSchedulerAlertEventFor("healthy")).toBeNull();
    expect(reminderSchedulerAlertEventFor("degraded")).toBe("reminder_scheduler_degraded");
    expect(reminderSchedulerAlertEventFor("stale")).toBe("reminder_scheduler_stale");
    expect(reminderSchedulerAlertEventFor("missing")).toBe("reminder_scheduler_missing");
    const events = (["degraded", "stale", "missing"] as const).map(reminderSchedulerAlertEventFor);
    expect(new Set(events).size).toBe(3);
  });
  it("severity ordering is explicit: warning < critical", () => {
    expect(isAtLeastAsSevere("critical", "warning")).toBe(true);
    expect(isAtLeastAsSevere("critical", "critical")).toBe(true);
    expect(isAtLeastAsSevere("warning", "warning")).toBe(true);
    expect(isAtLeastAsSevere("warning", "critical")).toBe(false);
  });
  const warning = { severity: "warning" } as const;
  const critical = { severity: "critical" } as const;
  it.each<{
    name: string;
    state: ReminderSchedulerHealth;
    open: ExistingUnresolvedAlert;
    expected: ReminderSchedulerAlertPlan;
  }>([
    {
      name: "healthy never alerts",
      state: "healthy",
      open: null,
      expected: { shouldAlert: false, reason: "healthy" },
    },
    {
      name: "degraded + nothing open -> one warning",
      state: "degraded",
      open: null,
      expected: { shouldAlert: true, event: "reminder_scheduler_degraded", severity: "warning" },
    },
    {
      name: "stale + nothing open -> one CRITICAL",
      state: "stale",
      open: null,
      expected: { shouldAlert: true, event: "reminder_scheduler_stale", severity: "critical" },
    },
    {
      name: "missing + nothing open -> one critical",
      state: "missing",
      open: null,
      expected: { shouldAlert: true, event: "reminder_scheduler_missing", severity: "critical" },
    },
    {
      name: "D1 degraded warning + open degraded warning -> dedupe",
      state: "degraded",
      open: warning,
      expected: { shouldAlert: false, reason: "deduped" },
    },
    {
      name: "D3 stale critical + open critical -> dedupe",
      state: "stale",
      open: critical,
      expected: { shouldAlert: false, reason: "deduped" },
    },
    {
      name: "D5 missing critical + open critical -> dedupe",
      state: "missing",
      open: critical,
      expected: { shouldAlert: false, reason: "deduped" },
    },
    {
      name: "D4 stale critical + open LEGACY warning -> records the critical escalation",
      state: "stale",
      open: warning,
      expected: { shouldAlert: true, event: "reminder_scheduler_stale", severity: "critical" },
    },
    {
      name: "D4b missing critical + open legacy warning -> records the critical escalation",
      state: "missing",
      open: warning,
      expected: { shouldAlert: true, event: "reminder_scheduler_missing", severity: "critical" },
    },
    {
      name: "degraded warning + open critical -> dedupe (never downgrade-spam)",
      state: "degraded",
      open: critical,
      expected: { shouldAlert: false, reason: "deduped" },
    },
  ])("$name", ({ state, open, expected }) => {
    expect(decideReminderSchedulerAlert(statusOf(state), open)).toEqual(expected);
  });
});
describe("reminderSchedulerAlertSafeDetails is non-sensitive", () => {
  it("carries exactly the safe timing keys, nothing else", () => {
    const details = reminderSchedulerAlertSafeDetails(statusOf("stale"), NOW);
    expect(Object.keys(details).sort()).toEqual([
      "age_minutes",
      "cadence_evidence",
      "cadence_minutes",
      "checked_at",
      "degraded_after_minutes",
      "failing_axis",
      "invoked_at",
      "last_success_at",
      "observed_interval_minutes",
      "previous_invoked_at",
      "stale_after_minutes",
      "status",
    ]);
    expect(details).toMatchObject({
      status: "stale",
      cadence_minutes: CRON_INTERVAL_MINUTES,
      degraded_after_minutes: DEG,
      stale_after_minutes: STALE,
      checked_at: iso(NOW),
    });
  });
  const measured = computeReminderSchedulerStatus(beat("09:00", "08:20"), M("09:10"));
  const unmeasured = computeReminderSchedulerStatus(beat("09:00"), M("09:10"));
  it.each<{ name: string; status: ReminderSchedulerStatus; expected: Record<string, unknown> }>([
    {
      name: "degraded reports its own age",
      status: statusOf("degraded"),
      expected: { status: "degraded", age_minutes: DEG + 1 },
    },
    {
      name: "missing reports null last_success_at + age (no fabricated values)",
      status: statusOf("missing"),
      expected: { status: "missing", last_success_at: null, age_minutes: null },
    },
    {
      name: "measured cadence carries the interval scalars and failing axis",
      status: measured,
      expected: {
        observed_interval_minutes: 40,
        previous_invoked_at: T("08:20"),
        cadence_evidence: "measured",
        failing_axis: "cadence",
      },
    },
    {
      name: "absent cadence evidence reports nulls rather than invented values",
      status: unmeasured,
      expected: {
        observed_interval_minutes: null,
        previous_invoked_at: null,
        cadence_evidence: "unavailable",
      },
    },
  ])("$name", ({ status, expected }) => {
    expect(reminderSchedulerAlertSafeDetails(status, M("09:10"))).toMatchObject(expected);
  });
  it.each<{ name: string; status: ReminderSchedulerStatus }>([
    { name: "degraded", status: statusOf("degraded") },
    { name: "stale", status: statusOf("stale") },
    { name: "missing", status: statusOf("missing") },
    { name: "measured cadence", status: measured },
  ])("$name contains no secret / PII / reminder-content keys or values", ({ status }) => {
    expect(JSON.stringify(reminderSchedulerAlertSafeDetails(status, NOW))).not.toMatch(PII);
  });
});
describe("P2-B: monotonic heartbeat merge", () => {
  const run = (invoked: string, completed: string): ReminderHeartbeat => ({
    at: T(completed),
    invokedAt: T(invoked),
  });
  const A = run("10:00", "10:02");
  const B = run("10:15", "10:16");
  it("RACE 1: an older invocation arriving late or in order yields the same cadence point", () => {
    for (const merged of [
      mergeReminderHeartbeat(mergeReminderHeartbeat(null, B), A),
      mergeReminderHeartbeat(mergeReminderHeartbeat(null, A), B),
    ]) {
      expect(merged.invokedAt).toBe(T("10:15"));
      expect(merged.previousInvokedAt).toBe(T("10:00"));
    }
  });
  it("RACE 2: cadence is 15 min regardless of which run finished first", () => {
    const slowA = run("10:00", "10:20");
    const merged = mergeReminderHeartbeat(mergeReminderHeartbeat(null, B), slowA);
    const s = computeReminderSchedulerStatus(merged, M("10:21"));
    expect(s.observedIntervalMinutes).toBe(15);
    expect(s.status).toBe("healthy");
    expect(merged.at).toBe(T("10:20"));
  });
  it("RACE 2b: recency never moves backwards when an older completion arrives late", () => {
    expect(mergeReminderHeartbeat(mergeReminderHeartbeat(null, B), A).at).toBe(T("10:16"));
  });
  it("RACE 3: replaying the same update is non-regressive", () => {
    const once = mergeReminderHeartbeat(mergeReminderHeartbeat(null, A), B);
    const thrice = mergeReminderHeartbeat(mergeReminderHeartbeat(once, B), B);
    expect(thrice.at).toBe(once.at);
    expect(thrice.invokedAt).toBe(once.invokedAt);
    expect(thrice.previousInvokedAt).toBe(once.previousInvokedAt);
  });
  it("RACE 4: an absent current value still records the new success", () => {
    const fromNothing = mergeReminderHeartbeat(null, B);
    expect(fromNothing.at).toBe(T("10:16"));
    expect(fromNothing.invokedAt).toBe(T("10:15"));
  });
  it("a legacy stored value (no invocation) is upgraded by the first new run", () => {
    const merged = mergeReminderHeartbeat({ at: T("10:00") }, B);
    expect(merged.invokedAt).toBe(T("10:15"));
    expect(merged.previousInvokedAt).toBeUndefined();
    expect(computeReminderSchedulerStatus(merged, M("10:17")).cadenceEvidence).toBe(
      "unavailable",
    );
  });
  it("an out-of-order arrival improves the predecessor when it is closer", () => {
    const stored = { at: T("10:31"), invokedAt: T("10:30"), previousInvokedAt: T("10:00") };
    const merged = mergeReminderHeartbeat(stored, B);
    expect(merged.invokedAt).toBe(T("10:30"));
    expect(merged.previousInvokedAt).toBe(T("10:15"));
  });
  it("a far-older straggler does not worsen a good predecessor", () => {
    const stored = { at: T("10:31"), invokedAt: T("10:30"), previousInvokedAt: T("10:15") };
    const merged = mergeReminderHeartbeat(stored, run("10:00", "10:01"));
    expect(merged.previousInvokedAt).toBe(T("10:15"));
  });
});
describe("P2: a corrupt, impossible or implausibly future stored heartbeat is replaced", () => {
  it.each<{ name: string; stored: ReminderHeartbeat; nowMs?: number }>([
    { name: "a corrupt `at`", stored: { at: "not-a-date" } },
    {
      name: "a corrupt `at` AND `invokedAt`",
      stored: { at: "not-a-date", invokedAt: "not-a-date" },
    },
    {
      name: "a valid `at` with a corrupt `invokedAt`",
      stored: { at: T("10:00"), invokedAt: "not-a-date" },
    },
    { name: "an impossible 9999-99-99 `at`", stored: { at: "9999-99-99T99:99:99.000Z" } },
    { name: "a month-13 `at`", stored: { at: "2026-13-01T00:00:00.000Z" } },
    { name: "a month-0 `at`", stored: { at: "2026-00-10T00:00:00.000Z" } },
    { name: "a day-0 `at`", stored: { at: "2026-08-00T00:00:00.000Z" } },
    { name: "an hour-25 `at`", stored: { at: "2026-08-13T25:00:00.000Z" } },
    { name: "a minute-60 `at`", stored: { at: "2026-08-13T10:60:00.000Z" } },
    { name: "a second-60 `at`", stored: { at: "2026-08-13T10:00:60.000Z" } },
    {
      name: "an impossible `invokedAt`",
      stored: { at: T("10:00"), invokedAt: "9999-99-99T99:99:99.000Z" },
    },
    { name: "a Date.parse-rejected hour-24 `at`", stored: { at: "9999-12-31T24:59:59.000Z" } },
    {
      name: "a future hour-24 instant",
      stored: { at: "2026-08-13T24:00:00.000Z" },
      nowMs: NOW2,
    },
    { name: "a far-future `at`", stored: { at: FAR }, nowMs: NOW2 },
    { name: "a genuinely valid older `at` (no over-correction)", stored: { at: T("10:00") } },
  ])("$name is replaced by a successful run and health recovers", ({ stored, nowMs }) => {
    const merged = mergeReminderHeartbeat(stored, good, nowMs);
    expect(merged.at).toBe(T("10:16"));
    expect(merged.invokedAt).toBe(T("10:15"));
    expect(computeReminderSchedulerStatus(merged, NOW2).status).not.toBe("missing");
  });
  it("a corrupt `previousInvokedAt` does not poison the cadence axis", () => {
    const merged = mergeReminderHeartbeat(
      { at: T("10:00"), invokedAt: T("10:00"), previousInvokedAt: "junk" },
      good,
    );
    expect(merged.invokedAt).toBe(T("10:15"));
    expect(merged.previousInvokedAt).toBe(T("10:00"));
    expect(computeReminderSchedulerStatus(merged, NOW2).observedIntervalMinutes).toBe(15);
  });
});
type ScanRow = { id: string; starts_at: string; eligible: boolean };
type ScanOutcome = { kind: "processed" | "skipped" | "claim_unavailable"; attempted: boolean };
function scanFixture() {
  let clock = NOW;
  let tokens = 0;
  const values = new Map<string, string>([["reminder_scan:v1:rotation", JSON.stringify({version:1,next:"email24h",known:[]})]]);
  const expires = new Map<string, number>();
  const scripts: string[] = [];
  const get = (key: string) => {
    if ((expires.get(key) ?? Infinity) <= clock) { values.delete(key); expires.delete(key); }
    return values.get(key);
  };
  let failSave = false;
  let delaySave = 0;
  const redis: ReminderScanRedis = {
    async set(key, value, options) {
      if (get(key) !== undefined) return null;
      values.set(key, value); expires.set(key, clock + options.ex * 1000); return "OK";
    },
    async eval(script, keys, args) {
      scripts.push(script);
      const owned = get(keys[0]) === args[0];
      if (script.includes("return {0,''}")) return owned ? [1, get(keys[1]) ?? ""] : [0, ""];
      if (!owned) return 0;
      if (keys.length === 3) {
        if (failSave) throw new Error("PRIVATE Redis unavailable");
        clock += delaySave;
        values.set(keys[1], String(args[1])); expires.set(keys[1], Number(args[2]));
        if (!get(keys[1])) return 0;
        values.set(keys[2], String(args[3])); expires.set(keys[2], clock + Number(args[4]) * 1000);
        expires.set(keys[0], clock + Number(args[5]) * 1000); return 1;
      }
      if (script.includes("'del'")) { values.delete(keys[0]); expires.delete(keys[0]); return 1; }
      expires.set(keys[0], clock + Number(args[1]) * 1000); return 1;
    },
  };
  const coordinator = createReminderScanCoordinator(redis, () => `owner-${++tokens}`);
  const rows: Record<ReminderScanPass, ScanRow[]> = { email24h: [], email2h: [], sms24h: [], sms2h: [] };
  const sent = new Set<string>();
  const readPage = vi.fn(async (pass: ReminderScanPass, q: { startIso: string; endIso: string; after: ReminderScanCursor | null; limit: number }) => rows[pass]
    .filter((row) => !sent.has(`${pass}:${row.id}`) && Date.parse(row.starts_at) >= Date.parse(q.startIso) && Date.parse(row.starts_at) <= Date.parse(q.endIso) &&
      (!q.after || Date.parse(row.starts_at) > Date.parse(q.after.startsAt) || (row.starts_at === q.after.startsAt && row.id > q.after.id)))
    .slice(0, q.limit));
  const handle = vi.fn(async (pass: ReminderScanPass, row: ScanRow): Promise<ScanOutcome> => {
    if (!row.eligible) return { kind: "skipped", attempted: false };
    sent.add(`${pass}:${row.id}`); return { kind: "processed", attempted: true };
  });
  const run = () => runReminderScanBatch({ coordinator, readPage, handle, now: () => clock });
  const populate = (pass: ReminderScanPass, count: number, eligibleIndex = -1) => {
    rows[pass] = Array.from({ length: count }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      starts_at: new Date(clock + (pass.endsWith("24h") ? 24 : 2) * 60 * 60_000).toISOString(),
      eligible: i === eligibleIndex,
    }));
  };
  const timeoutReads = (when: (call: number, limit: number) => boolean) => {
    const original = readPage.getMockImplementation()!;
    let calls = 0;
    readPage.mockImplementation(async (...args) => {
      if (when(++calls, args[1].limit)) throw new ReminderScanReadFailure(undefined, true);
      return original(...args);
    });
  };
  return { coordinator, redis, rows, sent, readPage, handle, run, populate, values, expires, scripts, timeoutReads, now: () => clock, advance: (ms: number) => { clock += ms; }, failSave: () => { failSave = true; }, delaySave: (ms: number) => { delaySave = ms; } };
}
describe("#995 unwired bounded scan/coordinator proposal", () => {
  it("bounds every batch and reaches the eligible tail across invocations without restarting its 1000-row skipped prefix", async () => {
    const f = scanFixture(); f.populate("email24h", 1001, 1000);
    let sentTail = false;
    for (let i = 0; i < 6; i++) {
      const result = await f.run();
      expect(result.scanned).toBeLessThanOrEqual(200);
      expect(result.queries).toBeLessThanOrEqual(8);
      expect(JSON.stringify(result)).not.toContain("00000000-");
      if (f.sent.size) sentTail = true;
    }
    expect(sentTail).toBe(true);
    expect(f.sent.size).toBe(1);
    expect(f.handle.mock.calls.slice(0, 1001).map((call) => call[1].id)).toEqual(f.rows.email24h.map((row) => row.id));
  });
  it("gives all four passes a turn within the global 200-row budget", async () => {
    const f = scanFixture();
    for (const pass of REMINDER_SCAN_PASSES) f.populate(pass, 1001);
    const result = await f.run();
    expect(result).toMatchObject({ kind: "partial", scanned: 200, queries: 4 });
    expect(f.readPage.mock.calls.map((call) => call[0])).toEqual([...REMINDER_SCAN_PASSES]);
    expect([...new Set(f.handle.mock.calls.map((call) => call[0]))]).toEqual([...REMINDER_SCAN_PASSES]);
    expect([...f.values.keys()].filter((key) => key.includes("checkpoint:"))).toHaveLength(4);
    expect([...f.values.keys()].some((key) => key.includes("last_success"))).toBe(false);
    expect([...f.values.values()].reduce((bytes, value) => bytes + Buffer.byteLength(value), 0)).toBeLessThanOrEqual(2048);
  });
  it("revisits a temporarily skipped row after completing the finite sweep", async () => {
    const f = scanFixture(); f.populate("email24h", 2, 1);
    expect((await f.run()).kind).toBe("complete");
    f.rows.email24h[0].eligible = true;
    expect((await f.run()).kind).toBe("complete");
    expect(f.sent.size).toBe(2);
    expect(f.handle.mock.calls.filter((call) => call[1].id === f.rows.email24h[0].id)).toHaveLength(2);
  });
  it("checkpoints only the processed prefix when a deadline stops halfway through a fetched page", async () => {
    const f = scanFixture(); f.populate("email24h", 50);
    f.handle.mockImplementationOnce(async () => { f.advance(26_000); return { kind: "skipped", attempted: false }; });
    expect(await f.run()).toMatchObject({ kind: "partial", reason: "deadline", scanned: 1 });
    const key = "reminder_scan:v1:checkpoint:email24h";
    expect(JSON.parse(f.values.get(key)!).after.id).toBe(f.rows.email24h[0].id);
    await f.run();
    expect(f.handle.mock.calls.map((call) => call[1].id)).toEqual(f.rows.email24h.map((row) => row.id));
  });
  it("stops on explicit claim outage, preserves the prior cursor, and rotates past the failed pass next invocation", async () => {
    const f = scanFixture();
    for (const pass of REMINDER_SCAN_PASSES) f.populate(pass, 1001);
    f.handle.mockImplementationOnce(async () => ({ kind: "claim_unavailable", attempted: false }));
    expect(await f.run()).toMatchObject({ kind: "unavailable", reason: "claim_unavailable", scanned: 1, queries: 1 });
    expect(f.handle).toHaveBeenCalledTimes(1);
    f.readPage.mockClear();
    await f.run();
    expect(f.readPage.mock.calls[0][0]).toBe("email2h");
    const email24Read = f.readPage.mock.calls.find((call) => call[0] === "email24h");
    expect(email24Read).toBeDefined();
    expect(email24Read![1].after).toBeNull();
  });
  it("retries an unavailable 2h claim before its tail on the next fire while the candidate remains inside the current window", async () => {
    const f = scanFixture(); f.populate("sms2h", 3, 1);
    const [prefix, target, tail] = f.rows.sms2h;
    let unavailable = true;
    f.handle.mockImplementation(async (pass, row) => {
      if (row.id === target.id && unavailable) {
        unavailable = false;
        return { kind: "claim_unavailable", attempted: false };
      }
      if (row.id === target.id) {
        f.sent.add(`${pass}:${row.id}`);
        return { kind: "processed", attempted: true };
      }
      return { kind: "skipped", attempted: false };
    });
    expect(await f.run()).toMatchObject({ kind: "unavailable", reason: "claim_unavailable", attempted: 0 });
    expect(f.handle.mock.calls.map((call) => call[1].id)).toEqual([prefix.id, target.id]);
    expect(JSON.parse(f.values.get("reminder_scan:v1:checkpoint:sms2h")!).after.id).toBe(prefix.id);
    f.advance(15 * 60_000);
    f.handle.mockClear(); f.readPage.mockClear();
    const recovered = await f.run();
    expect(recovered).toMatchObject({ kind: "complete", attempted: 1, coverageUnconfirmed: false });
    expect(f.readPage.mock.calls[0][0]).toBe("email24h");
    expect(f.handle.mock.calls.map((call) => call[1].id)).toEqual([target.id, tail.id]);
    expect(f.sent).toContain(`sms2h:${target.id}`);
    expect(f.handle.mock.calls.filter((call) => call[1].id === prefix.id)).toHaveLength(0);
  });
  it("does not send a row that leaves the CURRENT window while its page is read", async () => {
    const f = scanFixture(); f.populate("email24h", 1, 0);
    const row = f.rows.email24h[0];
    row.starts_at = new Date(f.now() + 23 * 60 * 60_000 + 500).toISOString();
    f.readPage.mockImplementationOnce(async () => { f.advance(1000); return [row]; });
    const result = await f.run();
    expect(f.handle).not.toHaveBeenCalled();
    expect(f.sent.size).toBe(0);
    expect(result).toMatchObject({ kind: "partial", coverageUnconfirmed: true });
  });
  it("preserves sub-millisecond tuple ordering instead of treating timestamps as equal JS milliseconds", async () => {
    const f = scanFixture(); f.populate("email24h", 2);
    const stem = new Date(f.now() + 24 * 60 * 60_000).toISOString().replace(".000Z", "");
    const a = { ...f.rows.email24h[1], starts_at: `${stem}.000001Z` };
    const b = { ...f.rows.email24h[0], starts_at: `${stem}.000002Z` };
    f.readPage.mockImplementationOnce(async () => [a, b]);
    expect((await f.run()).kind).toBe("complete");
    expect(f.handle.mock.calls.map((call) => call[1].id)).toEqual([a.id, b.id]);
  });
  it("keeps the original absolute per-pass TTL when other passes start fresh cycles", async () => {
    const f = scanFixture(); f.populate("email24h", 1001);
    await f.run();
    const key = "reminder_scan:v1:checkpoint:email24h";
    const expiry = f.expires.get(key);
    f.advance(60_000);
    await f.run();
    expect(f.expires.get(key)).toBe(expiry);
    expect(JSON.parse(f.values.get(key)!).expiresAt).toBe(NOW + REMINDER_SCAN_TTL_SECONDS * 1000);
    expect(JSON.parse(f.values.get(key)!).upper).toBe(new Date(NOW + 25 * 60 * 60_000).toISOString());
    expect(f.expires.get("reminder_scan:v1:checkpoint:email2h")).toBeGreaterThan(expiry!);
  });
  it("reports expired/lost known checkpoint coverage explicitly and never sends an old-window row", async () => {
    const f = scanFixture(); f.populate("email24h", 1001);
    await f.run(); f.advance(60_000); await f.run();
    f.advance(REMINDER_SCAN_TTL_SECONDS * 1000 - 60_000 + 1);
    f.handle.mockClear();
    expect(await f.run()).toMatchObject({ kind: "partial", reason: "checkpoint_reset" });
    expect(f.handle).not.toHaveBeenCalled();
  });
  it("lets only one overlapping invocation enumerate candidates", async () => {
    const f = scanFixture(); let release!: () => void, started!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    f.readPage.mockImplementationOnce(async () => { started(); await new Promise<void>((resolve) => { release = resolve; }); return []; });
    const a = f.run(); await entered;
    expect(await f.run()).toMatchObject({ kind: "unavailable", reason: "coordination", queries: 0 });
    release(); expect((await a).kind).toBe("complete");
    expect(f.readPage).toHaveBeenCalledTimes(4);
  });
  it("does not let a late expired owner overwrite checkpoint or delete the successor lease", async () => {
    const f = scanFixture(); f.populate("email24h", 1);
    let releaseA!: () => void, enteredA!: () => void, releaseB!: () => void, enteredB!: () => void;
    const aStarted = new Promise<void>((resolve) => { enteredA = resolve; });
    f.handle.mockImplementationOnce(async () => { enteredA(); await new Promise<void>((resolve) => { releaseA = resolve; }); return { kind: "skipped", attempted: false }; });
    const a = f.run(); await aStarted; f.advance(121_000);
    const bStarted = new Promise<void>((resolve) => { enteredB = resolve; });
    f.readPage.mockImplementationOnce(async () => { enteredB(); await new Promise<void>((resolve) => { releaseB = resolve; }); return []; });
    const b = f.run(); await bStarted;
    releaseA(); expect((await a).kind).toBe("unavailable");
    expect(f.values.get("reminder_scan:v1:lock")).toBe("owner-2");
    expect(f.values.has("reminder_scan:v1:checkpoint:email24h")).toBe(false);
    releaseB(); await b;
    expect(f.scripts.filter((script) => script.includes("redis.call('set'")).every((script) => script.startsWith("if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end"))).toBe(true);
  });
  it("makes checkpoint write failure incomplete without falling back to memory-only progress", async () => {
    const f = scanFixture(); f.populate("email24h", 2); f.failSave();
    const result = await f.run();
    expect(result).toMatchObject({ kind: "unavailable", reason: "coordination", queries: 1 });
    expect(f.values.has("reminder_scan:v1:checkpoint:email24h")).toBe(false);
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  });
  it("fails closed on an unconfigured or stalled coordinator with zero candidate work", async () => {
    const f = scanFixture();
    expect(await runReminderScanBatch({ coordinator: createReminderScanCoordinator(null), readPage: f.readPage, handle: f.handle, now: f.now })).toMatchObject({ kind: "unavailable", queries: 0 });
    vi.useFakeTimers();
    try {
      const stalled: ReminderScanRedis = { set: () => new Promise(() => {}), eval: async () => 0 };
      const pending = runReminderScanBatch({ coordinator: createReminderScanCoordinator(stalled), readPage: f.readPage, handle: f.handle, now: f.now });
      await vi.advanceTimersByTimeAsync(1000);
      expect(await pending).toMatchObject({ kind: "unavailable", queries: 0 });
      expect(f.readPage).not.toHaveBeenCalled();
      expect(f.handle).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("retains the existing 50-attempt cap per pass without an extra candidate page", async () => {
    const f = scanFixture();
    for (const pass of REMINDER_SCAN_PASSES) f.populate(pass, 1001);
    f.handle.mockImplementation(async () => ({ kind: "processed", attempted: true }));
    expect(await f.run()).toMatchObject({ kind: "partial", scanned: 200, attempted: 200, queries: 4 });
    for (const pass of REMINDER_SCAN_PASSES) expect(f.handle.mock.calls.filter((call) => call[0] === pass)).toHaveLength(50);
  });
  it("uses one creation clock reading so a ticking clock cannot manufacture an invalid TTL", async () => {
    const f = scanFixture();
    const result = await runReminderScanBatch({ coordinator: f.coordinator, readPage: f.readPage, handle: f.handle, now: () => { f.advance(1); return f.now(); } });
    expect(result.kind).toBe("complete");
  });
  it("uses absolute Redis expiry so delayed writes cannot extend the original cycle retention", async () => {
    const f = scanFixture(); f.populate("email24h", 1001); f.delaySave(1500);
    await f.run();
    const key = "reminder_scan:v1:checkpoint:email24h";
    expect(f.expires.get(key)).toBe(NOW + REMINDER_SCAN_TTL_SECONDS * 1000);
    expect(f.scripts.filter((script) => script.includes("redis.call('set'")).every((script) => script.includes("redis.call('pexpireat',KEYS[2],ARGV[3])"))).toBe(true);
  });
  it.each([
    "PRIVATE malformed JSON",
    JSON.stringify({ version: 1, private: "PRIVATE body" }),
    JSON.stringify({ version: 1, next: "PRIVATE", known: [] }),
    JSON.stringify({ version: 1, next: "email24h", known: ["email24h"], raw: "PRIVATE" }),
  ])("rejects corrupt or expanded coordination data without exporting it: %s", async (value) => {
    const f = scanFixture(); f.values.set("reminder_scan:v1:rotation", value);
    const result = await f.run();
    expect(result.kind).toBe("unavailable");
    expect(result).toMatchObject({ failure: { stage: "rotation", category: "checkpoint_invalid" } });
    expect(f.readPage).not.toHaveBeenCalled();
    expect(f.handle).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  });
  it.each(["extra", "oversize", "clock", "expiry", "complete"])("rejects %s checkpoint metadata before candidate/provider work", async (change) => {
    const f = scanFixture();
    const state: Record<string, unknown> = { version: 1, pass: "email24h", createdAt: NOW, expiresAt: NOW + REMINDER_SCAN_TTL_SECONDS * 1000, lower: new Date(NOW + 23 * 60 * 60_000).toISOString(), upper: new Date(NOW + 25 * 60 * 60_000).toISOString(), after: null, complete: false };
    if (change === "extra") state.recipient = "PRIVATE@example.invalid";
    if (change === "oversize") state.after = { startsAt: new Date(NOW).toISOString(), id: "PRIVATE".repeat(500) };
    if (change === "clock") { state.createdAt = NOW + 1000; state.expiresAt = Number(state.expiresAt) + 1000; }
    if (change === "expiry") state.expiresAt = Number(state.expiresAt) + 1;
    if (change === "complete") { state.complete = true; state.after = { startsAt: new Date(NOW).toISOString(), id: "00000000-0000-4000-8000-000000000001" }; }
    f.values.set("reminder_scan:v1:rotation", JSON.stringify({ version: 1, next: "email24h", known: ["email24h"] }));
    f.values.set("reminder_scan:v1:checkpoint:email24h", JSON.stringify(state));
    const result = await f.run();
    expect(result.kind).toBe("unavailable");
    expect(f.handle).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|00000000-/);
  });
  it("refuses a page outside its finite fence without dispatching it", async () => {
    const f = scanFixture(); f.populate("email24h", 1);
    f.rows.email24h[0].starts_at = new Date(NOW + 26 * 60 * 60_000).toISOString();
    f.readPage.mockImplementationOnce(async () => f.rows.email24h);
    expect(await f.run()).toMatchObject({ kind: "unavailable", reason: "read_or_handler" });
    expect(f.handle).not.toHaveBeenCalled();
  });
  it("rejects duplicate/out-of-order tuples before a second dispatch", async () => {
    const f = scanFixture(); f.populate("email24h", 1);
    f.readPage.mockImplementationOnce(async () => [f.rows.email24h[0], f.rows.email24h[0]]);
    expect((await f.run()).kind).toBe("unavailable");
    expect(f.handle).toHaveBeenCalledTimes(1);
  });
  it("never treats a failed candidate read as an empty completed sweep", async () => {
    const f = scanFixture(); f.populate("email24h", 1, 0);
    f.readPage.mockRejectedValueOnce(new Error("PRIVATE candidate read failure"));
    const result = await f.run();
    expect(result).toMatchObject({ kind: "unavailable", reason: "read_or_handler", queries: 1 });
    expect(f.handle).not.toHaveBeenCalled();
    expect(f.values.has("reminder_scan:v1:checkpoint:email24h")).toBe(false);
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  });
  it("reports unvisited coverage aging out of the 2h window even while checkpoint TTL is valid", async () => {
    const f = scanFixture(); f.populate("sms2h", 1001);
    expect((await f.run()).kind).toBe("partial");
    f.advance(31 * 60_000); f.handle.mockClear();
    expect(await f.run()).toMatchObject({ kind: "partial", coverageUnconfirmed: true });
    expect(f.handle).not.toHaveBeenCalled();
    expect(f.sent.size).toBe(0);
  });
  it("can close an expired finite fence after a full fetched page ages out without sending or retaining its tuple", async () => {
    const f = scanFixture(); f.populate("email24h", 1001);
    await f.run();
    f.advance(2 * 60 * 60_000 - 500); f.handle.mockClear();
    const oldUpper = NOW + 25 * 60 * 60_000;
    const page = f.rows.email24h.slice(200, 250).map((row) => ({ ...row, starts_at: new Date(oldUpper - 250).toISOString() }));
    const read = f.readPage.getMockImplementation()!;
    f.readPage.mockImplementation(async (pass, q) => {
      if (pass === "email24h") { f.advance(1000); return page; }
      return read(pass, q);
    });
    expect(await f.run()).toMatchObject({ kind: "partial", reason: "coverage_unconfirmed" });
    expect(f.handle).not.toHaveBeenCalled();
    expect(JSON.parse(f.values.get("reminder_scan:v1:checkpoint:email24h")!)).toMatchObject({ complete: true, after: null });
  });
  it("binds checkpoint writes to a fixed valid pass rather than accepting a cast or another pass's value", async () => {
    const f = scanFixture(); f.populate("email24h", 1001); await f.run();
    const token = (await f.coordinator.acquire())!;
    const rotation = await f.coordinator.rotation(token);
    const checkpoint = (await f.coordinator.checkpoint(token, "email24h"))!;
    const prior = JSON.stringify([...f.values.entries()]);
    expect(await f.coordinator.save(token, "outside" as ReminderScanPass, checkpoint, rotation, f.now())).toBe(false);
    expect(await f.coordinator.save(token, "sms24h", checkpoint, rotation, f.now())).toBe(false);
    expect(JSON.stringify([...f.values.entries()])).toBe(prior);
    await f.coordinator.release(token);
  });
  it("keeps its cursor on the original candidate tuple when handler refresh work changes the row object", async () => {
    const f = scanFixture(); f.populate("email24h", 1001);
    const originalStart = f.rows.email24h[0].starts_at;
    f.handle.mockImplementationOnce(async (_pass, row) => {
      row.starts_at = new Date(NOW + 26 * 60 * 60_000).toISOString(); f.advance(26_000);
      return { kind: "skipped", attempted: false };
    });
    expect((await f.run()).kind).toBe("partial");
    expect(JSON.parse(f.values.get("reminder_scan:v1:checkpoint:email24h")!).after).toEqual({ startsAt: originalStart, id: f.rows.email24h[0].id });
  });
  it("incident diagnostics classify coordination read timeout without exposing lease/key/raw errors", async () => {
    vi.useFakeTimers();
    try {
      const f = scanFixture(); const previous = f.redis.eval;
      f.redis.eval = (script, keys, args) => script.includes("return {0,''}")
        ? new Promise(() => undefined) : previous(script, keys, args);
      const pending = f.run();
      await vi.advanceTimersByTimeAsync(1000);
      expect(await pending).toMatchObject({ kind: "unavailable", queries: 0, scanned: 0, attempted: 0,
        failure: { stage: "rotation", category: "coordination_timeout" } });
      expect(f.readPage).not.toHaveBeenCalled(); expect(f.handle).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("incident diagnostics tolerate a throwing SQLSTATE getter and retain a coarse handler category", async () => {
    const f = scanFixture(); f.populate("email24h", 1, 0);
    f.handle.mockRejectedValueOnce(Object.defineProperty(new Error("PRIVATE body/token"), "code", {
      get() { throw new Error("PRIVATE getter"); },
    }));
    const result = await f.run();
    expect(result).toMatchObject({ kind: "unavailable", queries: 1, scanned: 0, attempted: 0,
      failure: { stage: "handler", category: "handler_error" } });
    expect(result.failure).not.toHaveProperty("sqlState");
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|body|token|00000000-/);
  });
});
describe("bounded timeout READ retry", () => {
  afterEach(() => vi.useRealTimers());
  it("recovers one timed-out read using the same fence/cursor and one extra query", async () => {
    const f = scanFixture(); f.populate("email24h", 1, 0);
    f.readPage.mockRejectedValueOnce(new ReminderScanReadFailure(undefined, true));
    expect(await f.run()).toMatchObject({ kind: "complete", queries: 5, scanned: 1, attempted: 1,
      readRetry: { attempted: true, recovered: true, timeouts: 1 } });
    const [first, second] = f.readPage.mock.calls as unknown as [ReminderScanPass, Record<string, unknown>][];
    expect(second[0]).toBe(first[0]);
    expect({ ...second[1], limit: undefined }).toEqual({ ...first[1], limit: undefined });
    expect(second[1].limit).toBe(10);
    const calls = f.readPage.mock.calls as unknown as [ReminderScanPass, unknown, AbortSignal][];
    expect(calls[0][2]).not.toBe(calls[1][2]);
    expect(f.handle).toHaveBeenCalledTimes(1); expect(f.sent.size).toBe(1);
  });
  it.each(["resolve", "reject"] as const)("late losing read %s cannot dispatch after retry", async (late) => {
    vi.useFakeTimers(); const f = scanFixture(); f.populate("email24h", 1, 0);
    let resolve!: (rows: ScanRow[]) => void; let reject!: (error: Error) => void;
    f.readPage.mockImplementationOnce(() => new Promise((yes, no) => { resolve = yes; reject = no; }));
    const pending = f.run(); await vi.advanceTimersByTimeAsync(1250);
    expect(await pending).toMatchObject({ kind: "complete", readRetry: { recovered: true } });
    expect(f.handle).toHaveBeenCalledTimes(1);
    if (late === "resolve") resolve(f.rows.email24h); else reject(new Error("SYNTHETIC_PRIVATE late loser"));
    await Promise.resolve(); await Promise.resolve();
    expect(f.handle).toHaveBeenCalledTimes(1); expect(f.sent.size).toBe(1);
  });
  it("a second timeout fails after exactly two reads without advancing the cursor", async () => {
    const f = scanFixture(); f.populate("email24h", 1, 0);
    f.readPage.mockRejectedValue(new ReminderScanReadFailure(undefined, true));
    expect(await f.run()).toMatchObject({ kind: "unavailable", queries: 2, scanned: 0,
      failure: { stage: "read", category: "read_timeout" }, readRetry: { attempted: true, recovered: false, timeouts: 2 } });
    expect(f.readPage).toHaveBeenCalledTimes(2); expect(f.handle).not.toHaveBeenCalled();
    expect(f.values.has("reminder_scan:v1:checkpoint:email24h")).toBe(false);
    expect(f.values.has("reminder_scan:v1:lock")).toBe(false);
  });
  it("never retries a later timeout after spending the one invocation-wide retry", async () => {
    const f = scanFixture(); f.timeoutReads((call) => call === 1 || call === 3);
    expect(await f.run()).toMatchObject({ kind: "unavailable", queries: 3,
      readRetry: { attempted: true, timeouts: 2 }, failure: { stage: "read", category: "read_timeout" } });
    expect(f.readPage).toHaveBeenCalledTimes(3); expect(f.handle).not.toHaveBeenCalled();
  });
  it("refuses retry after lease loss", async () => {
    const f = scanFixture(); f.readPage.mockImplementationOnce(async () => {
      f.values.delete("reminder_scan:v1:lock"); throw new ReminderScanReadFailure(undefined, true);
    });
    expect(await f.run()).toMatchObject({ kind: "unavailable", queries: 1,
      failure: { stage: "renew", category: "coordination_unavailable" }, readRetry: { attempted: false, recovered: false } });
    expect(f.readPage).toHaveBeenCalledTimes(1); expect(f.handle).not.toHaveBeenCalled();
  });
  it("retains the reserve instead of retrying near the deadline", async () => {
    const f = scanFixture(); f.readPage.mockImplementationOnce(async () => {
      f.advance(24_000); throw new ReminderScanReadFailure(undefined, true);
    });
    expect(await f.run()).toMatchObject({ kind: "unavailable", queries: 1,
      failure: { stage: "read", category: "read_timeout" }, readRetry: { attempted: false } });
    expect(f.readPage).toHaveBeenCalledTimes(1); expect(f.handle).not.toHaveBeenCalled();
  });
  it("HON-50: the single retry uses a smaller page after a bounded backoff when a full-size page is correlated-slow", async () => {
    const f = scanFixture(); f.populate("email24h", 3, 0);
    f.timeoutReads((call, limit) => call <= 2 && limit > 10);
    const sleeps: number[] = [];
    const result = await runReminderScanBatch({ coordinator: f.coordinator, readPage: f.readPage, handle: f.handle,
      now: f.now, sleep: async (ms: number) => { sleeps.push(ms); } } as never);
    expect(result).toMatchObject({ kind: "complete", readRetry: { attempted: true, recovered: true, timeouts: 1 } });
    const limits = (f.readPage.mock.calls as unknown as [unknown, { limit: number }][]).map((c) => c[1].limit);
    expect(limits[0]).toBe(50); expect(limits[1]).toBeLessThanOrEqual(10);
    expect(sleeps).toHaveLength(1); expect(sleeps[0]).toBeGreaterThan(0); expect(sleeps[0]).toBeLessThanOrEqual(300);
    expect(f.handle).toHaveBeenCalledTimes(3); expect(f.sent.size).toBe(1);
  });
  it("HON-50: a light retry that returns a full light page does not mark the pass exhausted", async () => {
    const f = scanFixture(); f.populate("email24h", 25);
    f.timeoutReads((call) => call === 1);
    const result = await runReminderScanBatch({ coordinator: f.coordinator, readPage: f.readPage, handle: f.handle,
      now: f.now, sleep: async () => {} } as never);
    expect(result.scanned).toBe(25);
    expect(f.readPage.mock.calls.length).toBeGreaterThanOrEqual(4);
  });
  it("counts retry within eight reads while retaining the candidate cap and fair rotation", async () => {
    const f = scanFixture(); f.populate("email24h", 1001);
    f.readPage.mockRejectedValueOnce(new ReminderScanReadFailure(undefined, true));
    const result = await f.run();
    expect(result).toMatchObject({ kind: "partial", queries: 8, scanned: 160 });
    expect(f.readPage).toHaveBeenCalledTimes(8);
    expect(new Set(f.readPage.mock.calls.map(c => c[0])).size).toBe(4);
    expect(f.handle).toHaveBeenCalledTimes(160);
  });
  it("does not issue a ninth query when the eighth read times out", async () => {
    const f = scanFixture(); f.populate("email24h", 1001);
    f.timeoutReads((call) => call === 1 || call === 8);
    expect(await f.run()).toMatchObject({ kind: "unavailable", queries: 8, scanned: 110,
      readRetry: { attempted: true, timeouts: 2 }, failure: { stage: "read", category: "read_timeout" } });
    expect(f.readPage).toHaveBeenCalledTimes(8); expect(f.handle).toHaveBeenCalledTimes(110);
  });
  it.each(["query", "validation", "handler", "coordination"] as const)("never retries a %s failure", async (failure) => {
    const f = scanFixture(); f.populate("email24h", 1, 0);
    if (failure === "query") f.readPage.mockRejectedValueOnce(new ReminderScanReadFailure("42703", false));
    if (failure === "validation") f.readPage.mockResolvedValueOnce([{ ...f.rows.email24h[0], id: "SYNTHETIC_PRIVATE invalid" }]);
    if (failure === "handler") f.handle.mockRejectedValueOnce(new Error("SYNTHETIC_PRIVATE handler"));
    if (failure === "coordination") f.redis.eval = async () => { throw new Error("SYNTHETIC_PRIVATE coordination"); };
    const result = await f.run(); expect(result.kind).toBe("unavailable");
    expect(result).not.toHaveProperty("readRetry");
    expect(f.readPage).toHaveBeenCalledTimes(failure === "coordination" ? 0 : 1);
    expect(f.handle).toHaveBeenCalledTimes(failure === "handler" ? 1 : 0);
    expect(JSON.stringify(result)).not.toContain("SYNTHETIC_PRIVATE");
  });
  it("rechecks the reserve after a slow lease renewal before retrying", async () => {
    const f = scanFixture(); const renew = f.coordinator.renew; let renewals = 0;
    f.coordinator.renew = async (token) => {
      const owned = await renew(token); if (++renewals === 2) f.advance(24_000); return owned;
    };
    f.readPage.mockRejectedValueOnce(new ReminderScanReadFailure(undefined, true));
    expect(await f.run()).toMatchObject({ kind: "unavailable", queries: 1,
      failure: { stage: "read", category: "read_timeout" }, readRetry: { attempted: false } });
    expect(f.readPage).toHaveBeenCalledTimes(1); expect(f.handle).not.toHaveBeenCalled();
  });
  it.each(["42703", "42501", "57014", "PGRST200", "PGRST301"])("known query code %s refuses retry even when abort signal already expired", async (code) => {
    const f = scanFixture(); f.populate("email24h", 1, 0);
    f.readPage.mockRejectedValueOnce(new ReminderScanReadFailure(code, true));
    const result = await f.run();
    expect(result).toMatchObject({ kind: "unavailable", queries: 1, scanned: 0,
      failure: { stage: "read", category: "rejected_query", ...(code.startsWith("PGRST") ? {} : { sqlState: code }) } });
    expect(result).not.toHaveProperty("readRetry");
    if (code.startsWith("PGRST")) {
      expect(result.failure).not.toHaveProperty("sqlState"); expect(JSON.stringify(result)).not.toContain(code);
    }
    expect(f.readPage).toHaveBeenCalledTimes(1); expect(f.handle).not.toHaveBeenCalled();
    expect(f.values.has("reminder_scan:v1:checkpoint:email24h")).toBe(false);
  });
  it.each(["prototype", "sqlState", "timedOut", "hasQueryErrorCode"] as const)("hostile %s classifier fails closed without retry or private diagnostics", async (boundary) => {
    const f = scanFixture(); f.populate("email24h", 1, 0);
    const hostile = boundary === "prototype"
      ? new Proxy({}, { getPrototypeOf() { throw new Error("SYNTHETIC_PRIVATE prototype"); } })
      : Object.defineProperty(new ReminderScanReadFailure(undefined, true), boundary, {
        get() { throw new Error("SYNTHETIC_PRIVATE classifier getter"); },
      });
    f.readPage.mockRejectedValueOnce(hostile);
    const result = await f.run();
    expect(result).toMatchObject({ kind: "unavailable", queries: 1, scanned: 0,
      failure: { stage: "read", category: "rejected_query" } });
    expect(result).not.toHaveProperty("readRetry");
    expect(f.readPage).toHaveBeenCalledTimes(1); expect(f.handle).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("SYNTHETIC_PRIVATE");
  });
});
