// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import ServicesSettingsPage from "@/app/(app)/settings/services/page";
import { ServiceFields } from "@/app/(app)/settings/services/ServiceFields";
import { createServiceAction, updateServiceAction } from "@/app/(app)/settings/services/actions";
import { getAllServices, servicesHaveCalendarColor } from "@/lib/booking/queries";

vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { role: "owner" },
    studio: { id: "studio", postcare_delivery_mode: "auto_on_complete" },
  }),
}));
vi.mock("@/lib/booking/queries", () => ({ getAllServices: vi.fn(), servicesHaveCalendarColor: vi.fn() }));
vi.mock("@/app/(app)/settings/services/ServiceFields", { spy: true });
vi.mock("@/app/(app)/settings/services/actions", () => ({
  createServiceAction: vi.fn(async () => ({ ok: true })),
  updateServiceAction: vi.fn(async () => ({ ok: true })),
  toggleServiceActiveAction: vi.fn(),
  moveServiceAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));

const service = {
  id: "first", name: "First visit", active: true, sort_order: 10, default_duration_minutes: 35,
  calendar_color: "violet", price_cents: 7225, modality: "Custom treatment",
  description: "Consultation", pre_care_instructions: "Before", studio_id: "studio",
  created_at: "2026-01-01", updated_at: "2026-01-02", private_column: "never forward",
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  vi.clearAllMocks();
});

async function renderEditor() {
  const host = document.createElement("div");
  root = createRoot(host);
  const page = await ServicesSettingsPage();
  await act(async () => root.render(page));
  return host.querySelector("form")!;
}

it.each([[null, "studio"], [false, "off"], [true, "on"]] as const)(
  "passes only editable defaults and submits the %s aftercare override",
  async (autoSend, choice) => {
    const row = { ...service, postcare_auto_send: autoSend, postcare_aftercare_text: "After" };
    vi.mocked(getAllServices).mockResolvedValue([row]);
    vi.mocked(servicesHaveCalendarColor).mockResolvedValue(true);
    const form = await renderEditor();
    expect(vi.mocked(ServiceFields).mock.calls[0][0]).toEqual({
      calendar: { color: "violet", timeFormat: "12h" },
      defaults: {
        name: "First visit", duration: 35, priceDollars: 72.25, modality: "Custom treatment",
        description: "Consultation", preCareInstructions: "Before",
        aftercare: { choice, text: "After", studioAutoSend: true, maxLength: 5000 },
      },
    });
    expect(form.querySelector('[name="postcare_auto_send"] option')?.textContent).toBe("Use the studio setting (on)");
    expect(form.querySelector<HTMLTextAreaElement>('[name="postcare_aftercare_text"]')?.maxLength).toBe(5000);
    await act(async () => form.requestSubmit());
    expect(Object.fromEntries(vi.mocked(updateServiceAction).mock.calls[0][0])).toEqual({
      id: "first", calendar_color: "violet", name: "First visit", default_duration_minutes: "35",
      price_dollars: "72.25", modality: "Custom treatment", description: "Consultation",
      pre_care_instructions: "Before", postcare_auto_send: choice, postcare_aftercare_text: "After",
    });
  },
);

it("omits unavailable fields and preserves a zero price on older services", async () => {
  vi.mocked(getAllServices).mockResolvedValue([{ ...service, price_cents: 0 }]);
  vi.mocked(servicesHaveCalendarColor).mockResolvedValue(false);
  const form = await renderEditor();
  expect(Object.fromEntries(new FormData(form))).toEqual({
    id: "first", name: "First visit", default_duration_minutes: "35", price_dollars: "0",
    modality: "Custom treatment", description: "Consultation", pre_care_instructions: "Before",
  });
});

it("creates with the original defaults and no existing ID or aftercare override", async () => {
  vi.mocked(getAllServices).mockResolvedValue([]);
  vi.mocked(servicesHaveCalendarColor).mockResolvedValue(true);
  const form = await renderEditor();
  const name = form.querySelector<HTMLInputElement>('[name="new_service_name"]')!;
  expect(name.value).toBe("");
  name.value = "New visit";
  expect(form.checkValidity()).toBe(false);
  await act(async () => form.querySelector<HTMLInputElement>('input[value="public"]')!.click());
  await act(async () => form.requestSubmit());
  expect(Object.fromEntries(vi.mocked(createServiceAction).mock.calls[0][0])).toEqual({
    calendar_color: "sky", new_service_name: "New visit", visibility: "public", default_duration_minutes: "60", price_dollars: "",
    modality: "", description: "", pre_care_instructions: "",
  });
});
