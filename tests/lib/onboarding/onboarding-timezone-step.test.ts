import { describe, expect, it } from "vitest";
import {
  buildOnboardingModel,
  ONBOARDING_STEP_ORDER,
  REQUIRED_STEP_KEYS,
  type OnboardingPersisted,
  type OnboardingSignals,
} from "@/lib/onboarding/steps";

// A paid studio is created with the column default timezone. The owner confirms the real one in a required step right
// after welcome; a studio that already finished onboarding is never pulled back into it.
const READY: OnboardingSignals = {
  studioName: "Test Studio",
  hasSlug: true,
  hasService: true,
  hasAvailability: true,
  isPubliclyBookable: true,
  bookingReadiness: { state: "ready" },
  paymentsReady: true,
  publicBookingUrl: "https://hone.care/book/test",
  studioTimezone: "America/Toronto",
  timezoneChoices: ["America/Toronto", "America/Vancouver"],
};
const FRESH: OnboardingPersisted = {
  currentStep: "welcome",
  completedSteps: [],
  skippedSteps: [],
  dismissedAt: null,
  completedAt: null,
  celebratedAt: null,
};
const status = (m: ReturnType<typeof buildOnboardingModel>, key: string) => m.steps.find((s) => s.key === key)!.status;

describe("the timezone step", () => {
  it("comes right after welcome and is required", () => {
    expect(ONBOARDING_STEP_ORDER.slice(0, 3)).toEqual(["welcome", "timezone", "service"]);
    expect(REQUIRED_STEP_KEYS).toContain("timezone");
  });

  it("is not done until the owner confirms it, and setup is not complete without it", () => {
    const m = buildOnboardingModel(READY, { ...FRESH, completedSteps: ["welcome"] });
    expect(status(m, "timezone")).toBe("todo");
    expect(m.requiredComplete).toBe(false);
    expect(m.shouldCelebrate).toBe(false);
    expect(m.currentStep).toBe("timezone");
  });

  it("is done once confirmed, which completes required setup", () => {
    const m = buildOnboardingModel(READY, { ...FRESH, completedSteps: ["welcome", "timezone"] });
    expect(status(m, "timezone")).toBe("done");
    expect(m.requiredComplete).toBe(true);
  });

  it("an in-progress studio parked on a later step is sent back to confirm its timezone", () => {
    const m = buildOnboardingModel(
      { ...READY, hasAvailability: false },
      { ...FRESH, currentStep: "availability", completedSteps: ["welcome"] },
    );
    expect(m.currentStep).toBe("timezone");
  });

  it("does not jump ahead of an unacknowledged welcome", () => {
    expect(buildOnboardingModel(READY, FRESH).currentStep).toBe("welcome");
  });

  it("a studio that already completed onboarding stays complete and is not shown the step", () => {
    const m = buildOnboardingModel(READY, {
      ...FRESH,
      currentStep: "done",
      completedSteps: ["welcome", "done"],
      completedAt: "2026-07-21T00:00:00Z",
      celebratedAt: "2026-07-21T00:00:00Z",
    });
    expect(status(m, "timezone")).toBe("done");
    expect(m.requiredComplete).toBe(true);
    expect(m.isComplete).toBe(true);
    expect(m.shouldCelebrate).toBe(false);
  });

  it("carries the studio's current zone and the offered choices, without choosing for the owner", () => {
    const m = buildOnboardingModel(READY, FRESH);
    expect(m.timezone).toEqual({ current: "America/Toronto", choices: ["America/Toronto", "America/Vancouver"] });
  });

  it("dismissing onboarding does not confirm the timezone: the step stays required", () => {
    const dismissed = buildOnboardingModel(READY, { ...FRESH, completedSteps: ["welcome"], dismissedAt: "2026-12-01T00:00:00Z" });
    expect(dismissed.dismissed).toBe(true);
    expect(status(dismissed, "timezone")).toBe("todo");
    expect(dismissed.timezoneUnconfirmed).toBe(true);
    expect(buildOnboardingModel(READY, { ...FRESH, completedSteps: ["welcome", "timezone"], dismissedAt: "2026-12-01T00:00:00Z" }).timezoneUnconfirmed).toBe(false);
    expect(buildOnboardingModel(READY, { ...FRESH, completedAt: "2026-07-21T00:00:00Z" }).timezoneUnconfirmed).toBe(false);
  });
});
