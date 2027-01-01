// @vitest-environment jsdom
import { act, createElement, startTransition, Suspense } from "react";
import { flushSync } from "react-dom";
import { ServiceOrderList, type OrderRow } from "@/app/(app)/settings/services/ServiceOrderList";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UnsavedChangesProvider } from "@/components/settings/unsaved-changes";
import ServicesSettingsPage from "@/app/(app)/settings/services/page";

const actions = vi.hoisted(() => ({
  createServiceAction: vi.fn(),
  updateServiceAction: vi.fn(),
  toggleServiceActiveAction: vi.fn(),
  moveServiceAction: vi.fn(),
}));
vi.mock("@/app/(app)/settings/services/actions", () => actions);
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio: { id: "s" } }),
}));
vi.mock("@/lib/booking/queries", () => ({
  servicesHaveCalendarColor: async () => true,
  getAllServices: async () => [
    { id: "public", active: true, staff_booking: null },
    { id: "hidden", active: false, staff_booking: null },
    { id: "private", active: false, staff_booking: "enabled" },
    { id: "archived", active: false, staff_booking: "archived" },
  ].map((s, i) => ({
    ...s, name: s.id, default_duration_minutes: 30, price_cents: 3000, sort_order: i * 10,
  })),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const page = await ServicesSettingsPage();
  await act(async () => root.render(createElement(UnsavedChangesProvider, null, page)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

async function editor(id: string) {
  await act(async () => document.getElementById(`service-select-${id}`)!.click());
  return document.getElementById(`service-editor-${id}`)!;
}

it("requires a choice and submits a staff-only service without the legacy public create field", async () => {
  const panel = await editor("new");
  const form = panel.querySelector("form")!;
  const name = form.querySelector<HTMLInputElement>('input[name="new_service_name"]')!;
  name.value = "Short visit";
  expect(form.checkValidity()).toBe(false);
  await act(async () => form.querySelector<HTMLInputElement>('input[value="staff_only"]')!.click());
  expect(form.checkValidity()).toBe(true);
  actions.createServiceAction.mockResolvedValue({ ok: true });
  await act(async () => form.requestSubmit());
  const data: FormData = actions.createServiceAction.mock.calls[0][0];
  expect(data.get("visibility")).toBe("staff_only");
  expect(data.get("new_service_name")).toBe("Short visit");
  expect(data.has("name")).toBe(false);
  expect(host.querySelector('[data-testid="service-menu-notice"]')?.textContent).toBe("Added Short visit for staff only.");
});

it("keeps staff-only actions distinct from ordinary show and hide controls", async () => {
  expect(host.querySelector("#service-order")?.textContent).toContain("1 visible in booking");
  expect((await editor("public")).textContent).toContain("Hide from booking");
  expect((await editor("hidden")).textContent).toContain("Show in booking");
  for (const [id, label, operation] of [["private", "Archive service", "archive"], ["archived", "Restore for staff", "restore"]]) {
    const panel = await editor(id);
    expect(panel.textContent).not.toContain("Show in booking");
    expect(panel.querySelector('input[name="visibility"]')).toBeNull();
    const button = [...panel.querySelectorAll("button")].find((el) => el.textContent === label)!;
    actions.toggleServiceActiveAction.mockResolvedValue({ ok: true });
    await act(async () => button.click());
    const data: FormData = actions.toggleServiceActiveAction.mock.lastCall![0];
    expect(data.get("active")).toBe(operation);
    expect(data.get("id")).toBe(id);
  }
});

it("keeps a newly saved staff service in the menu after an interrupted refresh", async () => {
  const original: OrderRow = {
    id: "original", name: "Standard", active: true, duration: 30,
    price: "$50", colorKey: null, editor: null, visibility: null,
  };
  const added: OrderRow = {
    ...original, id: "added", name: "Individual", active: false, staffBooking: "enabled",
  };
  const waiting = new Promise<never>(() => {});
  function Pause(): never { throw waiting; }
  const renderMenu = (rows: OrderRow[], paused = false) => createElement(
    Suspense, { fallback: "Loading" },
    createElement(ServiceOrderList, {
      rows, groups: [{ label: "Public", ids: [original.id] }], createEditor: null,
    }),
    paused ? createElement(Pause) : null,
  );
  await act(async () => root.render(renderMenu([original])));
  await act(async () => startTransition(() => root.render(renderMenu([original, added], true))));
  expect(host.querySelector("#service-select-added")).toBeNull();
  await act(async () => flushSync(() => root.render(renderMenu([original, added]))));
  expect(host.querySelector("#service-select-added")?.getAttribute("aria-label")).toBe("Edit Individual");
  expect(host.querySelector("#service-order")?.textContent).toContain("1 visible in booking");
});
