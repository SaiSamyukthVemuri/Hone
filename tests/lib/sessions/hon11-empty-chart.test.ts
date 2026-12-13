// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const db = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, tables: {} as Record<string, Array<Record<string, unknown>>> }));
function fakeClient() {
  return {
    from: (table: string) => {
      let rows = table === "sessions" ? db.rows : (db.tables[table] ?? []);
      const q: Record<string, unknown> = {};
      const keep = (key: string, ok: (v: unknown) => boolean) => {
        if (key !== "studio_id" && key !== "modality") rows = rows.filter((r) => !(key in r) || ok(r[key]));
        return q;
      };
      q.select = (cols?: string) => {
        if (typeof cols === "string" && cols !== "*") {
          for (const embed of ["session_blocks", "electrolysis_entries", "laser_entries"]) {
            if (!cols.includes(embed)) rows = rows.map((r) => { const { [embed]: _dropped, ...rest } = r; return rest; });
          }
        }
        return q;
      };
      q.order = () => q;
      q.limit = () => q;
      q.is = () => q;
      q.eq = (key: string, value: unknown) => keep(key, (v) => v === value);
      q.in = (key: string, values: unknown[]) => keep(key, (v) => values.includes(v));
      q.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null });
      return q;
    },
  };
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeClient() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeClient() }));
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as never),
}));
import { buildTreatmentTimeLine, getActualMinutesForPlans, getSessionNumberForClient, getTotalTreatmentTime, getTreatmentTimeContextForEmail } from "@/lib/treatment-time/queries";
import { pickLastTreatment } from "@/lib/sessions/clinical-summary";
import { hasChartedContent, pickNewestChartedSession } from "@/lib/sessions/charted-session";
import { ClientAppointmentTimeline } from "@/components/client-appointment-timeline";
import { resolveNextAction } from "@/lib/dashboard/next-action";
import { todayChartingState } from "@/lib/dashboard/today-workflow";
import { getAppointmentsForClientProfile } from "@/lib/supabase/queries";

// HON-11: a visit paid before charting has an EMPTY, still-open chart (a sessions row with no treatment detail) until the
// practitioner charts it. These are the owner's required proofs about that empty chart.
const block = (minutes: number) => ({ minutes_performed: minutes, deleted_at: null, primary_area: "Chin" });
const at = (day: number) => `2026-11-${String(day).padStart(2, "0")}T15:00:00.000Z`;
const session = (id: string, day: number, blocks: ReturnType<typeof block>[], extra: Record<string, unknown> = {}) =>
  ({ id, client_id: "client", started_at: at(day), record_status: null, treatment_plan_id: "plan" as string | null, blocks,
    electrolysis_entries: [] as Array<{ deleted_at: string | null }>, laser_entries: [] as Array<{ deleted_at: string | null }>, ...extra });
const charted = session("charted", 1, [block(20)]);
const empty = session("paid-empty", 12, []);
const newestFirst = (...rows: Array<ReturnType<typeof session>>) => [...rows].sort((a, b) => b.started_at.localeCompare(a.started_at));

async function snapshot(...ids: string[]) {
  const total = await getTotalTreatmentTime("studio", "client");
  const email = await getTreatmentTimeContextForEmail("studio", "client");
  const plan = (await getActualMinutesForPlans("studio", ["plan"])).get("plan");
  const titles = await Promise.all(ids.map(async (id) => (await getSessionNumberForClient("studio", "client", id))?.sessionNumber));
  return { count: total.sessionCount, minutes: total.totalMinutes, emailNext: email.sessionCount + 1, planCount: plan?.sessionCount, titles };
}

beforeEach(() => { db.rows = newestFirst(empty, charted); db.tables = {}; });

describe("the empty chart never counts as a completed treatment", () => {
  it("real, real, empty-from-checkout: the empty chart is left out of the total and plan progress, and chart titles do not change", async () => {
    db.rows = newestFirst(charted, session("second", 5, [block(10)]), empty);
    await expect(snapshot("charted", "second", "paid-empty")).resolves.toEqual({ count: 2, minutes: 30, emailNext: 4, planCount: 2, titles: [1, 2, 3] });
    await expect(getTotalTreatmentTime("studio", "client")).resolves.toMatchObject({ lastSessionAt: at(5) });
  });
  it("the client rebooks before the empty chart is charted: the email's 'This will be session N' equals the next visit's chart title", async () => {
    db.rows = newestFirst(charted, session("second", 5, [block(10)]), empty);
    const line = buildTreatmentTimeLine({ enabled: true, client: { name: "Ada Client" } as never, context: await getTreatmentTimeContextForEmail("studio", "client") });
    db.rows = newestFirst(charted, session("second", 5, [block(10)]), empty, session("next-visit", 26, []));
    const nextTitle = (await getSessionNumberForClient("studio", "client", "next-visit"))?.sessionNumber;
    expect(nextTitle).toBe(4);
    expect(line).toContain(`This will be session ${nextTitle}.`);
  });
  it.each([
    ["booking", "app/book/[slug]/actions.ts"],
    ["portal rebook", "app/portal/rebook-actions.ts"],
    ["the reminder cron", "app/api/cron/appointment-reminders/route.ts"],
    ["the calendar", "app/(app)/calendar/actions.ts"],
    ["reschedule", "app/reschedule/[token]/actions.ts"],
  ])("%s takes the 'session N' number from that same email context, so it gets the same next number", async (_path, file) => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(file, "utf8");
    const lines = [...src.matchAll(/buildTreatmentTimeLine\(\{[\s\S]*?context:\s*await\s+(\w+)\(/g)].map((m) => m[1]);
    expect(lines.length).toBeGreaterThan(0);
    expect(new Set(lines)).toEqual(new Set(["getTreatmentTimeContextForEmail"]));
  });
  it("real, empty, real: an empty chart with a later charted chart keeps every number and count it had before", async () => {
    db.rows = newestFirst(charted, empty, session("later", 20, [block(15)]));
    await expect(snapshot("charted", "paid-empty", "later")).resolves.toEqual({ count: 3, minutes: 35, emailNext: 4, planCount: 3, titles: [1, 2, 3] });
  });
  it("once the empty chart is charted, it counts", async () => {
    db.rows = newestFirst(charted, { ...empty, blocks: [block(25)] });
    await expect(snapshot("charted", "paid-empty")).resolves.toEqual({ count: 2, minutes: 45, emailNext: 3, planCount: 2, titles: [1, 2] });
  });
  it("uses the one charted definition: a chart with treatment entries but no block counts", async () => {
    db.rows = newestFirst(charted, { ...empty, electrolysis_entries: [{ deleted_at: null }] });
    await expect(snapshot("paid-empty")).resolves.toMatchObject({ count: 2, emailNext: 3, planCount: 2, titles: [2] });
  });
  it("legacy charted treatments (live entries, no blocks) all count: total, last treatment date, plan, titles", async () => {
    const legacy = (id: string, day: number) => session(id, day, [], { electrolysis_entries: [{ deleted_at: null }] });
    db.rows = newestFirst(legacy("legacy-1", 2), legacy("legacy-2", 6), legacy("legacy-3", 9));
    await expect(snapshot("legacy-1", "legacy-2", "legacy-3")).resolves.toEqual({ count: 3, minutes: 0, emailNext: 4, planCount: 3, titles: [1, 2, 3] });
    await expect(getTotalTreatmentTime("studio", "client")).resolves.toMatchObject({ lastSessionAt: at(9) });
    db.rows = newestFirst(legacy("legacy-1", 2), session("legacy-deleted-entry", 9, [], { electrolysis_entries: [{ deleted_at: at(10) }] }));
    await expect(getTotalTreatmentTime("studio", "client")).resolves.toMatchObject({ sessionCount: 1, lastSessionAt: at(2) });
  });
  it("a plan's empty chart still counts when the client has a later charted chart outside the plan", async () => {
    db.rows = newestFirst(charted, empty, session("unplanned", 20, [block(5)], { treatment_plan_id: null }));
    const plan = (await getActualMinutesForPlans("studio", ["plan"])).get("plan");
    expect(plan).toEqual({ minutes: 20, sessionCount: 2 });
  });
  it("a trailing empty chart for one client is judged on that client's charts only", async () => {
    db.rows = newestFirst(empty, session("other-client", 20, [block(5)], { client_id: "someone-else" }), charted);
    const plan = (await getActualMinutesForPlans("studio", ["plan"])).get("plan");
    expect(plan).toEqual({ minutes: 25, sessionCount: 2 });
  });
  it("has no charted content", () => {
    expect(hasChartedContent(empty, new Map())).toBe(false);
  });
});

describe("the empty chart does not interfere with previous-treatment memory", () => {
  it("'Remember for today' and the last treatment still come from the last charted visit", () => {
    const blocks = new Map([["charted", [block(20)]]]);
    expect(pickLastTreatment([empty, charted], blocks)?.id).toBe("charted");
    expect(pickNewestChartedSession([empty, charted], blocks)?.id).toBe("charted");
  });
});

describe("the empty chart appears as Needs charting", () => {
  const row = (linked: { charted: boolean } | null, status: "completed" | "confirmed" = "completed") => ({
    id: "visit", starts_at: "2026-12-12T15:00:00.000Z", ends_at: "2026-12-12T16:00:00.000Z", status, service_id: null, service_name: "Treatment",
    service_modality: "electrolysis", cancelled_at: null, cancellation_reason: null, postcare_email_sent_at: null, postcare_email_send_attempts: 0,
    linked_session: linked ? { id: "paid-empty", started_at: "2026-12-12T15:00:00.000Z", modality: "electrolysis" as const, ...linked } : null,
  });
  function bucketOf(r: ReturnType<typeof row>): string {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    act(() => root.render(createElement(ClientAppointmentTimeline, { clientId: "client", rows: [r] })));
    const headings = [...host.querySelectorAll("h2, h3, summary")].map(h => h.textContent ?? "");
    act(() => root.unmount());
    host.remove();
    return headings.join("|");
  }
  it("on the client profile, a finished visit whose chart is empty is under Needs charting", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    expect(bucketOf(row({ charted: false }))).toContain("Needs charting");
    expect(bucketOf(row({ charted: true }))).not.toContain("Needs charting");
  });
  it("on the Dashboard, the day's charting value for a finished visit with an empty chart is 'needs'", () => {
    expect(todayChartingState({ hasChartedArea: false }, "completed")).toBe("needs");
    expect(todayChartingState(null, "completed")).toBe("needs");
    expect(todayChartingState({ hasChartedArea: false }, "confirmed")).toBe("started");
    expect(todayChartingState({ hasChartedArea: true }, "completed")).toBe("charted");
    expect(todayChartingState(null, "confirmed")).toBe("none");
  });
  it("the client profile read marks a linked chart as charted only when it has a live block or entry", async () => {
    const appointment = (id: string) => ({ id, starts_at: at(12), ends_at: at(12), status: "completed", service_id: null, cancelled_at: null, cancellation_reason: null,
      postcare_email_sent_at: null, postcare_email_send_attempts: 0, service: { name: "Treatment", modality: "electrolysis" } });
    db.tables = {
      appointments: [appointment("visit-empty"), appointment("visit-block"), appointment("visit-entry")],
    };
    db.rows = [
      { id: "chart-empty", started_at: at(12), modality: "electrolysis", appointment_id: "visit-empty", session_blocks: [{ deleted_at: at(12) }], electrolysis_entries: [], laser_entries: [] },
      { id: "chart-block", started_at: at(12), modality: "electrolysis", appointment_id: "visit-block", session_blocks: [{ deleted_at: null }], electrolysis_entries: [], laser_entries: [] },
      { id: "chart-entry", started_at: at(12), modality: "electrolysis", appointment_id: "visit-entry", session_blocks: [], electrolysis_entries: [{ deleted_at: null }], laser_entries: [] },
    ];
    const rows = await getAppointmentsForClientProfile("studio", "client");
    expect(Object.fromEntries(rows.map((r) => [r.id, r.linked_session?.charted]))).toEqual({ "visit-empty": false, "visit-block": true, "visit-entry": true });
  });
  it("on the Dashboard row, a finished visit with an empty chart shows Charting needed and continues that chart", () => {
    expect(resolveNextAction({ status: "completed", clientId: "client", appointmentId: "visit", sessionId: "paid-empty", hasChartedArea: false, hasHistory: true })).toEqual({
      label: "Continue charting", href: "/clients/client/sessions/paid-empty", chip: "Charting needed",
    });
  });
});
