import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import AppointmentDetailPage from "@/app/(app)/calendar/[id]/page";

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

async function renderVisit(client: { email: string | null } | null, status = "completed") {
  let previewReads = 0;
  requestClient.mockResolvedValue(createClient("https://studio.example", "test", {
    global: { fetch: async (request) => {
      const url = new URL(String(request));
      const select = url.searchParams.get("select") ?? "";
      if (!url.pathname.endsWith("/appointments")) return Response.json([]);
      if (select.includes("postcare_override_text")) {
        previewReads++;
        return Response.json([{ postcare_override_text: "Visit instructions." }]);
      }
      if (!select.includes("client:clients")) return Response.json([]);
      return Response.json([{
        id: "visit", status, starts_at: "2026-01-02T10:00:00Z", ends_at: "2026-01-02T11:00:00Z",
        client: client && { id: "client", name: "Sample client", ...client },
        service: { name: "Treatment", modality: "electrolysis" },
      }]);
    } },
  }));
  const page = await AppointmentDetailPage({
    params: Promise.resolve({ id: "visit" }),
    searchParams: Promise.resolve({}),
  });
  return { html: renderToStaticMarkup(page), previewReads };
}

it.each([null, " \t "])("shows the missing email notice without reading aftercare for %j", async (email) => {
  const { html, previewReads } = await renderVisit({ email });
  expect(html).toContain("postcare-no-client-email");
  expect(html).not.toContain('data-testid="visit-aftercare"');
  expect(previewReads).toBe(0);
});

it("omits postcare and its read when the appointment has no joined client", async () => {
  const { html, previewReads } = await renderVisit(null);
  expect(html).not.toContain("Postcare email");
  expect(previewReads).toBe(0);
});

it.each(["completed", "cancelled"])("loads visit controls for a %s appointment with an email", async (status) => {
  const { html, previewReads } = await renderVisit({ email: " client@example.test " }, status);
  expect(html).toContain("Uses text written for this visit.");
  expect(previewReads).toBe(1);
});
