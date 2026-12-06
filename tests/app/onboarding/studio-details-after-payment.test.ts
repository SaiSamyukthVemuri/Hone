// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildOnboardingModel, type OnboardingSignals } from "@/lib/onboarding/steps";

// Sam (6 Dec): the paid signup order is plan, sign in, Stripe Checkout, THEN studio details and setup in the existing
// onboarding. Checkout no longer asks for names; the welcome step does, and saves them before setup starts.
const A = vi.hoisted(() => ({
  save: vi.fn(),
  ack: vi.fn(async () => ({ ok: true })),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
vi.mock("@/app/(app)/dashboard/onboarding-actions", () => ({
  saveStudioDetailsAction: A.save,
  acknowledgeWelcomeAction: A.ack,
  markCelebrationShownAction: async () => ({ ok: true }),
  setOnboardingStepAction: async () => ({ ok: true }),
  skipPaymentsAction: async () => ({ ok: true }),
}));
import { OnboardingWizard } from "@/app/(app)/dashboard/onboarding/OnboardingWizard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  A.save.mockReset();
  A.ack.mockClear();
  HTMLDialogElement.prototype.showModal ??= function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function () {
    this.removeAttribute("open");
  };
});
afterEach(() => document.body.replaceChildren());

const signals: OnboardingSignals = {
  studioName: "Twin owner's studio",
  hasSlug: true,
  hasService: false,
  hasAvailability: false,
  isPubliclyBookable: false,
  bookingReadiness: { state: "blocked", next: null },
  publicBookingUrl: "",
  paymentsReady: false,
};

async function mount() {
  const model = buildOnboardingModel(signals, {
    currentStep: "welcome",
    completedSteps: [],
    skippedSteps: [],
    dismissedAt: null,
    completedAt: null,
    celebratedAt: null,
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(OnboardingWizard, { model, open: true, ownerName: "Twin Owner", studioName: "Twin owner's studio", onDismiss: () => {}, onComplete: () => {} }),
    ),
  );
  const field = (label: string) =>
    [...host.querySelectorAll("label")].find((l) => l.textContent?.includes(label))!.querySelector("input")!;
  const fill = (input: HTMLInputElement, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const start = () =>
    act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Get started")!.click();
    });
  return { host, field, fill, start };
}

describe("the welcome step collects the studio details after payment", () => {
  it("prefills the studio and owner names and saves the edited values before setup starts", async () => {
    A.save.mockResolvedValue({ ok: true });
    const w = await mount();
    expect(w.field("Studio name").value).toBe("Twin owner's studio");
    expect(w.field("Your name").value).toBe("Twin Owner");
    w.fill(w.field("Studio name"), "Twin Laser Room");
    await w.start();
    expect(A.save).toHaveBeenCalledWith("Twin Laser Room", "Twin Owner");
    expect(A.ack).toHaveBeenCalledTimes(1);
    expect(w.host.textContent).toContain("Create your first service");
  });

  it("stays on the welcome step and says so when the details are not saved", async () => {
    A.save.mockResolvedValue({ ok: false, error: "invalid" });
    const w = await mount();
    w.fill(w.field("Studio name"), " ");
    await w.start();
    expect(A.ack).not.toHaveBeenCalled();
    expect(w.host.textContent).toContain("Enter your studio name and your name");
    expect(w.field("Studio name")).toBeTruthy();
  });
});
