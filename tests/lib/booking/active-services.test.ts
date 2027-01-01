import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { getActiveServices } from "@/lib/booking/queries";
import type { ServiceMenuItem } from "@/lib/booking/format";
import type { Service } from "@/lib/types/database";
import { isBookableByNewClient } from "@/lib/booking/consultation";
import { SERVICE_COLUMNS_WITHOUT_PRICE } from "@/lib/clients/profile-pricing";

const request = vi.fn<typeof fetch>();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => createClient("https://fixture.test", "fixture", { global: { fetch: request } }),
}));

beforeEach(() => { request.mockReset(); });

function expectMenuRead(columns: string, availability: Record<string, string> = { active: "eq.true" }) {
  expect(request).toHaveBeenCalledOnce();
  const url = new URL(String(request.mock.calls[0][0]));
  expect(url.pathname).toBe("/rest/v1/services");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    select: columns,
    studio_id: "eq.studio",
    ...availability,
    order: "sort_order.asc,name.asc",
  });
}

describe("active services", () => {
  it("reads just the Calendar menu with staff-only services and preserves tied order, null and free prices", async () => {
    const rows = [
      { id: "2", name: "Consultation", modality: null, sort_order: 1, default_duration_minutes: 30, price_cents: null, staff_booking: null },
      { id: "1", name: "Follow-up", modality: "laser", sort_order: 1, default_duration_minutes: 15, price_cents: 0, staff_booking: "enabled" },
    ];
    request.mockResolvedValueOnce(Response.json(rows));
    const services = await getActiveServices("studio", "calendar");
    expectTypeOf(services).toEqualTypeOf<ServiceMenuItem[]>();
    expectMenuRead("id,name,modality,sort_order,default_duration_minutes,price_cents,staff_booking", {
      or: "(active.eq.true,staff_booking.eq.enabled)",
    });
    expect(services).toStrictEqual(rows);
  });

  it("keeps the active check and consultation name fallback without reading prices for readiness", async () => {
    const service = { active: true, name: "Initial consultation", modality: null, default_duration_minutes: 45 };
    request.mockResolvedValueOnce(Response.json([service]));
    const services = await getActiveServices("studio", "readiness");
    expectTypeOf(services).toEqualTypeOf<Pick<Service, "active" | "name" | "modality" | "default_duration_minutes">[]>();
    expectMenuRead("active,name,modality,default_duration_minutes");
    expect(services).toStrictEqual([service]);
    expect(isBookableByNewClient(services[0])).toBe(true);
    expect(isBookableByNewClient({ ...services[0], active: false })).toBe(false);
  });

  it.each([undefined, true, false])("preserves the full service API with includePrices=%s", async includePrices => {
    const row = { id: "1", description: "Details", price_cents: 4200 };
    request.mockResolvedValueOnce(Response.json([row]));
    const services = includePrices === undefined
      ? await getActiveServices("studio")
      : await getActiveServices("studio", { includePrices });
    expectTypeOf(services).toEqualTypeOf<Service[]>();
    expectMenuRead(includePrices === false ? SERVICE_COLUMNS_WITHOUT_PRICE.replaceAll(" ", "") : "*");
    expect(services).toEqual([{ ...row, price_cents: includePrices === false ? null : 4200 }]);
  });

  it.each(["calendar", "readiness"] as const)("distinguishes an empty %s read from denied access", async projection => {
    request.mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json({ code: "42501", message: "private detail" }, { status: 403 }));
    await expect(getActiveServices("studio", projection)).resolves.toEqual([]);
    await expect(getActiveServices("studio", projection)).rejects.toThrow(/^Failed to load services: 42501$/);
  });
});
