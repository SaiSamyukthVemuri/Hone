// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
const sign = vi.hoisted(() => ({ action: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: nav.refresh, push: vi.fn(), replace: vi.fn() }) }));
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
});

function setInput(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

it("clears Signing once the action resolves and leaves the refresh to the action's revalidation", async () => {
  sign.action.mockResolvedValue({ ok: true, signatureId: "sig" });
  await act(async () => root.render(createElement(PortalConsentForms, { templates: [template as never] })));
  await act(async () => (host.querySelector("li button") as HTMLButtonElement).click());
  await act(async () => setInput(host.querySelector('input[type="text"], input:not([type])') as HTMLInputElement, "Synthetic Client"));
  await act(async () => (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  await act(async () => (host.querySelector('button[type="submit"]') as HTMLButtonElement).click());
  expect(sign.action).toHaveBeenCalledOnce();
  expect(nav.refresh).not.toHaveBeenCalled();
  expect(host.querySelector('button[type="submit"]')?.textContent).not.toMatch(/Signing/);
});
