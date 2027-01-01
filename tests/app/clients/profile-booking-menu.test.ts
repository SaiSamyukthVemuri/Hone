// @vitest-environment jsdom
import { createClient as database } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { BookAppointment } from "@/app/(app)/clients/[id]/BookAppointment";
import { getActiveServices } from "@/lib/clients/profile-booking";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: vi.fn(), usePathname: vi.fn(), useSearchParams: vi.fn(),
}));
vi.mock("@/app/(app)/clients/[id]/booking-actions", () => ({}));
vi.mock("@/app/(app)/calendar/actions", () => ({}));

const fetch = vi.fn<typeof globalThis.fetch>();
beforeEach(() => { fetch.mockReset(); });
vi.mocked(createClient).mockResolvedValue(database("https://unit.invalid", "fixture", {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch },
}));

const menu = [
  { id: "a", name: "Arms", modality: "laser", sort_order: 0, default_duration_minutes: 45, price_cents: 8500, staff_booking: null },
  { id: "b", name: "Blend", modality: "electrolysis", sort_order: 0, default_duration_minutes: 60, price_cents: 0, staff_booking: null },
  { id: "c", name: "Check", modality: null, sort_order: 0, default_duration_minutes: 15, price_cents: null, staff_booking: null },
  { id: "d", name: "Detail", modality: "electrolysis", sort_order: 0, default_duration_minutes: 30, price_cents: 4250, staff_booking: null },
  { id: "e", name: "First consultation", modality: null, sort_order: 1, default_duration_minutes: 10, price_cents: null, staff_booking: null },
  { id: "f", name: "Finish", modality: "electrolysis", sort_order: 1, default_duration_minutes: 15, price_cents: null, staff_booking: null },
  { id: "g", name: "Glow", modality: "custom", sort_order: 2, default_duration_minutes: 20, price_cents: null, staff_booking: null },
];

function render(services: Awaited<ReturnType<typeof getActiveServices>>, isOwner: boolean, initiallyOpen: boolean) {
  const page = document.createElement("div");
  page.innerHTML = renderToStaticMarkup(createElement(BookAppointment, {
    services, isOwner, initiallyOpen, clientId: "client", defaultDate: "2030-01-07", timezone: "UTC", timeFormat: "12h",
    currentPractitionerId: "viewer", currentPractitionerName: "Viewer", practitionerCapacityEnabled: false,
  }));
  return page;
}

it.each([true, false])("reads and sends only the profile menu fields for owner=%s", async (isOwner) => {
  fetch.mockImplementation(async () => Response.json(
    menu.map(row => ({ ...row, description: "private", pre_care_instructions: "extra" })),
  ));
  const services = await getActiveServices("studio", { includePrices: isOwner });
  expect(fetch).toHaveBeenCalledOnce();
  const [input, init] = fetch.mock.calls[0];
  const url = new URL(String(input));
  expect(init?.method).toBe("GET");
  expect(url.pathname).toBe("/rest/v1/services");
  const query = url.searchParams;
  expect(query.get("studio_id")).toBe("eq.studio");
  expect(query.get("or")).toBe("(active.eq.true,staff_booking.eq.enabled)");
  expect(query.has("active")).toBe(false);
  expect(query.get("order")).toBe("sort_order.asc,name.asc");
  const fields = ["id", "name", "modality", "sort_order", "default_duration_minutes", "staff_booking"];
  if (isOwner) fields.push("price_cents");
  expect(query.get("select")?.split(",").sort()).toEqual(fields.sort());
  expect(services).toStrictEqual(isOwner ? menu : menu.map(row => ({ ...row, price_cents: null })));

  const closed = render(services, isOwner, false);
  expect(closed.querySelector("button")?.textContent).toContain("Book appointment");
  expect(closed.querySelector("select")).toBeNull();
  const select = render(services, isOwner, true).querySelector("select")!;
  expect(select.value).toBe("e");
  expect([...select.querySelectorAll("optgroup")].map(group => group.label)).toEqual([
    "Consultation", "Electrolysis", "Laser", "Custom", "Other",
  ]);
  expect([...select.options].map(option => [option.value, option.text])).toEqual([
    ["e", "First consultation · 10 min"],
    ["d", isOwner ? "30 min · $43" : "30 min"],
    ["b", isOwner ? "60 min · $0" : "60 min"],
    ["f", "15 min"],
    ["a", isOwner ? "Arms · $85" : "Arms"],
    ["g", "Glow · 20 min"],
    ["c", "Check · 15 min"],
  ]);
});

it("names a staff-only service and marks it beside a public one of the same length", async () => {
  fetch.mockResolvedValueOnce(Response.json([menu[3], { ...menu[3], id: "s", name: "Private detail", staff_booking: "enabled" }]));
  const page = render(await getActiveServices("studio", { includePrices: false }), false, true);
  expect([...page.querySelectorAll("option")].map(option => option.text)).toEqual(["30 min", "Private detail · 30 min · Staff only"]);
});

it("reads fresh services and keeps an ungrouped menu distinct from an empty one", async () => {
  fetch.mockResolvedValueOnce(Response.json([menu[2]])).mockResolvedValueOnce(Response.json([]));
  const read = () => getActiveServices("studio", { includePrices: false });
  const single = render(await read(), false, true);
  expect(single.querySelector("optgroup")).toBeNull();
  expect(single.querySelector("option")?.textContent).toBe("Check · 15 min");
  expect(render(await read(), false, true).textContent).toContain("Add services in Settings");
});

it.each([null, {}, "incomplete"])("does not mistake an incomplete response for a studio without services", async data => {
  fetch.mockResolvedValueOnce(Response.json(data));
  await expect(getActiveServices("studio", { includePrices: true })).rejects.toThrow(/^Failed to load services: unknown$/);
});

it.each([
  { row: null },
  { row: {} },
  { row: { ...menu[0], price_cents: undefined } },
  { row: { ...menu[0], price_cents: "8500" } },
  { row: { ...menu[0], sort_order: null } },
  { row: { ...menu[0], default_duration_minutes: undefined } },
  { row: { ...menu[0], modality: undefined } },
  { row: { ...menu[0], name: null } },
  { row: { ...menu[0], id: "" } },
  { row: { ...menu[0], staff_booking: "archived" } },
])("rejects a partial menu even after a valid owner row", async ({ row }) => {
  fetch.mockResolvedValueOnce(Response.json([menu[1], row]));
  await expect(getActiveServices("studio", { includePrices: true })).rejects.toThrow(/^Failed to load services: unknown$/);
});

it("accepts a restricted response without any price column", async () => {
  fetch.mockResolvedValueOnce(Response.json([{ ...menu[0], price_cents: undefined }]));
  await expect(getActiveServices("studio", { includePrices: false })).resolves.toStrictEqual([{ ...menu[0], price_cents: null }]);
});

it("refuses failed reads without exposing database details or showing an empty menu", async () => {
  fetch.mockResolvedValueOnce(Response.json({ code: "42501", message: "private" }, { status: 403 }));
  await expect(getActiveServices("studio", { includePrices: false })).rejects.toThrow(/^Failed to load services: 42501$/);
});

it("refuses an aborted request instead of falling back to an earlier result", async () => {
  const read = () => getActiveServices("studio", { includePrices: true });
  fetch.mockResolvedValueOnce(Response.json(menu)).mockRejectedValueOnce(new DOMException("aborted", "AbortError"));
  expect(await read()).toEqual(menu);
  await expect(read()).rejects.toThrow(/^Failed to load services: unknown$/);
});
