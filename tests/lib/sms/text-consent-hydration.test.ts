// @vitest-environment jsdom
import { act, createElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { TextConsentForm } from "@/app/text-consent/[token]/TextConsentForm";
import { appointmentSmsConsentText } from "@/lib/sms/appointment-sms-copy";

vi.mock("@/app/text-consent/[token]/actions", () => ({ confirmTextConsentFormAction: vi.fn() }));

it("prevents a no-referrer native POST before hydration and enables submission afterwards", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  const props = { token: "test", studioName: "Synthetic", text: appointmentSmsConsentText("Synthetic"), startHelps: true, startNumber: null };
  const form = createElement(TextConsentForm, props);
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    el.innerHTML = renderToString(form);
    const button = el.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(button.disabled).toBe(true);
    await act(async () => { root = hydrateRoot(el, form); });
    expect(el.querySelector("button")).toBe(button);
    expect(button.disabled).toBe(false);
  } finally {
    await act(async () => root?.unmount());
    vi.unstubAllGlobals();
  }
});
