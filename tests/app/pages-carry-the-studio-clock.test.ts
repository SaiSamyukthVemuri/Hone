import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { StudioClockProvider } from "@/components/studio-clock";
import type { StudioClock } from "@/lib/booking/studio-clock";

const VANCOUVER = "America/Vancouver";
const portal = vi.hoisted(() => ({ presentation: null as object | null }));

vi.mock("@/lib/subscriptions/owner-billing", () => ({
  readOwnerBilling: async () => ({ billing: { status: "paused", deadline: "2026-12-01T00:00:00Z" } }),
}));
vi.mock("next/navigation", () => ({
  redirect: () => { throw new Error("redirect"); }, notFound: () => { throw new Error("notFound"); },
  useRouter: vi.fn(), usePathname: vi.fn(), useSearchParams: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { id: "owner", role: "owner", display_name: "Owner" }, studio: { id: "studio", name: "Studio", timezone: VANCOUVER },
  }),
  getRequestAuthUser: async () => null,
  getRequestUserMetadata: async () => ({}),
  listActiveStudioMemberships: async () => [],
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => { throw new Error("no database in this test"); } }));
vi.mock("@/lib/admin", () => ({ isAdmin: () => false }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/lib/settings/nav-registry", () => ({ showWaitlistInPrimaryNav: async () => false }));
vi.mock("@/app/(app)/page-studio-actions", () => ({ pageStudioStatusAction: vi.fn() }));
vi.mock("@/app/(auth)/no-access/actions", () => ({ switchStudioAction: vi.fn() }));
vi.mock("@/app/(app)/HeaderCluster", () => ({ HeaderCluster: () => null }));
vi.mock("@/app/(app)/SearchProvider", () => ({ SearchProvider: () => null }));
vi.mock("@/lib/portal/presentation-server", () => ({ getPublishedPortalPresentation: async () => portal.presentation }));
vi.mock("@/lib/portal/visit-history", () => ({ getRecentPortalVisits: async () => [] }));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: async () => ({ ok: true, session: { studioId: "s", clientId: "c" } }) }));
vi.mock("@/lib/portal/queries", () => ({
  getPortalBookableServices: async () => [],
  getPortalBookingReadiness: async () => false,
  getPortalBookingWindow: async () => null,
  getPortalIdentity: async () => ({ client: { id: "c", firstName: "Mo", first_name: "Mo" }, studio: { name: "Studio", timezone: VANCOUVER } }),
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
vi.mock("@/lib/payment-methods/queries", () => ({ readActiveCardForStudioClient: async () => null }));
vi.mock("@/lib/stripe/studio-publishable-key", () => ({ resolveStudioPublishableKey: async () => ({ ok: false, reason: "missing" }) }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));

const { default: AppLayout } = await import("@/app/(app)/layout");
const { default: PortalPage } = await import("@/app/portal/page");

function winterOffset(page: ReactElement) {
  expect(page.type).toBe(StudioClockProvider);
  const { clock } = page.props as { clock: StudioClock };
  const january = Date.UTC(2027, 0, 15);
  return [clock.timeZone, clock.offsets.filter(([from]) => from <= january).at(-1)![1]];
}

it("the signed-in layout sends the studio's offsets with every page", async () => {
  expect(winterOffset(await AppLayout({ children: createElement("p") }))).toEqual([VANCOUVER, -420]);
});

it.each([null, {}])("the client portal sends the studio's offsets (published look: %s)", async (presentation) => {
  portal.presentation = presentation;
  expect(winterOffset(await PortalPage({}))).toEqual([VANCOUVER, -420]);
});

function headerFrame(node: ReactNode): string | undefined {
  if (!isValidElement<{ children?: ReactNode }>(node)) return;
  const children = Children.toArray(node.props.children);
  if (node.type === "header") {
    const frame = children.find((child) => isValidElement<{ className?: string }>(child) && child.props.className);
    if (isValidElement<{ className: string }>(frame)) return frame.props.className;
  }
  for (const child of children) {
    const found = headerFrame(child);
    if (found) return found;
  }
}

it("aligns the owner's payment warning with the signed-in header at every breakpoint", async () => {
  const { OwnerBillingNotice } = await import("@/lib/subscriptions/OwnerBillingNotice");
  const frame = headerFrame(await AppLayout({ children: createElement("p") }));
  const edges = (classes: string) => classes.split(/\s+/).filter((c) => /(?:^|:)(?:max-w|mx|px|pl|pr)-/.test(c)).sort();
  expect(frame).toBeTruthy();
  expect(edges(frame!)).toEqual(expect.arrayContaining([expect.stringMatching(/^max-w-/), expect.stringMatching(/^px-/)]));
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  try {
    const notice = await OwnerBillingNotice({ studioId: "studio", timeZone: VANCOUVER });
    expect(notice?.props.role).toBe("status");
    expect(edges(notice!.props.className)).toEqual(edges(frame!));
  } finally {
    vi.unstubAllEnvs();
  }
});
