// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { BusinessProfile } from "@/app/(app)/settings/integrations/text-messaging/BusinessProfile";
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
      await act(async () => root.render(flow === "business" ?
        createElement(BusinessProfile, { statusLine: "Draft", canSubmit: true }) :
        createElement(TollFreeVerification, { canSubmit: true })));
      if (flow === "number") await act(async () => host.querySelector("input")!.click());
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
        expect(host.textContent).toContain("Draft");
        expect(host.textContent).toContain("Not recorded.");
        expect(calls.refresh).not.toHaveBeenCalled();
        calls.answer.mockResolvedValue({ ok: true, message: "Recorded." });
        await click("Simulate submission");
        expect(host.textContent).toContain("Pending");
        await click("Simulate rejection");
        expect(host.textContent).toContain("Needs changes");
        await click("Simulate resubmission");
        expect(host.textContent).toContain("Pending");
        await click("Simulate approval");
        expect(host.textContent).toContain("Approved");
        expect(host.querySelector("iframe")).toBeNull();
        expect(calls.widget).not.toHaveBeenCalled();
        expect(calls.answer.mock.calls).toEqual([[form, "Pending"], [form, "Pending"], [form, "Needs changes"], [form, "Pending"], [form, "Approved"]]);
        expect(calls.refresh).toHaveBeenCalledTimes(4);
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
