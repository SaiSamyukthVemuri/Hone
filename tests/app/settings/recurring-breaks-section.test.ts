// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StudioRecurringBreakRule } from "@/lib/types/database";
import { RecurringBreaksSection } from "@/app/(app)/settings/availability/RecurringBreaksSection";
import {
  deleteRecurringBreakRuleAction,
  toggleRecurringBreakRuleActiveAction,
  updateRecurringBreakRuleAction,
} from "@/app/(app)/settings/availability/actions";

vi.mock("@/app/(app)/settings/availability/actions", () => ({
  createRecurringBreakRuleAction: vi.fn(),
  updateRecurringBreakRuleAction: vi.fn(),
  toggleRecurringBreakRuleActiveAction: vi.fn(),
  deleteRecurringBreakRuleAction: vi.fn(),
}));

const rule: StudioRecurringBreakRule = {
  id: "one", studio_id: "studio", practitioner_id: null, created_by: null,
  created_at: "2026-01-01", updated_at: "2026-01-01", label: "admin", active: true,
  days_of_week: [2, 4], start_local_time: "13:00:00", end_local_time: "13:30:00",
};
const people = [{ id: "a", display_name: "Alex" }, { id: "b", display_name: "Bo" }];
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function render(props: ComponentProps<typeof RecurringBreaksSection>) {
  act(() => root.render(createElement(RecurringBreaksSection, props)));
}
const label = () => host.querySelector<HTMLInputElement>("input[type=text]")!;
const scope = () => host.querySelector("select")!;
function button(text: string, parent: Element = host) {
  return [...parent.querySelectorAll("button")].find((b) => b.textContent === text)!;
}
function typeLabel(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(label(), value);
    label().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it.each([false, true])("skips saved rules during label edits with capacity %s", (capacityOn) => {
  const readStart = vi.fn(() => rule.start_local_time);
  const readActive = vi.fn(() => rule.active);
  const rules = [{
    ...rule,
    get start_local_time() { return readStart(); },
    get active() { return readActive(); },
  }];
  const props = { rules, ...(capacityOn ? { capacityOn, directory: {} } : {}) };
  render({ ...props, timeFormat: "12h" });
  expect(host.querySelector("li")!.textContent).toContain("1:00 PM to 1:30 PM");
  expect(readStart).toHaveBeenCalled();
  expect(readActive).toHaveBeenCalled();
  readStart.mockClear();
  readActive.mockClear();

  label().focus();
  typeLabel("Dinner");
  expect(document.activeElement).toBe(label());
  expect(button("Dinner").getAttribute("aria-pressed")).toBe("true");
  expect(readStart).not.toHaveBeenCalled();
  expect(readActive).not.toHaveBeenCalled();

  render({ ...props, timeFormat: "24h" });
  expect(host.querySelector("li")!.textContent).toContain("13:00 to 13:30");
  expect(readStart).toHaveBeenCalled();
});

it("uses refreshed names and rules for the displayed scope, toggle and edit", async () => {
  const rules = [{ ...rule, practitioner_id: "a" }];
  const props = { rules, capacityOn: true, selectable: people, timeFormat: "24h" } as const;
  render(props);
  expect(host.textContent).toContain("A former practitioner");
  const directory = { a: { display_name: "Alex", active: true } };
  render({ ...props, directory });
  expect(host.querySelector("li")!.textContent).toContain("Only Alex");

  const updated = { ...rules[0], active: false, start_local_time: "12:45:00" };
  render({ ...props, directory, rules: [updated] });
  vi.mocked(toggleRecurringBreakRuleActiveAction).mockResolvedValue({ ok: true });
  await act(async () => button("Enable").click());
  const [[data]] = vi.mocked(toggleRecurringBreakRuleActiveAction).mock.calls;
  expect(Object.fromEntries(data)).toEqual({ id: "one", active: "true" });
  act(() => button("Edit").click());
  expect(host.querySelector<HTMLInputElement>("input[type=time]")!.value).toBe("12:45");
  expect(scope().value).toBe("a");
});

it("locks row actions until a refused edit settles and keeps the submitted draft", async () => {
  const readStart = vi.fn(() => rule.start_local_time);
  render({ rules: [{ ...rule, get start_local_time() { return readStart(); } }], timeFormat: "12h" });
  act(() => button("Edit").click());
  expect(readStart).toHaveBeenCalled();
  readStart.mockClear();
  typeLabel("Planning");
  const save = Promise.withResolvers<{ ok: false; error: string }>();
  vi.mocked(updateRecurringBreakRuleAction).mockReturnValueOnce(save.promise);
  await act(async () => button("Save changes").click());
  expect(host.querySelectorAll("li button:disabled")).toHaveLength(3);
  expect(button("Cancel").disabled).toBe(true);
  const [[data]] = vi.mocked(updateRecurringBreakRuleAction).mock.calls;
  expect(Object.fromEntries(data)).toEqual({
    id: "one", label: "Planning", days_of_week: "2,4",
    start_local: "13:00", end_local: "13:30", active: "true",
  });
  await act(async () => save.resolve({ ok: false, error: "Time conflict." }));
  expect(host.textContent).toContain("Time conflict.");
  expect(label().value).toBe("Planning");
  expect(host.querySelectorAll("li button:enabled")).toHaveLength(3);
  expect(readStart).not.toHaveBeenCalled();
  act(() => button("Cancel").click());
  expect(label().value).toBe("Lunch");
});

it("resets only after deleting the edited rule and uses the latest default scope", async () => {
  const props = {
    rules: [rule, { ...rule, id: "two", practitioner_id: "a" }],
    capacityOn: true, selectable: people, timeFormat: "12h",
  } as const;
  render(props);
  act(() => button("Edit").click());
  typeLabel("Planning");
  const remove = vi.mocked(deleteRecurringBreakRuleAction);
  remove.mockResolvedValue({ ok: true });
  await act(async () => button("Delete", host.querySelectorAll("li")[1]).click());
  expect(remove.mock.calls[0][0].get("id")).toBe("two");
  expect(label().value).toBe("Planning");

  render({ ...props, viewScope: { kind: "practitioner", practitionerId: "b" } });
  remove.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(async () => button("Delete").click());
  expect(host.textContent).toContain("Could not reach Hone");
  expect(label().value).toBe("Planning");
  await act(async () => button("Delete").click());
  expect(remove.mock.calls[2][0].get("id")).toBe("one");
  expect(label().value).toBe("Lunch");
  expect(scope().value).toBe("b");
});
