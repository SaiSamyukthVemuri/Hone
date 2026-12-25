import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildGettingStarted, SETUP_GUIDE_COVERS, withoutSetupGuideItems, type GettingStartedSignals } from "@/lib/onboarding/getting-started";
import { buildSetupGuide, type SetupGuide, type SetupGuideFacts } from "@/lib/onboarding/setup-guide";

const h = vi.hoisted(() => ({ role: "owner", guide: null as unknown, signals: null as unknown }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { role: h.role, display_name: "Example Person", email: "" }, studio: { id: "s", name: "Example Studio", slug: "example", onboarding_v2_enabled: false } }),
}));
vi.mock("@/lib/onboarding/setup-guide-read", () => ({ loadSetupGuide: async () => h.guide }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/TextsToTurnOn", () => ({ TextsToTurnOn: () => null }));
vi.mock("@/app/(app)/getting-started/actions", () => ({ continueSetupAction: async () => null, finishSetupAction: async () => null }));
vi.mock("@/lib/onboarding/getting-started", async (original) => ({ ...(await original<object>()), getGettingStartedSignals: async () => h.signals }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: Record<string, unknown>) => createElement("a", { href, ...rest }, children as never),
  useLinkStatus: () => ({ pending: false }),
}));
const { default: Page } = await import("@/app/(app)/getting-started/page");

const signals: GettingStartedSignals = {
  studioName: "Example Studio", practitionerName: "Example Person", bookingPage: { state: "ready" }, activeServices: 1, appointments: 0, clients: 0, sessions: 0,
  treatmentAreas: 0, hasFrequency: false, hasProbe: false, hasProbeLot: false, hasReactionOrTolerance: false, hasNextVisitNote: false,
  liveTreatmentConsent: true, sterileItems: 0, disinfectants: 0, paymentAttempts: 0, runtimeLivemode: true, nextStepSignalsAvailable: true,
};
const facts = (over: Partial<SetupGuideFacts> = {}): SetupGuideFacts => ({
  readiness: { status: "ready" }, activeServices: 1, hasOpenDay: null,
  studio: { send_confirmation_emails: true, postcare_aftercare_text: "a", cancellation_policy_text: "b", no_show_policy_text: "c" },
  payments: "not_connected", paymentsSkipped: false, card: "not_required", appointments: 0, bookingPageHref: "/book/example", ...over,
});
const render = async (guide: SetupGuide | null) => {
  h.guide = guide;
  return renderToStaticMarkup(await Page());
};

beforeEach(() => {
  h.role = "owner";
  h.signals = signals;
});

describe("the Getting started page with the setup guide", () => {
  it("shows each setup step and one progress count, once", async () => {
    const html = await render(buildSetupGuide(facts()));
    expect(html).toContain("5 of 7 steps complete");
    expect(html).not.toContain("detectable steps");
    for (const old of ["Stripe Connect (per studio)", "Services created", "Booking page available", "Test booking created", "Treatment consent form is live", "emails reviewed", "Live payments enabled"]) expect(html, old).not.toContain(old);
    for (const kept of ["Practitioner profile exists", "Intake form reviewed", "Create a test client", "Add at least one Sterile Item record", "Review the Dashboard"]) expect(html, kept).toContain(kept);
  });

  it("a finished guide moves on to the first step it does not cover", async () => {
    const html = await render(buildSetupGuide(facts({ payments: "ready", appointments: 1 })));
    expect(html).toContain("Your studio is set up");
    expect(html).toMatch(/Continue setup/);
    expect(html).toMatch(/Next step<\/h2><p[^>]*>Create a test client/);
  });

  it("without the guide the whole list and its count stay", async () => {
    h.role = "practitioner";
    const html = await render(null);
    expect(html).toContain("detectable steps");
    for (const old of ["Services created", "Test booking created", "Stripe Connect (per studio)"]) expect(html).toContain(old);
  });

  it("ends with an arrow, not the letters of its code", async () => {
    h.role = "practitioner";
    const html = await render(null);
    expect(html).toContain("in Settings → Payments.");
    expect(html).not.toMatch(/\\u[0-9a-f]{4}/i);
  });

  it("every row the guide covers is a real row, and no empty section is left", () => {
    const all = buildGettingStarted(signals);
    const live = all.sections.flatMap((s) => s.items.map((i) => i.key));
    const test = buildGettingStarted({ ...signals, runtimeLivemode: false }).sections.flatMap((s) => s.items.map((i) => i.key));
    for (const key of SETUP_GUIDE_COVERS) expect([...live, ...test]).toContain(key);
    const left = withoutSetupGuideItems(all);
    expect(left.sections.map((s) => s.key)).toEqual(["basics", "booking", "charting", "records", "daily"]);
    expect(left.sections.every((s) => s.items.length > 0)).toBe(true);
  });
});
