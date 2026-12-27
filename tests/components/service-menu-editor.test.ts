// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FormDirtyGuard } from "@/components/settings/form-dirty-guard";
import { UnsavedChangesProvider } from "@/components/settings/unsaved-changes";
import { ServiceOrderList, ServiceSaveForm } from "@/app/(app)/settings/services/ServiceOrderList";
import ServicesSettingsPage from "@/app/(app)/settings/services/page";
import { createServiceAction } from "@/app/(app)/settings/services/actions";
vi.mock("@/app/(app)/settings/services/actions", () => ({
  moveServiceAction: vi.fn(),
  createServiceAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ studio: { id: "demo" }, practitioner: { role: "owner" } }),
}));
vi.mock("@/lib/booking/queries", () => ({
  getAllServices: async () => [],
  servicesHaveCalendarColor: async () => true,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
function ServiceMenu({ save }: { save: (name: string) => Promise<string> }) {
  const [names, setNames] = useState(["Consultation", "Electrolysis"]);
  const rows = names.map((name, i) => {
    const editorProps = {
      title: name, serviceId: String(i), saveAction: async (data: FormData) => {
        const result = await save(String(data.get("name")));
        setNames((stored) => stored.map((v, index) => index === i ? result : v));
        return { ok: true as const };
      },
      children: [
        createElement(FormDirtyGuard, { key: "guard", name: `service-edit-${i}`, token: name }),
        createElement("input", { key: "name", name: "name", defaultValue: name, required: true }),
      ],
    };
    return {
      id: String(i), name, active: true, duration: 30, price: "$90.00", colorKey: null, visibility: null,
      editor: createElement(ServiceSaveForm, editorProps),
    };
  });
  return createElement(UnsavedChangesProvider, null,
    createElement(ServiceOrderList, {
      rows, groups: [{ label: "Consultations", ids: ["0"] }, { label: "Electrolysis", ids: ["1"] }], createEditor: null,
    }),
  );
}
function select(index: number) {
  return act(async () => document.getElementById(`service-select-${index}`)!.click());
}
function editForm(index: number) {
  return document.getElementById(`service-editor-${index}`)!.querySelector("form")!;
}
function nameInput(index: number) {
  return editForm(index).elements.namedItem("name") as HTMLInputElement;
}
function isDirty() {
  const beforeUnload = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(beforeUnload);
  return beforeUnload.defaultPrevented;
}
it("keeps the draft and navigation guard on refusal, then restores the accepted server value on retry", async () => {
  const save = vi.fn<(name: string) => Promise<string>>()
    .mockRejectedValueOnce(new Error("temporarily refused"))
    .mockResolvedValueOnce("Trimmed service");
  await act(async () => root.render(createElement(ServiceMenu, { save })));
  await select(0);
  await act(async () => {
    const input = nameInput(0);
    input.value = "  Trimmed service  ";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(isDirty()).toBe(true);
  await select(1);
  await select(0);
  expect(nameInput(0).value).toBe("  Trimmed service  ");
  await act(async () => editForm(0).requestSubmit());
  expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/try again/i);
  expect(host.querySelector('[role="status"]')?.textContent).not.toMatch(/saved/i);
  expect(nameInput(0).value).toBe("  Trimmed service  ");
  expect(isDirty()).toBe(true);
  await act(async () => editForm(0).requestSubmit());
  expect(save).toHaveBeenCalledTimes(2);
  expect(nameInput(0).value).toBe("Trimmed service");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('[role="status"]')?.textContent).toMatch(/saved/i);
  expect(isDirty()).toBe(false);
});
it("keeps Discard edits disabled while a save is in flight, so a newer draft is never erased, and re-enables it after a refused save", async () => {
  let refuse!: (error: Error) => void;
  const pending = new Promise<string>((_, reject) => { refuse = reject; });
  const save = vi.fn<(name: string) => Promise<string>>()
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce("Second save");
  await act(async () => root.render(createElement(ServiceMenu, { save })));
  await select(0);
  const discard = () => document.querySelector<HTMLButtonElement>('[data-testid="discard-edits-0"]')!;
  expect(discard().disabled).toBe(false);
  await act(async () => { nameInput(0).value = "First edit"; nameInput(0).dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => editForm(0).requestSubmit());
  expect(editForm(0).getAttribute("aria-busy")).toBe("true");
  expect(discard().disabled).toBe(true);
  expect(discard().getAttribute("aria-disabled")).toBe("true");
  await act(async () => discard().click());
  expect(host.querySelector('[role="status"]')?.textContent ?? "").not.toMatch(/discarded/i);
  expect(nameInput(0).value).toBe("First edit");
  await act(async () => editForm(0).requestSubmit());
  expect(save).toHaveBeenCalledTimes(1);
  await act(async () => { refuse(new Error("temporarily refused")); await pending.catch(() => {}); });
  expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/try again/i);
  expect(nameInput(0).value).toBe("First edit");
  expect(discard().disabled).toBe(false);
  await act(async () => { nameInput(0).value = "Newer edit"; nameInput(0).dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => editForm(0).requestSubmit());
  expect(save).toHaveBeenCalledTimes(2);
  expect(discard().disabled).toBe(false);
  await act(async () => { nameInput(0).value = "Unsaved"; nameInput(0).dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => discard().click());
  expect(host.querySelector('[role="status"]')?.textContent).toMatch(/discarded/i);
});
it("keeps the booking fields visible before the palette and the action row after all editable fields", async () => {
  const page = await ServicesSettingsPage();
  await act(async () => root.render(createElement(UnsavedChangesProvider, null, page)));
  await act(async () => document.getElementById("service-select-new")!.click());
  const form = host.querySelector<HTMLFormElement>('form[aria-label="New service"]')!;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const colour = form.querySelector('[name="calendar_color"]')!;
  for (const key of ["name", "price_dollars", "modality", "default_duration_minutes", "description"]) {
    const field = form.elements.namedItem(key) as HTMLElement;
    expect(field.closest("details")).toBeNull();
    expect(field.compareDocumentPosition(colour) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(form.querySelector('details [name="pre_care_instructions"]')!.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(submit.textContent).toBe("Add service");
  await act(async () => submit.click());
  expect(createServiceAction).not.toHaveBeenCalled();
  await act(async () => {
    (form.elements.namedItem("name") as HTMLInputElement).value = "Follow-up";
    (form.elements.namedItem("description") as HTMLInputElement).value = "Second visit";
    (form.elements.namedItem("price_dollars") as HTMLInputElement).value = "39.95";
    (form.elements.namedItem("modality") as HTMLSelectElement).value = "laser";
    submit.click();
  });
  expect(createServiceAction).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(vi.mocked(createServiceAction).mock.calls[0][0])).toMatchObject({
    name: "Follow-up", price_dollars: "39.95", description: "Second visit", modality: "laser",
    default_duration_minutes: "60", calendar_color: "sky",
  });
});
it("uses positions in the full booking order for move controls", async () => {
  await act(async () => root.render(createElement(ServiceMenu, { save: async (name) => name })));
  const reorder = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Reorder services")!;
  await act(async () => reorder.click());
  const move = (direction: string, index: number) => host.querySelector<HTMLButtonElement>(`[data-testid="move-${direction}-${index}"]`)!;
  expect(move("up", 0).disabled).toBe(true);
  expect(move("down", 0).disabled).toBe(false);
  expect(move("up", 1).disabled).toBe(false);
  expect(move("down", 1).disabled).toBe(true);
});
