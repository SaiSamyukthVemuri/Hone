// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const db = vi.hoisted(() => ({ rows: [] as unknown[] }));
function fakeClient() {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "is", "order"]) q[m] = () => q;
  q.then = (resolve: (v: unknown) => unknown) => resolve({ data: db.rows, error: null });
  return { from: () => q };
}
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fakeClient() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fakeClient() }));
vi.mock("@/components/pending-link", () => ({
  PendingLink: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as never),
}));
import { getActualMinutesForPlans, getSessionNumberForClient, getTotalTreatmentTime, getTreatmentTimeContextForEmail } from "@/lib/treatment-time/queries";
import { pickLastTreatment } from "@/lib/sessions/clinical-summary";
import { hasChartedContent, pickNewestChartedSession } from "@/lib/sessions/charted-session";
import { ClientAppointmentTimeline } from "@/components/client-appointment-timeline";
import { resolveNextAction } from "@/lib/dashboard/next-action";

// HON-11: a visit paid before charting has an EMPTY, still-open chart (a sessions row with no treatment detail) until the
// practitioner charts it. These are the owner's required proofs about that empty chart.
const block = (minutes: number) => ({ minutes_performed: minutes, deleted_at: null, primary_area: "Chin" });
const charted = { id: "charted", started_at: "2026-11-01T15:00:00.000Z", record_status: null, treatment_plan_id: "plan", blocks: [block(20)], electrolysis_entries: [], laser_entries: [] };
const empty = { id: "paid-empty", started_at: "2026-12-12T15:00:00.000Z", record_status: null, treatment_plan_id: "plan", blocks: [], electrolysis_entries: [], laser_entries: [] };

beforeEach(() => { db.rows = [empty, charted]; });

describe("the empty chart never counts as a completed treatment", () => {
  it("is not counted in the client's treatment total or session count", async () => {
    await expect(getTotalTreatmentTime("studio", "client")).resolves.toEqual({ totalMinutes: 20, sessionCount: 1, lastSessionAt: charted.started_at });
  });
  it("does not move the treatment number used in client messages ('this will be session N+1')", async () => {
    await expect(getTreatmentTimeContextForEmail("studio", "client")).resolves.toEqual({ totalMinutes: 20, sessionCount: 1 });
  });
  it("is not counted against a treatment plan", async () => {
    const byPlan = await getActualMinutesForPlans("studio", ["plan"]);
    expect(byPlan.get("plan")).toEqual({ minutes: 20, sessionCount: 1 });
  });
  it("never renumbers an existing charted session: real, empty, real keeps today's numbers", async () => {
    db.rows = [{ ...charted, id: "later", started_at: "2026-12-20T15:00:00.000Z" }, empty, charted];
    await expect(getSessionNumberForClient("studio", "client", "charted")).resolves.toEqual({ sessionNumber: 1, totalMinutesBefore: 0 });
    await expect(getSessionNumberForClient("studio", "client", "later")).resolves.toEqual({ sessionNumber: 3, totalMinutesBefore: 20 });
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
  it("on the Dashboard row, a finished visit with an empty chart shows Charting needed and continues that chart", () => {
    expect(resolveNextAction({ status: "completed", clientId: "client", appointmentId: "visit", sessionId: "paid-empty", hasChartedArea: false, hasHistory: true })).toEqual({
      label: "Continue charting", href: "/clients/client/sessions/paid-empty", chip: "Charting needed",
    });
  });
});

describe("the empty chart is reused when the practitioner charts later", () => {
  it("the chart link for a visit reopens the chart already linked to it, so no second chart (and no second card payment) can start", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("app/(app)/clients/[id]/sessions/new/page.tsx", "utf8");
    expect(page).toMatch(/const linkedChart = appointmentId && !refusal\s*\? data\.sessions\.find\(\(s\) => s\.appointment_id === appointmentId && !s\.deleted_at\)/);
    expect(page).toMatch(/if \(linkedChart\) redirect\(`\/clients\/\$\{encodeURIComponent\(id\)\}\/sessions\/\$\{encodeURIComponent\(linkedChart\.id\)\}`\);/);
    expect(page.indexOf("if (linkedChart) redirect(")).toBeLessThan(page.indexOf("<ModalityPicker"));
  });
});
