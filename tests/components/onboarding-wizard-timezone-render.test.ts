import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { buildOnboardingModel, type OnboardingSignals } from "@/lib/onboarding/steps";
import { studioTimezoneChoices } from "@/lib/studios/studio-timezone";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
vi.mock("@/app/(app)/dashboard/onboarding-actions", () => ({
  acknowledgeWelcomeAction: async () => ({ ok: true }),
  confirmStudioTimezoneAction: async () => ({ ok: true }),
  markCelebrationShownAction: async () => ({ ok: true }),
  saveStudioDetailsAction: async () => ({ ok: true }),
  setOnboardingStepAction: async () => ({ ok: true }),
  skipPaymentsAction: async () => ({ ok: true }),
}));
const { renderToStaticMarkup } = await import("react-dom/server");
const { OnboardingWizard } = await import("@/app/(app)/dashboard/onboarding/OnboardingWizard");

function renderTimezoneStep(country: "CA" | "US" | null): string {
  const signals: OnboardingSignals = {
    studioName: "Studio X",
    hasSlug: true,
    hasService: false,
    hasAvailability: false,
    isPubliclyBookable: false,
    bookingReadiness: { state: "blocked", next: null },
    publicBookingUrl: "",
    paymentsReady: false,
    studioTimezone: "America/Toronto",
    timezoneChoices: studioTimezoneChoices(country),
  };
  const model = buildOnboardingModel(signals, {
    currentStep: "timezone",
    completedSteps: ["welcome"],
    skippedSteps: [],
    dismissedAt: null,
    completedAt: null,
    celebratedAt: null,
  });
  expect(model.currentStep).toBe("timezone");
  return renderToStaticMarkup(
    createElement(OnboardingWizard, { model, open: true, onDismiss: () => undefined, onComplete: () => undefined }),
  );
}

describe("the wizard's timezone step", () => {
  it("offers a US studio only US zones", () => {
    const html = renderTimezoneStep("US");
    expect(html).toContain("Confirm your studio");
    expect(html).toContain('value="America/Chicago"');
    expect(html).toContain('value="America/Los_Angeles"');
    expect(html).not.toContain('value="America/Toronto"');
    expect(html).not.toContain('value="Europe/London"');
  });

  it("offers a Canadian studio only Canadian zones", () => {
    const html = renderTimezoneStep("CA");
    expect(html).toContain('value="America/Vancouver"');
    expect(html).not.toContain('value="America/New_York"');
  });

  it("does not preselect the default zone: the owner must choose", () => {
    const html = renderTimezoneStep("CA");
    expect(html).toMatch(/<option value="" disabled="" selected="">Choose a timezone<\/option>/);
    expect(html).not.toMatch(/<option[^>]*value="America\/Toronto"[^>]*selected/);
  });

  it("a studio without a payment country sees the full list", () => {
    const html = renderTimezoneStep(null);
    expect(html).toContain('value="Europe/London"');
    expect(html).toContain('value="America/New_York"');
  });
});
