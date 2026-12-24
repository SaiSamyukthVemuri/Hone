import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ choices: null as unknown, studio: {} as Record<string, boolean> }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: () => {} }) }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { id: "owner-id", role: "owner" }, studio: { id: "studio-id", ...s.studio } }),
}));
vi.mock("@/lib/booking/queries", () => ({
  getAllServices: async () => [{
    id: "svc-id", name: "Synthetic service", active: true, default_duration_minutes: 30, price_cents: null, modality: "electrolysis", sort_order: 0,
  }],
  servicesHaveCalendarColor: async () => false,
}));
vi.mock("@/app/(app)/settings/services/actions", () => ({
  createServiceAction: vi.fn(), toggleServiceActiveAction: vi.fn(), updateServiceAction: vi.fn(),
}));
vi.mock("@/app/(app)/settings/services/practitioner-actions", () => ({ setServicePractitionersAction: vi.fn() }));
vi.mock("@/app/(app)/settings/services/service-practitioner-choices", () => ({ loadServicePractitionerChoices: async () => s.choices }));
vi.mock("@/app/(app)/settings/services/ServiceOrderList", () => ({
  ServiceOrderList: ({ rows }: { rows: { practitioners?: React.ReactNode }[] }) => rows.map((r) => r.practitioners),
  ServiceSaveForm: () => null,
}));

const team = [
  { id: "owner-id", name: "Synthetic owner", owner: true },
  { id: "ana-id", name: "Synthetic one", owner: false },
];
async function markup() {
  const { default: Page } = await import("@/app/(app)/settings/services/page");
  return renderToStaticMarkup(await Page());
}
const isChecked = (html: string, id: string) => new RegExp(`<input[^>]*type="checkbox"[^>]*>`, "g")[Symbol.match](html)!
  .find((tag) => tag.includes(`value="${id}"`))!.includes("checked");

beforeEach(() => { s.choices = null; s.studio = {}; });

describe("who offers this service, on the service menu", () => {
  it("a failed read says so instead of hiding the list", async () => {
    expect(await markup()).toContain("load who offers this service");
  });
  it("a one-person studio is not asked", async () => {
    s.choices = { practitioners: [team[0]], eligibleByService: {} };
    expect(await markup()).not.toContain("who offer this service");
  });
  it("a service with no list is offered by everyone, as booking treats it", async () => {
    s.choices = { practitioners: team, eligibleByService: {} };
    expect(isChecked(await markup(), "ana-id")).toBe(true);
    s.choices = { practitioners: team, eligibleByService: { "svc-id": ["owner-id"] } };
    expect(isChecked(await markup(), "ana-id")).toBe(false);
  });
  it.each([
    [{ practitioner_hours_enabled: true }, true],
    [{ public_practitioner_choice_enabled: true, booking_steps_v6_enabled: true }, true],
    [{ public_practitioner_choice_enabled: true }, false],
    [{}, false],
    [{ practitioner_capacity_enabled: true, practitioner_hours_enabled: true, public_practitioner_choice_enabled: true, booking_steps_v6_enabled: true }, false],
  ])("says the list covers online booking only when that is so: %o", async (studio, shown) => {
    s.studio = studio;
    s.choices = { practitioners: team, eligibleByService: {} };
    expect((await markup()).includes("This applies to online booking only.")).toBe(shown);
  });
});
