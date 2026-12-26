import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { checkActiveConsentTemplatesForPortal, getLatestSignaturesByTemplateForPortal } from "@/lib/consent/queries";
import { readActiveCardForStudioClient, getActiveCardForStudioClient } from "@/lib/payment-methods/queries";
import { getPortalBookingWindow, getPortalIdentity } from "@/lib/portal/queries";
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
function database(fetch: typeof globalThis.fetch) {
  vi.mocked(createAdminClient).mockReturnValue(createClient("http://test.invalid", "fixture", { global: { fetch } }));
}
afterEach(() => vi.restoreAllMocks());
describe("portal record lookup failures", () => {
  it.each([
    ["rejected", () => Response.json({ code: "42501", message: "permission denied" }, {status: 403})],
    ["missing body", () => new Response(null, {status: 204})],
  ] as const)("keeps unreadable consent out of signed or unsigned totals (%s)", async (_label, reply) => {
    database(async () => reply());
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await checkActiveConsentTemplatesForPortal("studio")).toEqual({status: "unavailable"});
    expect(await getLatestSignaturesByTemplateForPortal("studio","client")).toBeNull();
  });
  it("returns empty forms and signatures only when both queries return real lists", async () => {
    database(async () => Response.json([]));
    expect(await checkActiveConsentTemplatesForPortal("studio")).toEqual({status:"ok",templates:[]});
    expect(await getLatestSignaturesByTemplateForPortal("studio","client")).toEqual(new Map());
  });
  it("distinguishes unavailable identity from an archived client without a second read", async () => {
    const fetch = vi.fn(async () => Response.json({code: "42501"}, { status:403 }));
    database(fetch);
    expect(await getPortalIdentity("studio", "client")).toBeUndefined();
    fetch.mockImplementation(async () => Response.json([{ id:"client", archived_at:"2026-01-01" }]));
    expect(await getPortalIdentity("studio", "client")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("gets the active client and the matching studio in a single scoped read", async () => {
    const reads: URL[] = [];
    database(async (request) => {
      reads.push(new URL(String(request)));
      return Response.json([{
        id: "client", name: "Sample Person", preferred_name: "Jo", studio_id: "studio", archived_at: null,
        studio: { id: "studio", name: "Studio", timezone: "America/Toronto", postcare_contact_email: "care@example.invalid" },
      }]);
    });
    const result = await getPortalIdentity("studio", "client");
    expect(reads).toHaveLength(1);
    const [url] = reads;
    expect(url.pathname).toMatch(/\/clients$/);
    expect(url.searchParams.get("id")).toBe("eq.client");
    expect(url.searchParams.get("studio_id")).toBe("eq.studio");
    expect(url.searchParams.get("archived_at")).toBe("is.null");
    expect(url.searchParams.get("select")).toContain("studio:studios(");
    expect(url.searchParams.get("select")).not.toContain("*");
    expect(result?.client).toMatchObject({ id: "client", studioId: "studio", firstName: "Jo" });
    expect(result?.studio).toMatchObject({ id: "studio", name: "Studio", postcareContactEmail: "care@example.invalid" });
  });
  it("withholds identity when the embedded studio or client is inconsistent", async () => {
    const row = { id: "client", name: "Synthetic", archived_at: null, studio_id: "studio", studio: { id: "studio" } };
    for (const other of [{ id: "foreign" }, { studio_id: "foreign" }, { studio: { id: "foreign" } }, { studio: undefined }, { archived_at: undefined }]) {
      database(async () => Response.json([{ ...row, ...other }]));
      expect(await getPortalIdentity("studio", "client")).toBeUndefined();
    }
    database(async () => Response.json([]));
    expect(await getPortalIdentity("studio", "client")).toBeNull();
    database(async () => Response.json([{ ...row, studio: null }]));
    expect(await getPortalIdentity("studio", "client")).toBeNull();
  });
  it("keeps the existing practitioner fallback while giving the portal a distinct failed card result", async () => {
    database(async () => Response.json({code:"42501"}, {status:403}));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await readActiveCardForStudioClient("studio", "client")).toBeUndefined();
    expect(await getActiveCardForStudioClient("studio", "client")).toBeNull();
    database(async () => Response.json([]));
    expect(await readActiveCardForStudioClient("studio", "client")).toBeNull();
  });
});

describe("portal booking entry", () => {
  it("gets the enabled visit URL from the scoped studio row", async () => {
    database(async (request) => {
      const read = new URL(String(request));
      expect(read.searchParams.get("id")).toBe("eq.studio");
      return Response.json([{ timezone: "UTC", public_booking_horizon_months: 2, slug: "harbour", booking_steps_v6_enabled: true }]);
    });
    expect(await getPortalBookingWindow("studio")).toEqual({
      timezone: "UTC", publicBookingHorizonMonths: 2, visitBookingHref: "/book/harbour/visit",
    });
  });

  it("keeps existing booking available on a database without the rollout column", async () => {
    database(async (request) => {
      const projection = new URL(String(request)).searchParams.get("select");
      if (projection?.includes("booking_steps_v6_enabled")) {
        return Response.json({ code: "42703", message: "column booking_steps_v6_enabled does not exist" }, { status: 400 });
      }
      return Response.json([{ timezone: "UTC", public_booking_horizon_months: null }]);
    });
    expect(await getPortalBookingWindow("studio")).toEqual({
      timezone: "UTC", publicBookingHorizonMonths: null, visitBookingHref: null,
    });
  });
});
