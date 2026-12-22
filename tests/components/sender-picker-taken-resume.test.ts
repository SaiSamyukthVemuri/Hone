// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const NUMBER = "+18445550123";
const TAKEN_MESSAGE = "That number was just taken. Choose another number.";
const selectAction = vi.fn();
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  connectSenderNumberAction: async () => ({ ok: true, message: null }),
  retrySavedSenderNumberAction: async () => ({ ok: true, message: null }),
  searchSenderNumbersAction: async () => ({ ok: true, message: null }),
  selectSenderNumberAction: (...a: unknown[]) => selectAction(...a),
  sendTestNumberCodeAction: async () => ({ ok: true, message: null }),
  checkTestNumberCodeAction: async () => ({ ok: true, message: null }),
}));
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { SenderPicker } = await import("@/app/(app)/settings/integrations/text-messaging/SenderPicker");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  selectAction.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;

describe("Codex P2: a resumed claim whose number was taken leaves the owner a way forward", () => {
  it("after the taken answer the stale resume is dropped: the explanation shows and the number search is back", async () => {
    selectAction.mockResolvedValue({ ok: false, message: TAKEN_MESSAGE, taken: NUMBER });
    await act(async () => {
      root.render(createElement(SenderPicker, {
        country: "US",
        identityPrefill: { displayName: "Maple", helpContact: "help@maple.example" },
        detailsConfirmed: true,
        resume: { phoneNumber: NUMBER, country: "US", areaCode: null, method: "claimed" },
      }));
    });
    expect(host.textContent).toContain("Finish setting up (844) 555-0123");
    const confirm = host.querySelector(`input[name="phoneNumber"][value="${NUMBER}"]`)?.closest("form") as HTMLFormElement;
    expect(confirm).toBeTruthy();
    for (const box of confirm.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) await act(async () => box.click());
    await act(async () => {
      confirm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(selectAction).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain("Finish setting up");
    expect(host.textContent).toContain(TAKEN_MESSAGE);
    expect(button("Find numbers")).toBeTruthy();
  });
});
