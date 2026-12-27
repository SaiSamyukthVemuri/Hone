import { createClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultPortalPresentation, type PortalPresentation } from "@/lib/portal/presentation";
import { getPortalBookableServices, getPortalBookingReadiness, getPortalBookingWindow, getPortalUpcomingPreCare, type PortalUpcomingAppointment } from "@/lib/portal/queries";
import { PortalRebookCard } from "@/app/portal/PortalRebookCard";
import { buildConsentTemplateSnapshot } from "@/lib/consent/template-snapshot";
const studio = { name: "Harbour Studio", timezone: "America/Toronto", postcareContactEmail: "care@example.test" };
const validIdentity = { studio, client: { firstName: "Alex" } };
const visit = { id: "visit-1", serviceName: "Follow-up visit", startsAt: "2026-12-02T01:30:00Z", endsAt: "2026-12-02T02:00:00Z", durationMinutes: 30, manageToken: "test-visit" };
const template = { id: "consent", title: "Consent to treatment", form_type: "treatment_consent", version: 2, body: "Example body" };
const signature = { signed_at: "2026-10-01T12:30:00Z", template_id: "consent", template_version: 2, template_hash: buildConsentTemplateSnapshot(template).templateHash, response: "accepted" };
const data = {
  session: "active" as "active" | "none" | "unavailable",
  identity: validIdentity as typeof validIdentity | undefined | null,
  presentation: null as PortalPresentation | null,
  upcoming: [visit] as PortalUpcomingAppointment[] | null,
  templates: [template] as (typeof template)[] | null,
  signatures: new Map([["consent", signature]]) as Map<string, typeof signature> | null,
  activeCard: true as boolean | undefined,
  unread: true,
  visitBookingHref: null as string | null,
  key: false,
  chargeInFlight: false as boolean | undefined,
};
vi.mock("@/lib/portal/visit-history", () => ({
  getRecentPortalVisits: async () => [{ serviceId: "service", serviceName: "Prior treatment", startsAt: "2026-11-03T14:00:00Z", minutes: 45, status: "completed" }],
}));
vi.mock("@/app/portal/PortalProfile", () => ({ PortalProfile: () => "Edit client profile" }));
vi.mock("@/app/portal/PortalNotifications", () => ({ PortalNotifications: () => "Reminder options" }));
vi.mock("@/app/portal/PortalDocuments", () => ({ PortalDocuments: ({ kind }: { kind: string }) => "Download " + kind }));
vi.mock("server-only", () => ({}));
const holdRequests: URL[] = [];
const holdClient = createClient("http://test.invalid", "fixture", {
  global: {
    fetch: async input => {
      const url = new URL(String(input));
      holdRequests.push(url);
      if (url.pathname.endsWith("/studios")) {
        return Response.json([{ slug: "harbour", booking_steps_v6_enabled: data.visitBookingHref !== null }]);
      }
      return Response.json([{ id: "reserved" }]);
    },
  },
});
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => holdClient }));
vi.mock("@/lib/booking/queries", () => ({
  getStudioBySlug: async (slug: string) => slug === "target" ? { id: "s", slug, name: "Synthetic" } : null,
}));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); }, redirect: (url: string) => { throw new Error("redirect " + url); } }));
vi.mock("@/app/_components/MarketingFooter", () => ({ MarketingFooter: () => null }));
vi.mock("@/app/portal/logout/actions", () => ({ portalLogoutAction: async () => {} }));
vi.mock("@/app/portal/portal-message-actions", () => ({ markPortalMessageReviewedAction: async () => {} }));
vi.mock("@/app/portal/PortalReplyForm", () => ({ PortalReplyForm: () => createElement("button", null, "Reply to studio") }));
vi.mock("@/app/portal/consent-actions", () => ({ signConsentFormAction: async () => ({ ok: true }) }));
vi.mock("@/app/portal/PortalCardOnFileCard", () => ({ PortalCardOnFileCard: () => createElement("button", null, "Replace card") }));
vi.mock("@/app/portal/PortalPaymentMethodForm", () => ({ PortalPaymentMethodForm: () => createElement("button", null, "Add card on file") }));
vi.mock("@/app/portal/PortalRebookCard", () => ({ PortalRebookCard: vi.fn(() => createElement("div", null, "Booking form")) }));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: async () => data.session === "active"
  ? { ok: true, session: { id: "session", studioId: "s", clientId: "c", expiresAt: "2026-12-07T00:00:00Z" } }
  : { ok: false, code: data.session === "none" ? "session_expired" : "unavailable" } }));
vi.mock("@/lib/portal/presentation-server", () => ({ getPublishedPortalPresentation: async () => data.presentation }));
vi.mock("@/lib/portal/queries", () => ({
  getPortalIdentity: vi.fn(async () => data.identity),
  getPortalBookableServices: vi.fn(async () => [{ id: "service" }]),
  getPortalBookingReadiness: vi.fn(async () => true),
  getPortalBookingWindow: vi.fn(async () => ({ timezone: "America/Toronto", publicBookingHorizonMonths: 1, visitBookingHref: data.visitBookingHref })),
  getPortalIntakeStatus: async () => ({ kind: "complete" }),
  getPortalMessagesForClient: async () => data.unread ? [{ id: "message", subject: "Studio message", body: "Please review", published_at: "2026-11-30T14:00:00Z", client_reviewed_at: null }] : [],
  getPortalRepliesForClient: async () => [],
  getPortalUpcomingPreCare: vi.fn(async () => []),
  getPortalUpcomingAppointments: async () => data.upcoming,
}));
vi.mock("@/lib/consent/queries", () => ({
  checkActiveConsentTemplatesForPortal: async () => data.templates === null ? { status: "unavailable" } : { status: "ok", templates: data.templates },
  getLatestSignaturesByTemplateForPortal: async () => data.signatures,
  getLatestIntakeResponsesForPortal: async () => ({ responses: null }),
}));
vi.mock("@/lib/payment-methods/in-flight-charge", () => ({ readCardChargeInFlight: async () => data.chargeInFlight }));
vi.mock("@/lib/payment-methods/queries", () => ({ readActiveCardForStudioClient: async () => data.activeCard === undefined ? undefined : data.activeCard ? { brand: "Visa", last4: "4242", expMonth: 2, expYear: 2030 } : null }));
vi.mock("@/lib/stripe/studio-publishable-key", () => ({ resolveStudioPublishableKey: async () => data.key ? { ok: true, key: "pk_test_example" } : { ok: false } }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
import Page from "@/app/portal/page";
import { appointmentReturn } from "@/lib/portal/appointment-return";
async function show(view = "overview") {
  return renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ view }) }));
}
beforeEach(() => {
  data.session = "active";
  data.identity = validIdentity;
  data.upcoming = [visit];
  data.presentation = defaultPortalPresentation();
  data.signatures = new Map([["consent", signature]]);
  data.templates = [template];
  data.activeCard = true;
  data.unread = true;
  data.visitBookingHref = null;
  data.key = false;
  data.chargeInFlight = false;
});
describe.each(["classic", "studio"])("%s portal open hold", layout => {
  const now = "2026-11-25T01:02:03.000Z";
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(now));
    data.presentation = layout === "classic" ? null : defaultPortalPresentation();
    holdRequests.length = 0;
  });
  afterEach(() => { vi.useRealTimers(); });

  async function overview() {
    const stream = await renderToReadableStream(await Page({}));
    await stream.allReady;
    return new Response(stream).text();
  }

  it("skips both notice requests for a known legacy window", async () => {
    const html = await overview();
    expect(html).toContain(layout === "classic" ? "Booking form" : 'href="/portal?view=booking"');
    expect(html).not.toContain("Finish booking");
    expect(holdRequests).toHaveLength(0);
  });

  it.each(["enabled", "services unavailable", "readiness unavailable", "window unavailable"])(
    "keeps the signed-in client's unexpired hold available when %s", async state => {
      data.visitBookingHref = "/book/harbour/visit";
      if (state === "services unavailable") vi.mocked(getPortalBookableServices).mockResolvedValueOnce(null);
      if (state === "readiness unavailable") vi.mocked(getPortalBookingReadiness).mockResolvedValueOnce(null);
      if (state === "window unavailable") vi.mocked(getPortalBookingWindow).mockResolvedValueOnce(null);
      const html = await overview();
      expect(html).toContain('href="/book/harbour/visit/finish?hold=reserved"');
      expect(html.includes('href="/book/harbour/visit"')).toBe(state === "enabled");
      expect(holdRequests).toHaveLength(2);
      const hold = holdRequests.find(url => url.pathname.endsWith("/public_booking_holds"))!;
      expect(Object.fromEntries(hold.searchParams)).toMatchObject({
        studio_id: "eq.s", client_id: "eq.c", released_at: "is.null", consumed_at: "is.null", expires_at: "gt." + now,
      });
      expect(holdRequests.find(url => url.pathname.endsWith("/studios"))?.searchParams.get("id")).toBe("eq.s");
    },
  );
});
describe("production portal renderer", () => {
  it.each([
    { studio: ["other", "other"] },
    { studio: ["s", "other"] },
    { studio: ["other", "s"] },
    { studio: ["s", "s"] },
    { studio: "" },
    { studio: "  " },
  ])("rejects ambiguous studio scope before reading client data ($studio)", async ({ studio }) => {
    const { getPortalIdentity } = await import("@/lib/portal/queries");
    vi.mocked(getPortalIdentity).mockClear();
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ studio }) }));
    expect(getPortalIdentity).not.toHaveBeenCalled();
    expect(html).toContain("Sign out");
    expect(html).not.toMatch(/Harbour Studio|Alex|test-visit|4242/);
  });

  it.each([
    { studio: ["target", "target"] }, { studio: ["other", "target"] }, { studio: " " },
  ])("never redirects a signed-out malformed studio link to unscoped login ($studio)", async ({ studio }) => {
    data.session = "none";
    await expect(Page({ searchParams: Promise.resolve({ studio }) })).rejects.toThrow("not found");
  });

  it.each(["active", "none"] as const)("preserves the requested studio at reauthentication (%s)", async session => {
    data.session = session;
    data.identity = null;
    await expect(Page({ searchParams: Promise.resolve({ studio: "target" }) }))
      .rejects.toThrow("redirect /portal/login?studio=target");
  });

  it("rechecks the appointment owner after the redirect before loading another session's data", async () => {
    const { getPortalIdentity } = await import("@/lib/portal/queries");
    const current = { id: "session", studioId: "s", clientId: "c" };
    const valid = appointmentReturn(current);
    expect(appointmentReturn(current)).not.toBe(valid);
    const open = (arrival: string | string[]) => Page({ searchParams: Promise.resolve({ studio: "target", arrival }) });
    vi.mocked(getPortalIdentity).mockClear();
    for (const arrival of [
      appointmentReturn({ ...current, clientId: "other" }),
      appointmentReturn({ ...current, studioId: "other" }),
      appointmentReturn({ ...current, id: "other" }),
      "", [valid, valid], valid + "x",
    ]) {
      const html = renderToStaticMarkup(await open(arrival));
      expect(getPortalIdentity).not.toHaveBeenCalled();
      expect(html).toContain("Sign out");
      expect(html).not.toMatch(/Harbour Studio|Alex|test-visit|4242/);
    }
    expect(renderToStaticMarkup(await open(valid))).toContain("test-visit");
    data.session = "none";
    await expect(open(valid)).rejects.toThrow("not found");
  });

  it("renders the real appointment in studio time and starts a returning client with their visit", async () => {
    const html = await show();
    expect(html).toContain('data-testid="studio-portal"');
    expect(html).toContain("Tuesday, December 1, 2026");
    expect(html).toContain("8:30 PM EST");
    expect(html.match(/data-portal-appointment-id="visit-1"/g)).toHaveLength(1);
    expect(html.indexOf("Your next appointment")).toBeLessThan(html.indexOf("1 unread message"));
    expect(html).toContain('href="/manage/test-visit"');
    expect(html).toContain("Book again");
    expect(html).toContain('download="appointment.ics"');
    const ics = decodeURIComponent(html.match(/data:text\/calendar;charset=utf-8,([^"]+)/)![1]);
    expect(ics).toContain("DTSTART:20261202T013000Z");
    expect(ics).not.toMatch(/test-visit|Follow-up visit|Alex/);
  });
  it("separates card receipts from forms and renders the correct account panels", async () => {
    const payments = await show("payments");
    expect(payments).toContain("Download receipts");
    expect(payments).toContain("Visa ending in 4242");
    expect(payments).not.toContain("Download forms");
    expect(await show("records")).toContain("Download forms");
    expect(await show("appointments")).toContain("Prior treatment");
    expect(await show("profile")).toContain("Edit client profile");
    expect(await show("notifications")).toContain("Reminder options");
  });
  it("takes both V6 portal booking entry points to the studio's held visit flow", async () => {
    data.visitBookingHref = "/book/harbour/visit";
    const overview = await show();
    expect(overview.match(/href="\/book\/harbour\/visit"/g)).toHaveLength(2);
    expect(overview).not.toContain('href="/portal?view=booking"');
    const booking = await show("booking");
    expect(booking).toContain('href="/book/harbour/visit"');
    expect(booking).not.toContain("Booking form");
  });
  it("keeps the existing booking form when the studio's hold flow is off", async () => {
    expect(await show()).toContain('href="/portal?view=booking"');
    expect(await show("booking")).toContain("Booking form");
  });
  it.each([true, false])("passes only menu fields in booking order (last service available=%s)", async available => {
    const first = { id: "first", name: "Consultation", default_duration_minutes: 15 };
    const last = { id: "service", name: "Prior treatment", default_duration_minutes: 45 };
    const other = { id: "other", name: "Follow-up", default_duration_minutes: 30 };
    const menu = available ? [first, last, other] : [first, other];
    vi.mocked(getPortalBookableServices).mockResolvedValueOnce(menu.map(service => ({
      ...service, modality: "laser", pre_care_instructions: "Service instructions",
    })));
    vi.mocked(PortalRebookCard).mockClear();
    await show("booking");
    expect(vi.mocked(PortalRebookCard).mock.lastCall?.[0].services).toStrictEqual(
      available ? [last, first, other] : [first, other],
    );
  });
  it("shows care instructions for the upcoming appointment", async () => {
    vi.mocked(getPortalUpcomingPreCare).mockResolvedValueOnce([
      { serviceName: visit.serviceName, preCareText: "Bring your appointment notes." },
    ]);
    expect(await show("care")).toContain("Bring your appointment notes.");
  });
  it("requires the new treatment consent after an earlier version was signed", async () => {
    data.unread = false;
    data.signatures?.set("consent", { ...signature, template_version: 1, template_hash: "earlier-text" });
    const records = await show("records");
    expect(records).toContain("Updated consent required");
    expect(records).toContain("Review and sign");
    expect(records).not.toContain("Signed current version");
    expect(records).toContain("Download forms");
    const overview = await show();
    expect(overview).toContain("1 form to complete");
    expect(overview).not.toContain("1 completed form");
  });
  it.each([false, true])("distinguishes an unsigned treatment consent from a signed current version (classic=%s)", async (classic) => {
    data.presentation = classic ? null : defaultPortalPresentation();
    const signed = await show("records");
    expect(signed).toContain("Signed current version");
    expect(signed).not.toContain("Review and sign");
    data.signatures?.clear();
    const unsigned = await show("records");
    expect(unsigned).toContain("Awaiting signature");
    expect(unsigned).toContain("Review and sign");
    expect(unsigned).not.toContain("Updated consent required");
  });
  it("does not request re-signing a previous photo_consent", async () => {
    data.templates = [{ ...template, form_type: "photo_consent" }];
    data.signatures?.set("consent", { ...signature, template_version: 1, template_hash: "earlier-text" });
    expect(await show("records")).not.toMatch(/Updated consent required|Review and sign/);
  });
  it("asks again for a policy_acknowledgement signed at earlier text, as booking does", async () => {
    data.templates = [{ ...template, form_type: "policy_acknowledgement" }];
    data.signatures?.set("consent", { ...signature, template_version: 1, template_hash: "earlier-text" });
    expect(await show("records")).toContain("Review and sign");
  });
  it.each([false,true])("error, empty and unavailable consent remain distinct (classic=%s)", async classic => {
    data.presentation = classic ? null : defaultPortalPresentation();
    data.upcoming = null;
    expect(await show()).toContain("portal-appointments-unavailable");
    expect(await show()).not.toContain("No upcoming appointments");
    data.upcoming = [];
    expect(await show()).toContain("No upcoming appointments");
    data.signatures = null;
    const records = await show("records");
    expect(records).toContain("portal-forms-unavailable");
    expect(records).not.toMatch(/Review and sign|Signed current version|No completed forms|0 completed forms|not activated its card authorization/);
  });
  it.each(["templates", "signatures"] as const)("shows uncertain consent on the overview when %s cannot be loaded", async read => {
    data.unread = false;
    data[read] = null;
    const overview = await show();
    expect(overview).not.toMatch(/Up to date|Action needed|completed forms|form to complete/);
    expect(overview).toContain("We couldn’t check your treatment forms.");
    expect(await show("records")).toContain("portal-forms-unavailable");
  });
  it.each([false, true])("a failed saved-card lookup never opens add-card (classic=%s)", async classic => {
    data.presentation = classic ? null : defaultPortalPresentation();
    data.templates = [{ ...template, form_type: "card_authorization" }];
    data.activeCard = undefined;
    const html = await show("records");
    expect(html).toContain("We couldn’t check your saved card.");
    expect(html).not.toMatch(/Add payment method|You have signed card authorization|Card authorization needed/);
  });
  it.each(["identity", "session"])("offers retry and sign-out when the %s read fails", async (read) => {
    if (read === "session") data.session = "unavailable";
    else data.identity = undefined;
    const html = await show();
    expect(html).toContain("Try again");
    expect(html).toContain("Sign out");
    expect(html).not.toMatch(/Harbour|Alex|4242|Follow-up visit/);
  });
  it("redirects an archived or removed identity, including archival after session resolution", async () => {
    data.identity = null;
    await expect(show()).rejects.toThrow("redirect /portal/login");
    data.session = "none";
    await expect(show()).rejects.toThrow("redirect /portal/login");
  });
});

describe("Payment methods (HON-142 P5)", () => {
  const cardAuth = { id: "card-auth", title: "Card authorization", form_type: "card_authorization", version: 2, body: "Card body" };
  const cardAuthSignature = (version: number) => ({ signed_at: "2026-10-01T12:30:00Z", template_id: "card-auth", template_version: version,
    template_hash: buildConsentTemplateSnapshot(cardAuth).templateHash, response: "accepted" });
  function studioTakesCards(signedVersion: number | null) {
    data.templates = [template, cardAuth];
    if (signedVersion !== null) data.signatures?.set("card-auth", cardAuthSignature(signedVersion));
    data.key = true;
  }
  it.each([false, true])("shows the saved card's brand, last four and expiry with Replace card (classic=%s)", async classic => {
    data.presentation = classic ? null : defaultPortalPresentation();
    studioTakesCards(2);
    const html = await show("payments");
    expect(html).toContain("Payment methods");
    expect(html).toMatch(/Visa[\s\S]{0,80}4242/);
    expect(html).toContain("Expires 02/2030");
    expect(html).toContain("Replace card");
    expect(html).not.toContain("Add card on file");
  });
  it.each([false, true])("offers Add card in Payment methods when no card is saved (classic=%s)", async classic => {
    data.presentation = classic ? null : defaultPortalPresentation();
    data.activeCard = false;
    studioTakesCards(2);
    const html = await show("payments");
    expect(html).toContain("Payment methods");
    expect(html).toContain("No card on file");
    expect(html.match(/Add card on file/g)).toHaveLength(1);
    expect(html).not.toContain("Replace card");
  });
  it("keeps the card form only in Payment methods and points the task there", async () => {
    data.activeCard = false;
    studioTakesCards(2);
    const records = await show("records");
    expect(records).not.toContain("Add card on file");
    expect(records).toContain('href="/portal?view=payments#portal-payment"');
  });
  it.each([false, true])("explains why a studio without online card payments cannot change the card (classic=%s)", async classic => {
    data.presentation = classic ? null : defaultPortalPresentation();
    studioTakesCards(2);
    data.key = false;
    const html = await show("payments");
    expect(html).toMatch(/Visa[\s\S]{0,80}4242/);
    expect(html).not.toContain("Replace card");
    expect(html).toContain("hasn’t finished setting up online card payments");
  });
  it("shows Payment methods with an explanation when the studio takes no cards online", async () => {
    data.activeCard = false;
    const html = await show("payments");
    expect(html).toContain("Payment methods");
    expect(html).toContain("No card on file");
    expect(html).toContain("Harbour Studio doesn’t take cards online");
    expect(html).not.toContain("Add card on file");
  });
  it("asks for the card authorization before a card can be added", async () => {
    data.activeCard = false;
    studioTakesCards(null);
    const html = await show("payments");
    expect(html).toContain("Sign the card authorization first");
    expect(html).toContain('href="/portal?view=records#forms-to-sign"');
    expect(html).not.toContain("Add card on file");
  });
  it("locks Replace card until the updated authorization is signed", async () => {
    studioTakesCards(1);
    const html = await show("payments");
    expect(html).toMatch(/Visa[\s\S]{0,80}4242/);
    expect(html).toContain("updated its card authorization");
    expect(html).not.toContain("Replace card");
  });
  it("locks Replace card while a charge on the current card is in flight, and keeps the card", async () => {
    studioTakesCards(2);
    data.chargeInFlight = true;
    const html = await show("payments");
    expect(html).toMatch(/Visa[\s\S]{0,80}4242/);
    expect(html).toContain("A payment on this card is still processing");
    expect(html).not.toContain("Replace card");
  });
  it("does not offer Replace card when the in-flight check cannot be read", async () => {
    studioTakesCards(2);
    data.chargeInFlight = undefined;
    const html = await show("payments");
    expect(html).toMatch(/Visa[\s\S]{0,80}4242/);
    expect(html).not.toContain("Replace card");
  });
});
