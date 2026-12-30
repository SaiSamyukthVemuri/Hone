import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import AppointmentDetailPage from "@/app/(app)/calendar/[id]/page";
import type { AppointmentStatus, IntakeStatus } from "@/lib/types/database";

const requestClient = vi.hoisted(() => vi.fn());
const chartFixtures = vi.hoisted(() => ({ role: "practitioner", payment: vi.fn() }));
vi.mock("@/lib/billing/visit-payment-chart", () => ({ visitPaymentChart: chartFixtures.payment }));
// Loaded on the server by itself, so it cannot render here. Its own tests are in tests/lib/insurance and e2e/insurance.spec.ts.
vi.mock("@/components/insurance/visit-card", () => ({ VisitInsurance: () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: requestClient }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "staff", role: chartFixtures.role },
    studio: { id: "studio", name: "Studio", timezone: "UTC" },
  }),
}));
vi.mock("@/lib/sms/owner-delivery-notice", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/sms/owner-delivery-notice")>(),
  readOwnerNoticeSender: async () => null,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

type Chart = { id: string; started_at: string; modality: string; record_status?: string; deleted_at?: string };
async function renderAppointment(status: AppointmentStatus, intake: IntakeStatus | null = null, charts?: Chart[]) {
  const links: URLSearchParams[] = [];
  const startsAt = "2026-01-02T10:00:00Z";
  const reads: string[] = [];
  const intakeReads: URLSearchParams[] = [];
  requestClient.mockResolvedValue(createClient("https://studio.example", "test", {
    global: { fetch: async (request) => {
      const url = new URL(String(request));
      const table = url.pathname.split("/").at(-1);
      const filters = url.searchParams;
      if (table === "appointments") {
        return Response.json([{
          id: "visit", status, starts_at: startsAt, ends_at: "2026-01-02T11:00:00Z",
          client: { id: "client", name: "Test client" },
          service: { name: "Consultation", modality: "consultation" },
        }]);
      }
      if (table === "client_intake_forms") {
        intakeReads.push(filters);
        return Response.json(intake ? [{ status: intake }] : []);
      }
      if (table === "client_pinned_notes") return Response.json([{ id: "pinned", text: "Visible reminder" }]);
      if (table === "sessions" && filters.get("appointment_id") === "eq.visit") {
        reads.push("linked session");
        links.push(filters);
        return Response.json(charts ?? [{ id: "linked", started_at: startsAt, modality: "electrolysis" }]);
      }
      if (table === "client_clinical_notes") {
        const kind = filters.get("kind")?.replace(/^eq\./, "");
        reads.push(`note: ${kind}`);
        return Response.json([{
          id: kind, kind, practitioner_id: `author-${kind}`, occurred_at: startsAt, body: `Sample ${kind}`,
        }]);
      }
      return Response.json([]);
    } },
  }));
  const page = await AppointmentDetailPage({
    params: Promise.resolve({ id: "visit" }),
    searchParams: Promise.resolve({}),
  });
  return { html: renderToStaticMarkup(page), reads: reads.sort(), intakeReads, links };
}

it.each([
  ["submitted", "Awaiting review", true],
  ["reviewed", "Reviewed", true],
  ["in_progress", "Intake: started, not yet submitted.", false],
  [null, "Intake: no form on file.", false],
] as const)("reads only the latest intake status and shows the right review link for %s", async (status, label, reviewable) => {
  const { html, intakeReads } = await renderAppointment("confirmed", status);
  expect(intakeReads.map(params => Object.fromEntries(params))).toEqual([{
    select: "status", studio_id: "eq.studio", client_id: "eq.client",
    deleted_at: "is.null", order: "created_at.desc", limit: "1",
  }]);
  expect(html).toContain(label);
  expect(html.includes('href="/clients/client/intake"')).toBe(reviewable);
  expect(html.includes("Review intake")).toBe(reviewable);
});

it("skips the hidden session and note reads on a cancelled appointment", async () => {
  const { html, reads } = await renderAppointment("cancelled");
  expect(html).toContain("Cancelled");
  expect(html).toContain("Visible reminder");
  expect(html).not.toContain("/clients/client/sessions/linked");
  expect(html).not.toContain("appointment-consultation-notes");
  expect(reads).toEqual([]);
});

it.each(["confirmed", "no_show", "completed"] as const)("shows the linked session and both notes for %s", async (status) => {
  const { html, reads } = await renderAppointment(status);
  expect(html).toContain("/clients/client/sessions/linked");
  expect(html).toContain("Sample consultation");
  expect(html).toContain("Sample skin_hair_analysis");
  expect(reads).toEqual(["linked session", "note: consultation", "note: skin_hair_analysis"]);
});

const firstChart = { id: "first", modality: "laser", started_at: "2026-01-02T10:00:00Z" };
const secondChart = { id: "second", modality: "electrolysis", started_at: "2026-01-02T10:20:00Z" };

it("looks up live, scoped links without notes and never offers a void or deleted chart", async () => {
  const { html, links } = await renderAppointment("confirmed", null, [
    { ...firstChart, record_status: "void" },
    { ...secondChart, deleted_at: "2026-01-03T11:00:00Z" },
  ]);
  expect(links.map((p) => Object.fromEntries(p))).toEqual([{
    select: "id,started_at,modality", studio_id: "eq.studio", client_id: "eq.client",
    appointment_id: "eq.visit", deleted_at: "is.null", record_status: "neq.void", order: "started_at.desc",
  }]);
  expect(html).not.toContain("/clients/client/sessions/first");
  expect(html).not.toContain("/clients/client/sessions/second");
});

it("retains both live charts without looking up payment details for a practitioner", async () => {
  chartFixtures.payment.mockClear();
  const { html } = await renderAppointment("completed", null, [
    { ...secondChart, id: "discarded", record_status: "void" }, firstChart, secondChart,
  ]);
  expect(html).toContain("/clients/client/sessions/first");
  expect(html).toContain("/clients/client/sessions/second");
  expect(html).not.toContain("/clients/client/sessions/discarded");
  expect(chartFixtures.payment).not.toHaveBeenCalled();
});

it.each([
  ["first", "first"], ["outside-visit", "second"],
])("for the owner with a completed visit prefers only a linked payment chart (%s)", async (paidId, expected) => {
  chartFixtures.role = "owner";
  chartFixtures.payment.mockReset().mockResolvedValue({ ok: true, sessionId: paidId });
  try {
    const { html } = await renderAppointment("completed", null, [firstChart, secondChart]);
    expect(chartFixtures.payment).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), { studioId: "studio", appointmentId: "visit" },
    );
    expect(html).toContain("/clients/client/sessions/" + expected);
    expect(html).not.toContain("/clients/client/sessions/outside-visit");
    expect(html).toContain("Linked session: " + (expected === "first" ? "laser" : "electrolysis"));
  } finally {
    chartFixtures.role = "practitioner";
    chartFixtures.payment.mockReset();
  }
});
