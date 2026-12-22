import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

type Card = { id: string; brand: string; last4: string; expMonth: number; expYear: number };
const h = vi.hoisted(() => ({
  steps: [[]] as string[][],
  releases: [] as Array<() => void>,
  session: true,
  card: null as unknown,
  cardThrows: false,
  cardFormReady: false,
}));
const held = <T,>(name: string, value: T): Promise<T> => {
  h.steps[h.steps.length - 1].push(name);
  return new Promise((resolve) => h.releases.push(() => resolve(value)));
};
vi.mock("server-only", () => ({}));
vi.mock("@/lib/portal/presentation-server", () => ({ getPublishedPortalPresentation: () => held("presentation", null) }));
vi.mock("@/lib/portal/visit-history", () => ({ getRecentPortalVisits: () => held("visits", []) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error("redirect " + url); }, notFound: () => { throw new Error("not found"); } }));
vi.mock("next/link", () => ({ default: (p: { children?: unknown }) => p.children ?? null }));
vi.mock("@/app/_components/MarketingFooter", () => ({ MarketingFooter: () => null }));
vi.mock("@/app/portal/PortalRebookCard", () => ({ PortalRebookCard: () => null }));
vi.mock("@/app/portal/logout/actions", () => ({ portalLogoutAction: async () => {} }));
vi.mock("@/app/portal/portal-message-actions", () => ({ markPortalMessageReviewedAction: async () => {} }));
vi.mock("@/app/portal/PortalReplyForm", () => ({ PortalReplyForm: () => null }));
vi.mock("@/app/portal/PortalConsentForms", () => ({ PortalConsentForms: () => null }));
vi.mock("@/app/portal/PortalPaymentMethodForm", () => ({ PortalPaymentMethodForm: () => "ADD CARD" }));
vi.mock("@/app/portal/PortalCardOnFileCard", () => ({ PortalCardOnFileCard: () => "CARD ON FILE" }));
vi.mock("@/lib/portal/session", () => ({
  requirePortalSessionForAction: async () => (h.session ? { ok: true, session: { id: "x", studioId: "s", clientId: "c" } } : { ok: false, code: "session_expired" }),
}));
vi.mock("@/lib/portal/queries", () => ({
  getPortalIdentity: () => held("identity", { client: { firstName: "Synthetic" }, studio: { name: "Studio", timezone: "UTC" } }),
  getPortalBookableServices: () => held("services", []),
  getPortalBookingReadiness: () => held("readiness", false),
  getPortalBookingWindow: () => held("window", null),
  getPortalIntakeStatus: () => held("intake", { kind: "complete" }),
  getPortalMessagesForClient: () => held("messages", []),
  getPortalRepliesForClient: () => held("replies", []),
  getPortalUpcomingAppointments: () => held("upcoming", []),
  getPortalUpcomingPreCare: () => held("pre-care", []),
}));
const template = { id: "auth", title: "Card authorization", form_type: "card_authorization", version: 1, body: "Synthetic" };
vi.mock("@/lib/consent/queries", () => ({
  checkActiveConsentTemplatesForPortal: () => held("templates", { status: "ok", templates: [template] }),
  getLatestSignaturesByTemplateForPortal: () => held("signatures", h.cardFormReady ? new Map([["auth", { template_id: "auth", template_version: 1 }]]) : new Map()),
  getLatestIntakeResponsesForPortal: () => held("intake answers", { responses: null }),
}));
vi.mock("@/lib/payment-methods/in-flight-charge", () => ({ readCardChargeInFlight: () => held("charge in flight", false) }));
vi.mock("@/lib/payment-methods/queries", () => ({
  readActiveCardForStudioClient: async () => {
    const card = await held("card", h.card);
    if (h.cardThrows) throw new Error("read failed");
    return card;
  },
}));
vi.mock("@/lib/stripe/studio-publishable-key", () => ({ resolveStudioPublishableKey: () => held("card form key", h.cardFormReady ? { ok: true, publishableKey: "pk_test_synthetic" } : { ok: false, reason: "missing" }) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
const { default: PortalHome } = await import("@/app/portal/page");

async function open() {
  let html = "";
  let failure: unknown = null;
  let finished = false;
  const done = PortalHome({}).then((page) => { html = renderToStaticMarkup(page); }, (e: unknown) => { failure = e; }).finally(() => { finished = true; });
  for (let i = 0; i < 20 && !finished; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    const waiting = h.releases.splice(0);
    if (waiting.length === 0) continue;
    h.steps.push([]);
    waiting.forEach((release) => release());
  }
  await done;
  if (failure) throw failure;
  return { html, steps: h.steps.filter((s) => s.length > 0) };
}
const CARD: Card = { id: "card", brand: "visa", last4: "4242", expMonth: 2, expYear: 2030 };
beforeEach(() => {
  h.steps = [[]];
  h.releases = [];
  h.session = true;
  h.card = null;
  h.cardThrows = false;
  h.cardFormReady = false;
});

describe("the client portal home asks its independent questions together", () => {
  it("reads card, card form and booking details with everything else, after the client is known", async () => {
    const { steps } = await open();
    expect(steps[0]).toEqual(["identity"]);
    expect(steps[1]).toEqual(expect.arrayContaining(["upcoming", "messages", "card", "card form key", "services", "window", "readiness"]));
    expect(steps).toHaveLength(2);
  });
  it("checks for a running charge only when there is a card", async () => {
    expect((await open()).steps.flat()).not.toContain("charge in flight");
    h.steps = [[]];
    h.card = CARD;
    const { steps } = await open();
    expect(steps[2]).toEqual(["charge in flight"]);
  });
  it("asks for a card when none is saved, and never when the card read failed", async () => {
    h.cardFormReady = true;
    expect((await open()).html).toContain("ADD CARD");
    h.steps = [[]];
    h.cardThrows = true;
    const { html, steps } = await open();
    expect(html).not.toContain("ADD CARD");
    expect(steps.flat()).not.toContain("charge in flight");
  });
  it("reads nothing about a client before the session is confirmed", async () => {
    h.session = false;
    await expect(open()).rejects.toThrow("redirect /portal/login");
    expect(h.steps.flat()).toEqual([]);
  });
});
