import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import AppointmentDetailPage from "@/app/(app)/calendar/[id]/page";
import type { AppointmentStatus, IntakeStatus } from "@/lib/types/database";

const requestClient = vi.hoisted(() => vi.fn());
// Loaded on the server by itself, so it cannot render here. Its own tests are in tests/lib/insurance and e2e/insurance.spec.ts.
vi.mock("@/components/insurance/visit-card", () => ({ VisitInsurance: () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: requestClient }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "staff", role: "practitioner" },
    studio: { id: "studio", name: "Studio", timezone: "UTC" },
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

async function renderAppointment(status: AppointmentStatus, intake: IntakeStatus | null = null) {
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
        return Response.json([{ id: "linked", started_at: startsAt, modality: "electrolysis" }]);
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
  return { html: renderToStaticMarkup(page), reads: reads.sort(), intakeReads };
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
