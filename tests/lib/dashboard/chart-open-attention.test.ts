import { describe, expect, it } from "vitest";
import { buildNeedsAttention } from "@/lib/dashboard/needs-attention-model";
import { buildMissingRecordsAssistant, chartIsOpen, CHART_OPEN_GRACE_MS } from "@/lib/dashboard/missing-records-assistant";
import type { DashboardTodo } from "@/lib/dashboard/todo-model";

const NO_TODO: DashboardTodo = { items: [], hasItems: false, moreCount: 0 };
const session = (over: Record<string, unknown> = {}) => ({
  sessionId: "s1",
  clientId: "c1",
  clientName: "Client One",
  startedAt: "2026-12-10T15:00:00.000Z",
  hasTreatmentArea: true,
  aftercareMarked: true,
  probeLotMissing: false,
  chartOpen: true,
  ...over,
});

describe("an unfinished chart is its own Needs attention item", () => {
  it("lists an open chart with a Finish chart action on the session", () => {
    const a = buildMissingRecordsAssistant({ unchartedAppointments: [], sessions: [session()], incompleteIntakes: [] });
    expect(a.items).toEqual([
      expect.objectContaining({
        id: "chart_open:s1",
        type: "chart_open",
        chip: "Chart open",
        actionLabel: "Finish chart",
        href: "/clients/c1/sessions/s1",
        sessionId: "s1",
      }),
    ]);
  });

  it("lists nothing for a finished chart", () => {
    const a = buildMissingRecordsAssistant({ unchartedAppointments: [], sessions: [session({ chartOpen: false })], incompleteIntakes: [] });
    expect(a.items).toEqual([]);
  });

  it("keeps an open chart and an outstanding payment for the same client as separate items with separate actions", () => {
    const assistant = buildMissingRecordsAssistant({ unchartedAppointments: [], sessions: [session()], incompleteIntakes: [] });
    const out = buildNeedsAttention({
      assistant,
      intakesAwaitingReview: [],
      todo: NO_TODO,
      unpaid: [{ appointmentId: "a1", clientId: "c1", clientName: "Client One", endsAt: "2026-12-10T16:00:00.000Z", balance: { kind: "owed", outstandingCents: 5000, currency: "cad" } }],
    });
    const items = out.clients.find((c) => c.clientId === "c1")!.items;
    const open = items.find((i) => i.kind === "chart_open");
    const unpaid = items.find((i) => i.kind === "unpaid");
    expect(open).toMatchObject({ label: "Chart open", actionLabel: "Finish chart", href: "/clients/c1/sessions/s1" });
    expect(unpaid).toMatchObject({ actionLabel: "Collect", checkoutAppointmentId: "a1" });
    expect(open!.id).not.toBe(unpaid!.id);
  });
});

describe("which charts count as open", () => {
  const now = Date.parse("2026-12-18T20:00:00.000Z");
  const row = (over: Record<string, unknown> = {}) => ({
    started_at: new Date(now - CHART_OPEN_GRACE_MS - 1).toISOString(),
    chart_completed_at: null,
    chart_completion_tracked: true,
    ...over,
  });
  it("a tracked, charted, unfinished session past the grace period is open", () => {
    expect(chartIsOpen(row(), true, now)).toBe(true);
  });
  it("is not open while being charted, when finished, when empty, or for a session from before tracking began", () => {
    expect(chartIsOpen(row({ started_at: new Date(now - 60_000).toISOString() }), true, now)).toBe(false);
    expect(chartIsOpen(row({ chart_completed_at: "2026-12-18T19:00:00.000Z" }), true, now)).toBe(false);
    expect(chartIsOpen(row(), false, now)).toBe(false);
    expect(chartIsOpen(row({ chart_completion_tracked: false }), true, now)).toBe(false);
  });
});
