// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
vi.mock("@/components/settings/unsaved-changes", () => ({ useUnsavedChangesGuard: () => {} }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { ConsentTemplatesEditor } = await import("@/app/(app)/settings/consent/ConsentTemplatesEditor");
it("a refusal is shown in the form with the typed text kept, and a later good save clears it", async () => {
  const host = document.createElement("div"); document.body.appendChild(host); const root = createRoot(host);
  const t = { id: "t", title: "Card form", description: null, body: "Body", form_type: "card_authorization", version: 1, status: "active", is_live: true, updated_at: "2027-01-01T00:00:00Z", booking_requirement: null };
  const updateAction = async (fd: FormData) => fd.get("form_type") === "card_authorization" ? { ok: true as const, templateId: "t" } : { ok: false as const, error: "REFUSED" };
  await act(async () => root.render(createElement(ConsentTemplatesEditor, { templates: [t], createAction: updateAction, updateAction, setStatusAction: updateAction, setLiveAction: updateAction } as never)));
  const btn = (n: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === n)!;
  await act(async () => btn("Edit").click());
  const ta = host.querySelector("textarea")!; const sel = host.querySelector("select")!;
  const set = (el: HTMLElement, proto: object, v: string, ev: string) => act(async () => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, v); el.dispatchEvent(new Event(ev, { bubbles: true })); });
  await set(ta, HTMLTextAreaElement.prototype, "New wording", "input");
  await set(sel, HTMLSelectElement.prototype, "general", "change");
  await act(async () => btn("Save changes").click());
  const form = host.querySelector("textarea")!.closest("div")!;
  expect(form.querySelector('[role="alert"]')?.textContent?.trim()).toBe("REFUSED");
  expect([host.querySelector("textarea")!.value, host.querySelector("select")!.value]).toEqual(["New wording", "general"]);
  await set(host.querySelector("select")!, HTMLSelectElement.prototype, "card_authorization", "change");
  await act(async () => btn("Save changes").click());
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
