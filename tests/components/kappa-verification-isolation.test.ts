// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SyntheticVerification } from "@/app/(app)/settings/integrations/text-messaging/SyntheticVerification";
import { TollFreeVerification } from "@/app/(app)/settings/integrations/text-messaging/TollFreeVerification";

const calls = vi.hoisted(() => ({ widget: vi.fn(() => null), start: vi.fn(), refresh: vi.fn(), answer: vi.fn() }));
vi.mock("next/dynamic", () => ({ default: () => calls.widget }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: calls.refresh }) }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  startTollFreeVerificationAction: calls.start,
  startCustomerProfileAction: calls.start,
  refreshCustomerProfileAction: calls.refresh,
  refreshTollFreeVerificationAction: calls.refresh,
}));
vi.mock("@/app/(app)/settings/integrations/text-messaging/simulator-actions", () => ({ answerSimulatedReviewAction: calls.answer }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/verification-document", () => ({
  subscribeToNothing: () => () => {}, hasVerificationDocument: () => true, verificationPath: "/",
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

for (const flow of ["business", "number"]) {
  it.each([true, false])("%s session stays on the correct provider", async (synthetic) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      calls.start.mockResolvedValue(synthetic ? { ok: true, synthetic: true } :
        { ok: true, sessionId: "test-session", sessionToken: "test-token" });
      await act(async () => root.render(
        createElement(TollFreeVerification, { simulated: synthetic, business: { status: null } })));
      const pathway = flow === "business" ? "business" : "sole_proprietor";
      await act(async () => host.querySelector<HTMLInputElement>(`input[value="${pathway}"]`)!.click());
      async function click(label: string) {
        const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(label));
        if (!button) throw new Error("Missing " + label);
        await act(async () => button.click());
      }
      await click("Open the");
      expect(calls.start).toHaveBeenCalledOnce();
      if (synthetic) {
        const form = flow === "business" ? "business_profile" : "number";
        expect(calls.widget).not.toHaveBeenCalled();
        calls.answer.mockResolvedValueOnce({ ok: false, message: "Not recorded." });
        await click("Simulate submission");
        expect(host.textContent).toContain("Not recorded.");
        expect(calls.refresh).not.toHaveBeenCalled();
        calls.answer.mockResolvedValue({ ok: true, message: "Recorded." });
        await click("Simulate submission");
        expect(host.textContent).not.toContain("Simulate");
        expect(host.querySelector("iframe")).toBeNull();
        expect(calls.widget).not.toHaveBeenCalled();
        expect(calls.answer.mock.calls).toEqual([[form, "Pending"], [form, "Pending"]]);
        expect(calls.refresh).toHaveBeenCalledOnce();
        expect(calls.start).toHaveBeenCalledOnce();
      } else {
        expect(calls.widget).toHaveBeenCalled();
        expect(host.textContent).not.toContain("Simulate");
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
}

it.each([
  ["Pending", ["Simulate approval", "Simulate rejection"], "Simulate rejection", "Needs changes"],
  ["Pending", ["Simulate approval", "Simulate rejection"], "Simulate approval", "Approved"],
  ["Needs changes", ["Simulate resubmission"], "Simulate resubmission", "Pending"],
] as const)("a request the server recorded as %s offers %j, and %s records the answer and reloads the page", async (recorded, labels, press, review) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    calls.answer.mockResolvedValue({ ok: true, message: "Recorded." });
    await act(async () => root.render(createElement(SyntheticVerification, { form: "number", recorded })));
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent)).toEqual(labels);
    await act(async () => buttons.find((b) => b.textContent === press)!.click());
    expect(calls.answer.mock.calls).toEqual([["number", review]]);
    expect(calls.refresh).toHaveBeenCalledOnce();
    expect(calls.widget).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
