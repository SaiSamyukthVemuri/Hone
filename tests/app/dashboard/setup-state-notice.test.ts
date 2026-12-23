import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SetupStateNotice } from "@/app/(app)/dashboard/setup-state-notice";
import type { SetupCardState } from "@/lib/dashboard/setup-card-model";
const guide = vi.hoisted(() => ({ value: null as object | null }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/dashboard", useSearchParams: () => new URLSearchParams(), redirect: vi.fn() }));
vi.mock("@/lib/onboarding/setup-guide-read", () => ({ loadDashboardSetupGuide: async () => guide.value }));

const html = (state: SetupCardState) => renderToStaticMarkup(createElement(SetupStateNotice, { state }));
describe("SetupStateNotice", () => {
  it("other states render nothing here (the checklist card owns them)", () => {
    for (const kind of ["hidden", "unknown"] as const) expect(html({ kind })).toBe("");
    expect(html({ kind: "incomplete", remaining: 1, next: null, listMayBeIncomplete: false })).toBe("");
  });
});

describe("what the page says about booking, outside the overview", () => {
  const signals = {
    studioName: "Studio", practitionerName: "Owner", hasSlug: true, bookingPage: { state: "ready" }, activeServices: 1, appointments: 2, clients: 1, sessions: 0, treatmentAreas: 0,
    hasFrequency: false, hasProbe: false, hasProbeLot: false, hasReactionOrTolerance: false, hasNextVisitNote: false, liveTreatmentConsent: null,
    sterileItems: 0, disinfectants: 0, paymentAttempts: 1, runtimeLivemode: true, nextStepSignalsAvailable: true,
  };
  const reminders = async (readiness: object) => {
    const { SetupReminders } = await import("@/app/(app)/dashboard/secondary-stack");
    return renderToStaticMarkup(await SetupReminders({
      studio: { id: "s1" }, staffManaged: Promise.resolve(false), onboardingV2On: true,
      bookingReadiness: Promise.resolve(readiness), gettingStartedSignals: Promise.resolve(signals),
    } as never));
  };
  it("new-client booking that the owner turned off is said, with the way to change it", async () => {
    const text = await reminders({ status: "not_ready", unavailable: [], nextStep: null, blockers: [{ key: "admission_closed", label: "New clients cannot book.", href: "/settings/booking" }] });
    expect(text).toContain("New-client booking is off");
    expect(text).toContain('href="/settings/booking"');
  });
  it("the setup guide stands in place of the setup card, and booking that is off is still said next to it", async () => {
    const { buildSetupGuide } = await import("@/lib/onboarding/setup-guide");
    const closed = { status: "not_ready", unavailable: [], nextStep: null, blockers: [{ key: "admission_closed", label: "New clients cannot book.", href: "/settings/booking" }] };
    const unfinished = { status: "not_ready", unavailable: [], nextStep: null, blockers: [{ key: "availability", label: "Add your hours.", href: "/settings/availability" }] };
    const facts = { activeServices: 0, hasOpenDay: true, studio: {}, payments: "ready", paymentsSkipped: false, card: "not_required", appointments: 0, bookingPageHref: null };
    expect(await reminders(unfinished)).toContain("Add your hours.");
    guide.value = buildSetupGuide({ ...facts, readiness: closed } as never);
    try {
      expect(await reminders(closed)).toMatch(/Add a service[\s\S]*New-client booking is off/);
      const text = await reminders(unfinished);
      expect(text).toContain("Add a service");
      expect(text).not.toContain("Add your hours.");
    } finally {
      guide.value = null;
    }
  });
  it("a check that could not run is said, and never read as ready", async () => {
    const text = await reminders({ status: "unknown", unavailable: ["services"], blockers: [], nextStep: null });
    expect(text).toContain('data-testid="dashboard-setup"');
    expect(text.replace(/<[^>]*>/g, " ")).toMatch(/could not|couldn.t/i);
  });
});
