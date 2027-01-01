import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import Page from "@/app/portal/page";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/portal/presentation-server", () => ({ getPublishedPortalPresentation: async () => null }));
vi.mock("@/lib/portal/visit-history", () => ({ getRecentPortalVisits: async () => [] }));
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("redirect"); } }));
vi.mock("next/link", () => ({ default: (p: { children?: unknown }) => p.children ?? null }));
vi.mock("@/app/_components/MarketingFooter", () => ({ MarketingFooter: () => null }));
vi.mock("@/app/_components/MarkdownLiteBlock", () => ({ MarkdownLiteBlock: () => null }));
vi.mock("@/components/formatted-date-time", () => ({ FormattedDateTime: () => null }));
vi.mock("@/app/portal/PortalRebookCard", () => ({ PortalRebookCard: () => null }));
vi.mock("@/app/portal/logout/actions", () => ({ portalLogoutAction: async () => {} }));
vi.mock("@/app/portal/portal-message-actions", () => ({ markPortalMessageReviewedAction: async () => {} }));
vi.mock("@/app/portal/PortalReplyForm", () => ({ PortalReplyForm: () => null }));
vi.mock("@/app/portal/PortalConsentForms", () => ({ PortalConsentForms: () => null }));
vi.mock("@/app/portal/PortalPaymentMethodForm", () => ({ PortalPaymentMethodForm: () => null }));
vi.mock("@/app/portal/PortalCardOnFileCard", () => ({ PortalCardOnFileCard: () => null }));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: async () => ({ ok: true, session: { studioId: "s", clientId: "c" } }) }));
vi.mock("@/lib/portal/queries", () => ({
  getPortalBookableServices: async () => [],
  getPortalBookingReadiness: async () => false,
  getPortalBookingWindow: async () => null,
  getPortalIdentity: async () => ({ client: { id: "c", firstName: "Synthetic", first_name: "Synthetic" }, studio: { name: "Studio", timezone: "UTC" } }),
  getPortalIntakeStatus: async () => ({ kind: "complete" }),
  getPortalMessagesForClient: async () => [],
  getPortalRepliesForClient: async () => [],
  getPortalUpcomingAppointments: async () => [],
  getPortalUpcomingPreCare: async () => [],
}));
vi.mock("@/lib/consent/queries", () => ({
  checkActiveConsentTemplatesForPortal: async () => ({ status: "unavailable" }),
  getLatestSignaturesByTemplateForPortal: async () => new Map(),
  getLatestIntakeResponsesForPortal: async () => ({ responses: null }),
}));
vi.mock("@/lib/payment-methods/in-flight-charge", () => ({ readCardChargeInFlight: async () => false }));
vi.mock("@/lib/payment-methods/queries", () => ({ readActiveCardForStudioClient: async () => ({ id: "card", brand: "visa", last4: "4242", expMonth: 2, expYear: 2030 }) }));
vi.mock("@/lib/stripe/studio-publishable-key", () => ({ resolveStudioPublishableKey: async () => ({ ok: false, reason: "missing" }) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
const PORTAL = "We couldn’t check for forms just now. Please reload this page to try again.";
describe("portal home with nothing else pending", () => {
  it("a failed consent read shows the notice and NOT 'all caught up'", async () => {
    const html = renderToStaticMarkup(await Page({}));
    expect(html).toContain("portal-forms-unavailable");
    expect(html).toContain(PORTAL);
    expect(html).not.toMatch(/all caught up/i);
  });
});
