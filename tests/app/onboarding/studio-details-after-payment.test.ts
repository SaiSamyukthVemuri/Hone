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
  confirm: vi.fn(async (timezone: string) => ({ ok: timezone.length > 0 })),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined, push: () => undefined }) }));
vi.mock("@/app/(app)/dashboard/onboarding-actions", () => ({
  saveStudioDetailsAction: A.save,
  acknowledgeWelcomeAction: A.ack,
  confirmStudioTimezoneAction: A.confirm,
  markCelebrationShownAction: async () => ({ ok: true }),
  setOnboardingStepAction: async () => ({ ok: true }),
  skipPaymentsAction: async () => ({ ok: true }),
}));
import { OnboardingWizard } from "@/app/(app)/dashboard/onboarding/OnboardingWizard";

const TIMEZONE_TITLE = "Confirm your studio's timezone";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => {
  A.save.mockReset();
  A.ack.mockClear();
  A.confirm.mockClear();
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
  studioTimezone: "America/Toronto",
  timezoneChoices: ["America/Toronto", "America/Vancouver"],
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
    expect(w.host.textContent).toContain(TIMEZONE_TITLE);
  });

  it("sends the public address only when the owner typed one", async () => {
    A.save.mockResolvedValue({ ok: true });
    const w = await mount();
    w.fill(w.field("Studio address (optional)"), "1 Main St, Ottawa");
    await w.start();
    expect(A.save).toHaveBeenCalledWith("Twin owner's studio", "Twin Owner", "1 Main St, Ottawa");
  });

  // SENTRY-FETCH-01 / e2e onboarding "a request lost in transit": the welcome step's only best-effort write is the
  // acknowledgement. Details the owner did not change need no write, so a lost request cannot hold the wizard.
  it("unchanged details are not written: the wizard acknowledges and moves on", async () => {
    const w = await mount();
    await w.start();
    expect(A.save).not.toHaveBeenCalled();
    expect(A.ack).toHaveBeenCalledTimes(1);
    expect(w.host.textContent).toContain(TIMEZONE_TITLE);
  });

  it("moves on locally when the acknowledgement is lost in transit, with no unhandled rejection", async () => {
    A.ack.mockImplementationOnce(async () => {
      throw new TypeError("Failed to fetch");
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    try {
      const w = await mount();
      await w.start();
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
      });
      expect(w.host.textContent).toContain(TIMEZONE_TITLE);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("edited details lost in transit keep the owner on the step with what they typed, and nothing is acknowledged", async () => {
    A.save.mockRejectedValue(new TypeError("Failed to fetch"));
    const w = await mount();
    w.fill(w.field("Studio name"), "Twin Laser Room");
    await w.start();
    expect(A.save).toHaveBeenCalledWith("Twin Laser Room", "Twin Owner");
    expect(A.ack).not.toHaveBeenCalled();
    expect(w.host.textContent).toContain("We couldn’t save your details. Check your connection and try again.");
    expect(w.field("Studio name").value).toBe("Twin Laser Room");
  });

  it("refuses empty or overlong details before any request", async () => {
    const w = await mount();
    w.fill(w.field("Your name"), "x".repeat(101));
    await w.start();
    expect(A.save).not.toHaveBeenCalled();
    expect(A.ack).not.toHaveBeenCalled();
    expect(w.host.textContent).toContain("Enter your studio name and your name");
  });

  it("preserves edits after a failed save and advances only when retry succeeds", async () => {
    A.save.mockResolvedValueOnce({ ok: false, error: "save_failed" }).mockResolvedValueOnce({ ok: true });
    const w = await mount();
    w.fill(w.field("Studio name"), "Twin Laser Room");
    w.fill(w.field("Your name"), "Robin");
    await w.start();
    expect(A.save).toHaveBeenCalledTimes(1);
    expect(A.ack).not.toHaveBeenCalled();
    const message = "We couldn’t save your details. Try again.";
    expect(w.host.textContent).toContain(message);
    expect(w.host.textContent).not.toContain(TIMEZONE_TITLE);
    expect(w.field("Studio name").value).toBe("Twin Laser Room");
    expect(w.field("Your name").value).toBe("Robin");
    await w.start();
    expect(A.save).toHaveBeenCalledTimes(2);
    expect(A.save).toHaveBeenLastCalledWith("Twin Laser Room", "Robin");
    expect(A.ack).toHaveBeenCalledTimes(1);
    expect(w.host.textContent).not.toContain(message);
    expect(w.host.textContent).toContain(TIMEZONE_TITLE);
  });

  it("explains reserved studio names before saving and accepts a corrected name", async () => {
    A.save.mockResolvedValueOnce({ ok: true });
    const w = await mount();
    w.fill(w.field("Studio name"), "Hone Support");
    await w.start();
    expect(A.save).not.toHaveBeenCalled();
    expect(A.ack).not.toHaveBeenCalled();
    expect(w.host.textContent).toContain("Studio names can't start with Hone.");
    w.fill(w.field("Studio name"), "Twin Laser Room");
    await w.start();
    expect(A.save).toHaveBeenCalledWith("Twin Laser Room", "Twin Owner");
    expect(w.host.textContent).toContain(TIMEZONE_TITLE);
  });
});

describe("the timezone step after welcome", () => {
  const submit = (host: HTMLElement) =>
    act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Confirm timezone")!.click();
    });
  const choose = (host: HTMLElement, value: string) =>
    act(() => {
      const select = host.querySelector<HTMLSelectElement>("select[name=timezone]")!;
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

  it("sends nothing until the owner chooses a zone", async () => {
    const w = await mount();
    await w.start();
    expect(w.host.querySelector<HTMLSelectElement>("select[name=timezone]")!.value).toBe("");
    await submit(w.host);
    expect(A.confirm).not.toHaveBeenCalled();
    expect(w.host.textContent).toContain(TIMEZONE_TITLE);
  });

  it("saves the chosen zone and moves on to the first service", async () => {
    const w = await mount();
    await w.start();
    await choose(w.host, "America/Vancouver");
    await submit(w.host);
    expect(A.confirm).toHaveBeenCalledWith("America/Vancouver");
    expect(w.host.textContent).toContain("Create your first service");
  });

  it("a refused save keeps the owner on the step with a reason", async () => {
    A.confirm.mockResolvedValueOnce({ ok: false, error: "timezone_invalid" } as never);
    const w = await mount();
    await w.start();
    await choose(w.host, "America/Vancouver");
    await submit(w.host);
    expect(w.host.textContent).toContain(TIMEZONE_TITLE);
    expect(w.host.textContent).toContain("Choose a timezone from the list.");
  });
});
