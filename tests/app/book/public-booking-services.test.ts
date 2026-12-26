// @vitest-environment jsdom
import { PostgrestClient } from "@supabase/postgrest-js";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import PublicBookingPage from "@/app/book/[slug]/page";
import { PublicBookForm } from "@/app/book/[slug]/PublicBookForm";

const postgrest = vi.fn<typeof fetch>();
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => new PostgrestClient("https://studio.example.test/rest/v1", { fetch: postgrest }),
}));
vi.mock("@/app/book/[slug]/signup-actions", () => ({}));
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({}));
vi.mock("@/app/book/[slug]/visit/finish/actions", () => ({}));
vi.mock("@/app/portal/login/actions", () => ({}));
vi.mock("@/app/portal/logout/actions", () => ({}));
vi.mock("@/app/book/[slug]/PublicBookForm", { spy: true });
vi.mock("@/app/book/[slug]/actions", () => ({ fetchPublicSlotsAction: async () => ({ ok: true, slots: [] }) }));
vi.mock("@/app/book/[slug]/first-visit-actions", () => ({
  firstVisitPractitionersAction: async () => ({ ok: true, practitioners: [] }),
  firstVisitSlotsAction: async () => ({ ok: true, days: [] }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/portal/session", () => ({ getCurrentPortalSessionState: async () => ({ kind: "none" }) }));
vi.mock("@/app/portal/login/LoginForm", () => ({ PortalLoginForm: () => null }));

const menu = [
  { id: "a", name: "Initial visit", modality: "consultation", sort_order: 10, default_duration_minutes: 45, price_cents: 5000 },
  { id: "b", name: "Short consultation", modality: null, sort_order: 10, default_duration_minutes: 15, price_cents: 0 },
  { id: "c", name: "Laser", modality: "laser", sort_order: 20, default_duration_minutes: 30, price_cents: null },
];
const rows = menu.map((service) => ({
  ...service, studio_id: "studio", active: true, calendar_color: "blue", description: "Internal description",
  pre_care_instructions: "Internal pre-care instructions", postcare_aftercare_text: "Internal aftercare instructions",
  postcare_auto_send: true, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([false, true])("sends only menu fields and displays consultations in order (steps first: %s)", async (stepsFirst) => {
  vi.mocked(PublicBookForm).mockClear();
  const queries: URLSearchParams[] = [];
  postgrest.mockImplementation(async (input) => {
    const { pathname, searchParams } = new URL(String(input));
    if (pathname === "/rest/v1/studios") return Response.json([{
      id: "studio", slug: "demo-studio", name: "Demo Studio", timezone: "America/Toronto", public_booking_horizon_months: 3,
      booking_steps_v6_enabled: stepsFirst, new_client_admission_mode: "open", new_client_admission_mode_set_at: "2026-01-01",
    }]);
    if (pathname === "/rest/v1/studio_availability_default") return Response.json([{ is_open: true, open_time: "09:00", close_time: "17:00" }]);
    if (pathname === "/rest/v1/consent_form_templates") return Response.json([]);
    if (pathname === "/rest/v1/studio_sms_identities") return Response.json([]);
    if (pathname.startsWith("/rest/v1/rpc/")) return Response.json(null);
    if (pathname !== "/rest/v1/services") throw new Error(`Unexpected request for ${pathname}`);
    queries.push(searchParams);
    const columns = (searchParams.get("select") ?? "*").split(",");
    return new Response(JSON.stringify(rows, columns.includes("*") ? undefined : columns));
  });

  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    const page = await PublicBookingPage({ params: Promise.resolve({ slug: "demo-studio" }) });
    await act(async () => root.render(page));
    expect(queries).toHaveLength(1);
    expect(Object.fromEntries(queries[0])).toMatchObject({
      studio_id: "eq.studio", active: "eq.true", order: "sort_order.asc,name.asc,id.asc",
    });
    const { services } = vi.mocked(PublicBookForm).mock.calls.at(-1)![0];
    const start = [...host.querySelectorAll("button")].find((button) => button.textContent?.includes("Book a consultation"));
    await act(async () => start!.click());
    if (stepsFirst) {
      const radios = host.querySelectorAll<HTMLInputElement>('input[name="service"]');
      expect([...radios].map((radio) => radio.labels?.[0].textContent)).toEqual([
        expect.stringMatching(/^Initial visit\s*45 min · \$50$/),
        expect.stringMatching(/^Short consultation\s*15 min · Free$/),
      ]);
    } else {
      const options = host.querySelector("select")!.options;
      expect([...options].map((option) => [option.value, option.textContent])).toEqual([
        ["b", "Short consultation · 15 min · $0"],
        ["a", "Initial visit · 45 min · $50"],
      ]);
    }
    expect(services).toEqual(menu);
  } finally {
    await act(async () => root.unmount());
  }
});
