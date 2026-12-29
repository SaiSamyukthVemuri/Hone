// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { buildOnboardingModel, type OnboardingPersisted, type OnboardingSignals } from "@/lib/onboarding/steps";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
vi.mock("@/app/(app)/dashboard/onboarding-actions", () => ({
  acknowledgeWelcomeAction: async () => ({ ok: true }),
  markCelebrationShownAction: async () => ({ ok: true }),
  setOnboardingStepAction: async () => ({ ok: true }),
  skipPaymentsAction: async () => ({ ok: true }),
}));
const { renderToStaticMarkup } = await import("react-dom/server");
const { OnboardingWizard } = await import("@/app/(app)/dashboard/onboarding/OnboardingWizard");
const URL_ = "https://example.test/book/studio-x";
function signals(over: Partial<OnboardingSignals>): OnboardingSignals {
  return {
    studioName: "Studio X",
    hasSlug: true,
    hasService: true,
    hasAvailability: true,
    isPubliclyBookable: true,
    bookingReadiness: { state: "ready" },
    publicBookingUrl: URL_,
    paymentsReady: false,
    studioTimezone: "America/Toronto",
    timezoneChoices: ["America/Toronto"],
    ...over,
  };
}
function renderStep(over: Partial<OnboardingSignals>, step: "booking" | "done"): string {
  const persisted: OnboardingPersisted = {
    currentStep: "booking",
    completedSteps: ["welcome", "timezone"],
    skippedSteps: [],
    dismissedAt: null,
    completedAt: null,
    celebratedAt: null,
  };
  const base = buildOnboardingModel(signals(over), persisted);
  const model = { ...base, currentStep: step };
  return renderToStaticMarkup(
    createElement(OnboardingWizard, { model, open: true, onDismiss: () => undefined, onComplete: () => undefined }),
  );
}
const renderBooking = (over: Partial<OnboardingSignals>) => renderStep(over, "booking");
describe("the wizard's booking step offers the page link only when it is done", () => {
  it("blocked: no link, no copy control, no URL anywhere in the step", () => {
    const html = renderBooking({
      bookingReadiness: { state: "blocked", next: { label: "Add a treatment consent form", href: "/settings/consent" } },
    });
    expect(html).toContain("Get your booking page ready");
    expect(html).not.toContain("Open booking page");
    expect(html).not.toContain(URL_);
    expect(html).not.toContain("Your booking page is live");
  });
  it("unknown: no link and no URL either", () => {
    const html = renderBooking({ bookingReadiness: { state: "unknown" } });
    expect(html).not.toContain("Open booking page");
    expect(html).not.toContain(URL_);
  });
});
describe("the final step offers the page link only when the studio is really ready", () => {
  const BLOCKED = {
    bookingReadiness: { state: "blocked", next: { label: "Add a treatment consent form", href: "/settings/consent" } },
  } as Partial<OnboardingSignals>;
  it("active step done but requiredComplete false: no link is copied or shown", () => {
    const base = buildOnboardingModel(signals(BLOCKED), {
      currentStep: "done",
      completedSteps: ["welcome", "timezone"],
      skippedSteps: [],
      dismissedAt: null,
      completedAt: null,
      celebratedAt: null,
    });
    expect(base.requiredComplete).toBe(false);
    const html = renderStep(BLOCKED, "done");
    expect(html).toContain("Go to dashboard");
    expect(html).not.toContain("Copy link");
    expect(html).not.toContain(URL_);
  });
});

it("moves keyboard focus and describes the new step on Continue and Back", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const model = buildOnboardingModel(signals({}), {
    currentStep: "service", completedSteps: ["welcome", "timezone"], skippedSteps: [],
    dismissedAt: null, completedAt: null, celebratedAt: null,
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(OnboardingWizard, {
      initialStep: "service", model, open: true, onDismiss: () => {}, onComplete: () => {},
    })));
    for (const [label, position] of [["Continue", "Step 4 of 7"], ["Back", "Step 3 of 7"]] as const) {
      const control = [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
      control.focus();
      await act(async () => control.click());
      const title = host.querySelector("h2")!;
      expect(document.activeElement).toBe(title);
      expect(document.getElementById(title.getAttribute("aria-describedby")!)?.textContent).toBe(position);
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
