import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ service: {} as Record<string, unknown> }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio: { id: "s-1", timezone: "America/Toronto" } }),
}));
vi.mock("@/lib/booking/queries", () => ({ getAllServices: async () => [reads.service], servicesHaveCalendarColor: async () => true }));
vi.mock("@/app/(app)/settings/services/service-practitioner-choices", async (original) => ({ ...(await original<object>()), loadServicePractitionerChoices: async () => null }));
vi.mock("@/app/(app)/settings/services/actions", () => ({ createServiceAction: vi.fn(), toggleServiceActiveAction: vi.fn(), updateServiceAction: vi.fn() }));
vi.mock("@/app/(app)/settings/services/ServiceOrderList", () => ({
  ServiceOrderList: ({ rows }: { rows: { id: string; editor: ReactNode }[] }) => createElement(Fragment, null, ...rows.map((r) => createElement("div", { key: r.id }, r.editor))),
  ServiceSaveForm: ({ children }: { children: ReactNode }) => createElement("form", null, children),
}));

const { default: Page } = await import("@/app/(app)/settings/services/page");
const SERVICE = { id: "sv-1", name: "Electrolysis", active: true, default_duration_minutes: 30, price_cents: 5000, modality: "electrolysis", sort_order: 10, calendar_color: null, description: null, pre_care_instructions: null };
const page = async (extra: Record<string, unknown>) => {
  reads.service = { ...SERVICE, ...extra };
  return renderToStaticMarkup(await Page());
};

it("opens the service menu with no aftercare fields while the 0511 columns are absent", async () => {
  const html = await page({});
  expect(html).toContain("Electrolysis");
  expect(html).not.toContain('name="postcare_auto_send"');
  expect(html).not.toContain('name="postcare_aftercare_text"');
});

it("offers them once the columns exist, starting on the studio setting", async () => {
  const html = await page({ postcare_aftercare_text: null, postcare_auto_send: null });
  expect(html).toContain('name="postcare_auto_send"');
  expect(html).toMatch(/<option value="studio" selected="">Use the studio setting \(off\)<\/option>/);
});
