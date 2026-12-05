// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServicePractitionersForm } from "@/app/(app)/settings/services/ServicePractitionersForm";
import { ServiceOrderList } from "@/app/(app)/settings/services/ServiceOrderList";
import type { ActionResult } from "@/lib/actions/action-result";

// HON-48 A1. The per-service list of the studio's active practitioners, with a
// checkbox each, in the Services settings editor. Synthetic data only.

vi.mock("@/app/(app)/settings/services/actions", () => ({ moveServiceAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push: vi.fn() }) }));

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

const PRACTITIONERS = [
  { id: "owner-id", name: "Olive Owner", owner: true },
  { id: "ana-id", name: "Ana", owner: false },
  { id: "bea-id", name: "Bea", owner: false },
];

function renderForm(action: (fd: FormData) => Promise<ActionResult> = vi.fn(async (fd: FormData) => { void fd; return { ok: true as const }; })) {
  return act(async () => root.render(createElement(ServicePractitionersForm, {
    action, serviceId: "svc-id", serviceName: "Electrolysis 30", practitioners: PRACTITIONERS, eligibleIds: ["owner-id", "ana-id"],
  })));
}

function box(id: string) {
  return host.querySelector<HTMLInputElement>(`input[type="checkbox"][value="${id}"]`)!;
}

it("lists every active practitioner with a checkbox, checked when they offer the service", async () => {
  await renderForm();
  expect(host.querySelector("legend")?.textContent).toMatch(/practitioners who offer this service/i);
  for (const p of PRACTITIONERS) expect(host.textContent).toContain(p.name);
  expect(box("ana-id").checked).toBe(true);
  expect(box("bea-id").checked).toBe(false);
});

it("the owner stays on every service: checked, not editable, and still submitted", async () => {
  await renderForm();
  expect(box("owner-id").checked).toBe(true);
  expect(box("owner-id").disabled).toBe(true);
  expect(host.querySelector<HTMLInputElement>('input[type="hidden"][name="practitioner_id"][value="owner-id"]')).not.toBeNull();
});

it("submits the service id and the chosen practitioners, then confirms", async () => {
  const action = vi.fn(async (fd: FormData) => { void fd; return { ok: true as const }; });
  await renderForm(action);
  await act(async () => box("bea-id").click());
  await act(async () => box("ana-id").click());
  await act(async () => host.querySelector("form")!.requestSubmit());
  const fd = action.mock.calls[0][0];
  expect(fd.get("service_id")).toBe("svc-id");
  expect(fd.getAll("practitioner_id").sort()).toEqual(["bea-id", "owner-id"]);
  expect(host.querySelector('[role="status"]')?.textContent).toMatch(/Saved who offers Electrolysis 30/);
});

it("shows a refusal as an alert and keeps the choices", async () => {
  await renderForm(vi.fn(async () => ({ ok: false as const, error: "Choose at least one practitioner for this service." })));
  await act(async () => box("bea-id").click());
  await act(async () => host.querySelector("form")!.requestSubmit());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Choose at least one practitioner for this service.");
  expect(box("bea-id").checked).toBe(true);
});

it("the service editor shows the practitioner list beside the service form, not inside it", async () => {
  await act(async () => root.render(createElement(ServiceOrderList, {
    rows: [{
      id: "svc-id", name: "Electrolysis 30", active: true, duration: 30, price: "$90.00", colorKey: null, visibility: null,
      editor: createElement("form", { "aria-label": "Edit Electrolysis 30" }),
      practitioners: createElement("p", { "data-testid": "practitioners-slot" }, "practitioners"),
    }],
    groups: [{ label: "Menu", ids: ["svc-id"] }], createEditor: null,
  })));
  await act(async () => document.getElementById("service-select-svc-id")!.click());
  const panel = document.getElementById("service-editor-svc-id")!;
  const slot = panel.querySelector('[data-testid="practitioners-slot"]');
  expect(slot).not.toBeNull();
  expect(slot!.closest("form")).toBeNull();
});

it("saving the service details keeps unsaved practitioner choices (the practitioner form is outside the editor's reset)", async () => {
  const { ServiceSaveForm } = await import("@/app/(app)/settings/services/ServiceOrderList");
  await act(async () => root.render(createElement(ServiceOrderList, {
    rows: [{
      id: "svc-id", name: "Electrolysis 30", active: true, duration: 30, price: "$90.00", colorKey: null, visibility: null,
      editor: createElement(ServiceSaveForm, {
        serviceId: "svc-id", title: "Electrolysis 30",
        saveAction: async () => ({ ok: true as const }),
      } as unknown as Parameters<typeof ServiceSaveForm>[0], createElement("input", { name: "name", defaultValue: "Electrolysis 30" })),
      practitioners: createElement(ServicePractitionersForm, {
        action: async () => ({ ok: true as const }), serviceId: "svc-id", serviceName: "Electrolysis 30",
        practitioners: PRACTITIONERS, eligibleIds: ["owner-id", "ana-id"],
      }),
    }],
    groups: [{ label: "Menu", ids: ["svc-id"] }], createEditor: null,
  })));
  await act(async () => document.getElementById("service-select-svc-id")!.click());
  await act(async () => box("bea-id").click());
  expect(box("bea-id").checked).toBe(true);
  const serviceForm = host.querySelector<HTMLFormElement>('form[aria-label="Edit Electrolysis 30"]')!;
  await act(async () => serviceForm.requestSubmit());
  expect(host.querySelector('[data-testid="service-menu-notice"]')?.textContent).toMatch(/Saved changes to Electrolysis 30/);
  expect(box("bea-id").checked).toBe(true);
});

// Codex P2 on #1961: practitioner choices are registered with the Settings unsaved-changes guard, like the
// service-details editor, so a reload or navigation with unsaved boxes asks first. A save or a discard clears it.
describe("unsaved-changes guard", () => {
  async function renderGuarded(action: (fd: FormData) => Promise<ActionResult>) {
    const { UnsavedChangesProvider } = await import("@/components/settings/unsaved-changes");
    await act(async () => root.render(createElement(UnsavedChangesProvider, null,
      createElement(ServicePractitionersForm, {
        action, serviceId: "svc-id", serviceName: "Electrolysis 30", practitioners: PRACTITIONERS, eligibleIds: ["owner-id", "ana-id"],
      }),
      createElement("a", { href: "/settings/studio", "data-testid": "leave" }, "Studio"),
    )));
  }
  function reloadPrompts() {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  }
  function discard() {
    return Array.from(host.querySelectorAll("button")).find((b) => /discard/i.test(b.textContent ?? ""));
  }

  it("a changed checkbox makes reload and in-app navigation ask first; changing it back clears that", async () => {
    await renderGuarded(vi.fn(async () => ({ ok: true as const })));
    expect(reloadPrompts()).toBe(false);
    await act(async () => box("bea-id").click());
    expect(reloadPrompts()).toBe(true);
    await act(async () => host.querySelector<HTMLAnchorElement>('[data-testid="leave"]')!.click());
    expect(document.body.textContent).toContain("Leave without saving?");
    await act(async () => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Stay")!.click());
    await act(async () => box("bea-id").click());
    expect(reloadPrompts()).toBe(false);
  });

  it("a successful save clears it; a refused save keeps it", async () => {
    const results: ActionResult[] = [{ ok: false, error: "Choose at least one practitioner for this service." }, { ok: true }];
    await renderGuarded(vi.fn(async () => results.shift()!));
    await act(async () => box("bea-id").click());
    await act(async () => host.querySelector("form")!.requestSubmit());
    expect(reloadPrompts()).toBe(true);
    await act(async () => host.querySelector("form")!.requestSubmit());
    expect(reloadPrompts()).toBe(false);
    expect(box("bea-id").checked).toBe(true);
  });

  it("discard puts the saved choices back and clears it", async () => {
    await renderGuarded(vi.fn(async () => ({ ok: true as const })));
    expect(discard()?.disabled).toBe(true);
    await act(async () => box("bea-id").click());
    await act(async () => box("ana-id").click());
    await act(async () => discard()!.click());
    expect(box("bea-id").checked).toBe(false);
    expect(box("ana-id").checked).toBe(true);
    expect(box("owner-id").checked).toBe(true);
    expect(reloadPrompts()).toBe(false);
  });
});
