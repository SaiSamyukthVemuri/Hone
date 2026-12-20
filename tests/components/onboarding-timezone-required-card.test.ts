// @vitest-environment jsdom
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { buildOnboardingModel, type OnboardingPersisted, type OnboardingSignals } from "@/lib/onboarding/steps";
import { COMPOSED_DASHBOARD } from "../app/dashboard/helpers/composed-dashboard";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
vi.mock("@/app/(app)/dashboard/onboarding-actions", () => ({
  acknowledgeWelcomeAction: async () => ({ ok: true }),
  completeOnboardingAction: async () => ({ ok: true }),
  confirmStudioTimezoneAction: async () => ({ ok: true }),
  dismissOnboardingAction: async () => ({ ok: true }),
  markCelebrationShownAction: async () => ({ ok: true }),
  reopenOnboardingAction: async () => ({ ok: true }),
  saveStudioDetailsAction: async () => ({ ok: true }),
  setOnboardingStepAction: async () => ({ ok: true }),
  skipPaymentsAction: async () => ({ ok: true }),
}));
const { renderToStaticMarkup } = await import("react-dom/server");
const { OnboardingSurface } = await import("@/app/(app)/dashboard/onboarding/OnboardingSurface");

// OPS (16 Dec): dismissing onboarding does not confirm the timezone. While it is unconfirmed the owner's dashboard shows a
// required card that opens the confirm step, dismissed or not. Staff never see it: the surface is owner-only.
const SIGNALS: OnboardingSignals = {
  studioName: "Studio X",
  hasSlug: true,
  hasService: true,
  hasAvailability: true,
  isPubliclyBookable: true,
  bookingReadiness: { state: "ready" },
  publicBookingUrl: "https://example.test/book/x",
  paymentsReady: true,
  studioTimezone: "America/Toronto",
  timezoneChoices: ["America/Toronto", "America/Vancouver"],
};
const BASE: OnboardingPersisted = {
  currentStep: "service",
  completedSteps: ["welcome"],
  skippedSteps: [],
  dismissedAt: "2026-12-01T00:00:00Z",
  completedAt: null,
  celebratedAt: null,
};
const CARD = 'data-onboarding-timezone-required=""';

function render(persisted: OnboardingPersisted): string {
  return renderToStaticMarkup(
    createElement(OnboardingSurface, { model: buildOnboardingModel(SIGNALS, persisted), initialOpen: false }),
  );
}

describe("the required timezone card on the owner's dashboard", () => {
  it("shows for a studio that dismissed onboarding without confirming its timezone, and opens the confirm step", () => {
    const html = render(BASE);
    expect(html).toContain(CARD);
    expect(html).toContain("Required");
    expect(html).toContain("Confirm your studio&#x27;s timezone");
    expect(html).toMatch(/<button[^>]*>Confirm timezone<\/button>/);
  });

  it("does not show once the timezone is confirmed", () => {
    expect(render({ ...BASE, completedSteps: ["welcome", "timezone"] })).not.toContain(CARD);
  });

  it("does not show for a studio that completed onboarding", () => {
    expect(render({ ...BASE, currentStep: "done", completedSteps: ["welcome", "done"], completedAt: "2026-07-21T00:00:00Z" })).not.toContain(CARD);
  });

  it("staff never see it: the card lives only in the owner-only onboarding surface", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.tsx?$/.test(name)) files.push(full);
      }
    };
    walk("app");
    walk("components");
    const users = files.filter((f) => readFileSync(f, "utf8").includes("data-onboarding-timezone-required"));
    expect(users).toEqual([path.join("app", "(app)", "dashboard", "onboarding", "OnboardingSurface.tsx")]);
    expect(COMPOSED_DASHBOARD).toMatch(/const onboardingV2On\s*=\s*isOwner\s*&&/);
    expect(COMPOSED_DASHBOARD).toMatch(/\{onboarding\s*&&[\s\S]{0,200}<OnboardingSurface/);
  });
});

it("opens the timezone picker even if Welcome was dismissed before acknowledgement", async () => {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const model = buildOnboardingModel(SIGNALS, { ...BASE, currentStep: "welcome", completedSteps: [] });
  expect(model.currentStep).toBe("welcome");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => root.render(createElement(OnboardingSurface, { model, initialOpen: false })));
    const confirm = container.querySelector<HTMLButtonElement>("[data-onboarding-timezone-required] button");
    expect(confirm).not.toBeNull();
    await act(async () => confirm?.click());
    expect(document.querySelector('[name="timezone"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
