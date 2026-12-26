import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import AppointmentDetailPage from "@/app/(app)/calendar/[id]/page";
import { getTreatmentPlansForClient } from "@/lib/treatment-plans/queries";

const serverClient = vi.hoisted(() => vi.fn());
// Loaded on the server by itself, so it cannot render here. Its own tests are in tests/lib/insurance and e2e/insurance.spec.ts.
vi.mock("@/components/insurance/visit-card", () => ({ VisitInsurance: () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: serverClient }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "staff", role: "practitioner" },
    studio: { id: "studio", name: "Studio", timezone: "UTC" },
  }),
}));
vi.mock("@/lib/client-pinned-notes/queries", () => ({ getPinnedNotesForClient: async () => [] }));
vi.mock("@/lib/client-tags/queries", () => ({ getClientTags: async () => [] }));
vi.mock("@/lib/intake/queries", () => ({ getLatestIntakeForClient: async () => null }));
vi.mock("@/lib/clinical-notes/queries", () => ({ getClinicalNotesSummary: async () => null }));
vi.mock("@/lib/sessions/last-treatment-loader", () => ({
  loadLastChartedTreatmentForClient: async () => ({ narrative: { plan: null, legacySessionNotes: null } }),
}));
vi.mock("@/lib/appointments/booking-attribution-load", () => ({ loadBookingAttribution: async () => new Map() }));
vi.mock("@/lib/postcare/visit-aftercare", () => ({ loadVisitAftercareView: async () => ({ aftercareText: null }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/app/(app)/calendar/AppointmentLifecycleActions", () => ({ AppointmentLifecycleActions: () => null }));
vi.mock("@/components/appointment/postcare-section", () => ({ PostcareSection: () => null }));

const plans = [
  { id: "new", name: "New plan", status: "active", suggested_visit_count: 6 },
  { id: "old", name: "Older plan", status: "active", suggested_visit_count: 0 },
  { id: "closed", name: "Closed plan", status: "closed", suggested_visit_count: 4 },
];

function fixture(scenario: "charted" | "uncharted" | "empty" | "no client", failTable?: string) {
  const reads: URL[] = [];
  let active = 0;
  let peak = 0;
  const client = scenario === "no client" ? null : { id: "client", name: "Test client" };
  const sessions = [
    {
      treatment_plan_id: "new", modality: "electrolysis", deleted_at: null,
      id: "visit", client_id: "client", started_at: "2026-01-01T10:00:00Z",
      blocks: scenario === "uncharted" ? [] : [{ minutes_performed: 35, deleted_at: null }],
    },
    { treatment_plan_id: "new", modality: "laser", deleted_at: null },
    { treatment_plan_id: "old", modality: "laser", deleted_at: null },
    { treatment_plan_id: "new", modality: "laser", deleted_at: "2026-01-01T11:00:00Z" },
  ];
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const table = url.pathname.split("/").at(-1);
    const q = url.searchParams;
    if (table === "appointments") return Response.json([{
      id: "appt", client, status: "confirmed", starts_at: "2026-01-02T10:00:00Z",
      ends_at: "2026-01-02T11:00:00Z", duration_minutes: 60,
    }]);
    if (table === "sessions" && q.has("appointment_id")) return Response.json([]);
    reads.push(url);
    peak = Math.max(peak, ++active);
    await new Promise<void>((resolve) => setImmediate(resolve));
    active--;
    if (table === failTable) return Response.json({ code: "42501" }, { status: 403 });
    if (table === "treatment_plans") return Response.json(scenario === "empty" ? [] : plans);
    if (table === "treatment_plan_stages") return Response.json([{ plan_id: "new", id: "stage" }]);
    if (table === "sessions") return Response.json(sessions.filter(s =>
      (!q.has("modality") || q.get("modality") === "eq." + s.modality) &&
      (!q.has("deleted_at") || s.deleted_at === null)
    ));
    throw new Error("Unexpected request " + url);
  };
  serverClient.mockResolvedValue(createClient("https://plans.example.test", "synthetic-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch },
  }));
  return { reads, peak: () => peak };
}

async function renderAppointment() {
  const page = await AppointmentDetailPage({
    params: Promise.resolve({ id: "appt" }), searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(page);
}

it.each(["charted", "uncharted"] as const)("shows attached sessions across modalities for %s visits", async scenario => {
  const { reads } = fixture(scenario);
  const html = await renderAppointment();
  expect(html).toMatch(/New plan.*2 sessions of ~6.*Older plan.*1 session</);
  expect(html).not.toContain("Closed plan");
  expect(reads).toHaveLength(2);
  expect(Object.fromEntries(reads[0].searchParams)).toEqual({
    select: "*", studio_id: "eq.studio", client_id: "eq.client", order: "status.asc,created_at.desc",
  });
  expect(Object.fromEntries(reads[1].searchParams)).toEqual({
    select: "treatment_plan_id", studio_id: "eq.studio", treatment_plan_id: "in.(new,old,closed)", deleted_at: "is.null",
  });
});

it.each(["empty", "no client"] as const)("keeps the empty state for %s", async scenario => {
  const { reads } = fixture(scenario);
  const html = await renderAppointment();
  expect(html).toContain("No active treatment plan yet.");
  expect(html.includes("Open treatment plans")).toBe(scenario === "empty");
  expect(reads).toHaveLength(scenario === "empty" ? 1 : 0);
});

it.each([
  ["treatment_plans", "Failed to load plans"],
  ["sessions", "Failed to load plan counts"],
])("propagates %s errors instead of showing an empty plan or zero visits", async (table, message) => {
  fixture("charted", table);
  await expect(renderAppointment()).rejects.toThrow(message + ": 42501");
});

it("still loads stages and electrolysis minutes for the client profile", async () => {
  const { reads, peak } = fixture("charted");
  const result = await getTreatmentPlansForClient("studio", "client");
  expect(result[0]).toMatchObject({
    id: "new", attached_count: 2, stages: [{ id: "stage" }], actual_logged_minutes: 35, actual_session_count: 1,
  });
  expect(peak()).toBe(3);
  expect(reads).toHaveLength(4);
});
