// @vitest-environment jsdom
import { act, createElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { WaitlistTextsForm } from "@/app/waitlist-texts/[token]/WaitlistTextsForm";

vi.mock("@/app/waitlist-texts/[token]/actions", () => ({ submitWaitlistTextsAction: vi.fn() }));

it("prevents a no-referrer native POST before hydration on both choices, and enables them afterwards", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  const ready = { studioName: "Synthetic", senderNumber: "+15555550123", senderProof: "proof", lastFour: "0123" };
  const form = createElement(WaitlistTextsForm, { token: "test", ready });
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    el.innerHTML = renderToString(form);
    const buttons = [...el.querySelectorAll<HTMLButtonElement>('button[type="submit"]')];
    expect(buttons.map((b) => b.textContent)).toEqual(["Text me a code", "Email me only"]);
    expect(buttons.every((b) => b.disabled)).toBe(true);
    await act(async () => { root = hydrateRoot(el, form); });
    expect(buttons.every((b) => b.disabled)).toBe(false);
  } finally {
    await act(async () => root?.unmount());
    vi.unstubAllGlobals();
  }
});
