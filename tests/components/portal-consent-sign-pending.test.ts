// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }));
const sign = vi.hoisted(() => ({ action: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
vi.mock("@/app/portal/consent-actions", () => ({ signConsentFormAction: sign.action }));

import { PortalConsentForms } from "@/app/portal/PortalConsentForms";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const template = {
  id: "11111111-1111-4111-8111-111111111111", title: "Synthetic treatment consent", description: null, body: "Synthetic body.",
  form_type: "treatment_consent", version: 1, renderedTemplateHash: "hash", treatmentState: "not_signed" as const,
};

beforeEach(() => {
  vi.resetAllMocks();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

function setInput(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const submitButton = () => host.querySelector('button[type="submit"]') as HTMLButtonElement;

async function fillAndSubmit() {
  await act(async () => root.render(createElement(PortalConsentForms, { templates: [template as never], pageOwner: "owner" })));
  await act(async () => (host.querySelector("li button") as HTMLButtonElement).click());
  await act(async () => setInput(host.querySelector('input[type="text"], input:not([type])') as HTMLInputElement, "Synthetic Client"));
  await act(async () => (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  await act(async () => submitButton().click());
}

it("refreshes the page only after the sign transition has ended, and never re-enables signing", async () => {
  let resolve!: (r: unknown) => void;
  sign.action.mockReturnValue(new Promise((r) => { resolve = r; }));
  await fillAndSubmit();
  expect(sign.action).toHaveBeenCalledOnce();
  expect((sign.action.mock.calls[0]![0] as FormData).get("page_owner"), "the page says whose it is").toBe("owner");
  expect(submitButton().textContent).toMatch(/Signing/);
  expect(nav.refresh).not.toHaveBeenCalled();

  await act(async () => resolve({ ok: true, signatureId: "sig" }));
  expect(nav.refresh).toHaveBeenCalledOnce();
  expect(submitButton().textContent).toBe("Signed");
  expect(submitButton().disabled).toBe(true);
});

it("keeps retrying the page update while the server list still shows the form unsigned, then says to reload", async () => {
  vi.useFakeTimers();
  sign.action.mockResolvedValue({ ok: true, signatureId: "sig" });
  await fillAndSubmit();
  expect(nav.refresh).toHaveBeenCalledTimes(1);

  await act(async () => vi.advanceTimersByTime(4_000));
  expect(nav.refresh).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="status"]')).toBeNull();

  await act(async () => vi.advanceTimersByTime(30_000));
  const refreshes = nav.refresh.mock.calls.length;
  expect(host.querySelector('[role="status"]')?.textContent).toMatch(/Signed\. Reload the page/);
  await act(async () => vi.advanceTimersByTime(30_000));
  expect(nav.refresh).toHaveBeenCalledTimes(refreshes);
});

it("stops retrying once the server list no longer contains the signed form", async () => {
  vi.useFakeTimers();
  sign.action.mockResolvedValue({ ok: true, signatureId: "sig" });
  await fillAndSubmit();
  await act(async () => root.render(createElement(PortalConsentForms, { templates: [], pageOwner: "owner" })));
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(nav.refresh).toHaveBeenCalledTimes(1);
});

it("a refused sign shows the error, re-enables signing and does not refresh", async () => {
  sign.action.mockResolvedValue({ ok: false, error: "Synthetic refusal." });
  await fillAndSubmit();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Synthetic refusal.");
  expect(submitButton().textContent).toBe("Sign form");
  expect(submitButton().disabled).toBe(false);
  expect(nav.refresh).not.toHaveBeenCalled();
});
