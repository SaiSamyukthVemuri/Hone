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

async function fillAndSubmit(repeat = false) {
  await act(async () => root.render(createElement(PortalConsentForms, { templates: [template as never], pageOwner: "owner" })));
  await act(async () => (host.querySelector("li button") as HTMLButtonElement).click());
  await act(async () => setInput(host.querySelector('input[type="text"], input:not([type])') as HTMLInputElement, "Synthetic Client"));
  await act(async () => (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  await act(async () => {
    submitButton().click();
    if (repeat) submitButton().click();
  });
}

it("does not transfer a prior signature to revised content under the same form id", async () => {
  sign.action.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await fillAndSubmit();
  const revised = { ...template, renderedTemplateHash: "revised", body: "Revised" };
  await act(async () => root.render(createElement(PortalConsentForms, { templates: [revised as never], pageOwner: "owner" })));
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(false);
  expect(host.querySelector<HTMLInputElement>('input[type=text], input:not([type])')?.value).toBe("");
  expect(submitButton().disabled).toBe(true);
  expect(sign.action).toHaveBeenCalledOnce();
});

it("does not carry a typed signature over to a different client's page", async () => {
  sign.action.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await fillAndSubmit();
  await act(async () => root.render(createElement(PortalConsentForms, { templates: [template as never], pageOwner: "another-client" })));
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(false);
  expect(host.querySelector<HTMLInputElement>('input[type=text], input:not([type])')?.value).toBe("");
  expect(sign.action).toHaveBeenCalledOnce();
});

it("keeps the active form while signing when another review is selected", async () => {
  const request = Promise.withResolvers<{ ok: boolean; error: string }>();
  sign.action.mockReturnValue(request.promise);
  const extra = { ...template, id: "other", title: "Other" };
  await act(async () => root.render(createElement(PortalConsentForms, { templates: [template as never, extra as never], pageOwner: "owner" })));
  await act(async () => (host.querySelector("li button") as HTMLButtonElement).click());
  await act(async () => setInput(host.querySelector('input[type="text"], input:not([type])') as HTMLInputElement, "Synthetic Client"));
  await act(async () => (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click());
  await act(async () => submitButton().click());
  const other = host.querySelector<HTMLButtonElement>("li:last-child button")!;
  await act(async () => other.click());
  const stillOpen = host.querySelector("li:first-child form") !== null;
  await act(async () => request.resolve({ ok: false, error: "Try again." }));
  expect(stillOpen).toBe(true);
  expect(host.querySelector<HTMLInputElement>("li:first-child input[type=checkbox]")?.checked).toBe(true);
  expect(other.disabled).toBe(false);
});

it("signs once when two submits precede the pending render and permits retry after a refusal", async () => {
  const request = Promise.withResolvers<{ ok: boolean; error: string }>();
  sign.action.mockReturnValue(request.promise);
  await fillAndSubmit(true);
  await act(async () => request.resolve({ ok: false, error: "Synthetic refusal." }));
  expect(sign.action).toHaveBeenCalledOnce();
  expect(nav.refresh).not.toHaveBeenCalled();
  sign.action.mockResolvedValue({ ok: true, signatureId: "sig" });
  await act(async () => submitButton().click());
  expect(sign.action).toHaveBeenCalledTimes(2);
  expect(nav.refresh).toHaveBeenCalledOnce();
  expect(submitButton().textContent).toBe("Signed");
});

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

it("a signed form is not offered again when another form is opened before the page updates", async () => {
  sign.action.mockResolvedValue({ ok: true, signatureId: "sig" });
  const other = { ...template, id: "22222222-2222-4222-8222-222222222222", title: "Synthetic second form" };
  const show = (templates: unknown[]) =>
    act(async () => root.render(createElement(PortalConsentForms, { templates: templates as never, pageOwner: "owner" })));
  await fillAndSubmit();
  await show([template, other]);
  await act(async () => host.querySelector<HTMLButtonElement>("li:last-child button")!.click());
  const first = host.querySelector("li:first-child")!;
  expect(first.textContent).toContain("Signed");
  expect(first.querySelector("button")).toBeNull();
  expect(host.querySelector("li:last-child form")).not.toBeNull();

  await show([{ ...template, version: 2, renderedTemplateHash: "hash-2" }, other]);
  expect(host.querySelector("li:first-child button")?.textContent).toBe("Review and sign");
});

it("a refused sign shows the error, re-enables signing and does not refresh", async () => {
  sign.action.mockResolvedValue({ ok: false, error: "Synthetic refusal." });
  await fillAndSubmit();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Synthetic refusal.");
  expect(submitButton().textContent).toBe("Sign form");
  expect(submitButton().disabled).toBe(false);
  expect(nav.refresh).not.toHaveBeenCalled();
});

it("keeps the signature and shows an uncertain outcome when the response is lost", async () => {
  sign.action.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await fillAndSubmit();
  expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/connection/i);
  expect(host.querySelector<HTMLInputElement>('input[type=checkbox]')?.checked).toBe(true);
  expect(submitButton().disabled).toBe(false);
  expect(nav.refresh).not.toHaveBeenCalled();
});
