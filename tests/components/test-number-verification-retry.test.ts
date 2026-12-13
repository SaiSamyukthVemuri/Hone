// @vitest-environment jsdom
import { act, createElement, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { test, expect, vi } from "vitest";
import { PICKER_IDLE, type PickerActionState } from "@/lib/sms/sender-picker-copy";

const actions = vi.hoisted(() => ({ send: vi.fn(), check: vi.fn() }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  sendTestNumberCodeAction: actions.send,
  checkTestNumberCodeAction: actions.check,
}));

import { TestNumberVerification } from "@/app/(app)/settings/integrations/text-messaging/TestNumberVerification";

const Verification = TestNumberVerification as ComponentType<{ setupResult: PickerActionState }>;

test("retrying a failed sender setup asks for fresh verification and keeps the entered phone", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = async (setupResult: PickerActionState) => act(async () => root.render(createElement(Verification, { setupResult })));
  const fill = async (name: string, value: string) => {
    const input = host.querySelector<HTMLInputElement>(`input[name='${name}']`)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const click = async (label: string) => {
    const button = [...host.querySelectorAll("button")].find((item) => item.textContent === label)!;
    await act(async () => button.click());
  };
  try {
    actions.send.mockResolvedValueOnce({ ok: true, message: null, verificationId: "first" });
    actions.check.mockResolvedValueOnce({ ok: true, message: "Number verified.", verificationId: "first", verified: true });
    await render(PICKER_IDLE);
    await fill("testDestination", "+16045550101");
    await click("Text me a code");
    await fill("testCode", "123456");
    await click("Check code");
    expect(host.querySelector<HTMLInputElement>("[name='testVerificationId']")?.value).toBe("first");

    await render({ ok: false, message: "Number setup did not finish." });
    expect(host.querySelector("[name='testVerificationId']")).toBeNull();
    expect(host.querySelector("[name='testCode']")).toBeNull();
    expect(host.querySelector<HTMLInputElement>("[name='testDestination']")?.value).toBe("+16045550101");
    expect(host.textContent).toContain("Request a new code before retrying setup.");

    actions.send.mockResolvedValueOnce({ ok: true, message: null, verificationId: "second" });
    actions.check.mockResolvedValueOnce({ ok: true, message: "Number verified.", verificationId: "second", verified: true });
    await click("Text me a code");
    await fill("testCode", "654321");
    await click("Check code");
    expect(host.querySelector<HTMLInputElement>("[name='testVerificationId']")?.value).toBe("second");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
