// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AvailabilityClient } from "@/app/(app)/settings/availability/AvailabilityClient";
import { UnsavedChangesProvider } from "@/components/settings/unsaved-changes";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/app/(app)/settings/availability/actions", () => ({
  deleteOverrideAction: vi.fn(),
  deleteBlockoutAction: vi.fn(),
}));

const row = { studio_id: "studio", created_at: "2026-01-01", updated_at: "2026-01-01" };
const hours = { ...row, is_open: true, open_time: "09:00:00", close_time: "17:00:00" };
const monday = { ...hours, id: "monday", day_of_week: 1 };
const special = { ...hours, id: "special", effective_date: "2027-01-06", note: "Training" };
const block = { ...row, id: "block", starts_on: "2027-01-10", ends_on: "2027-01-11", reason: "Away" };
const props = {
  studioSlug: "example", appOrigin: "https://example.invalid",
  defaults: [monday], overrides: [special], blockouts: [block],
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function render(data = props) {
  act(() => root.render(h(UnsavedChangesProvider, { children: h(AvailabilityClient, data) })));
}

function section(id: string) {
  return host.querySelector(`#${id}`)!.closest("section")!;
}

function click(label: string, scope: HTMLElement = host) {
  const button = [...scope.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === label,
  );
  act(() => button!.click());
}

function change(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const dirty = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

it("edits and cancels Monday without traversing either unchanged date list", () => {
  const readOverride = vi.fn(() => special.effective_date);
  const readBlock = vi.fn(() => block.starts_on);
  render({
    ...props,
    overrides: [{ ...special, get effective_date() { return readOverride(); } }],
    blockouts: [{ ...block, get starts_on() { return readBlock(); } }],
  });
  expect(readOverride).toHaveBeenCalled();
  expect(readBlock).toHaveBeenCalled();
  readOverride.mockClear();
  readBlock.mockClear();

  click("Edit Monday");
  change('[aria-label="Monday opens"]', "10:00");
  change('[aria-label="Monday closes"]', "18:00");
  expect(dirty()).toBe(true);
  click("Cancel");
  expect(dirty()).toBe(false);
  expect(host.querySelector('[aria-label="Monday opens"]')).toBeNull();
  expect([readOverride.mock.calls.length, readBlock.mock.calls.length]).toEqual([0, 0]);
});

it("shows corrections to the same dates without losing open drafts", () => {
  render();
  click("+ Add special hours");
  click("+ Add blocked time");
  change('[placeholder="Note (optional)"]', "New hours");
  change('[placeholder="Optional"]', "New block");
  click("Edit Monday");
  change('[aria-label="Monday opens"]', "08:30");

  render({
    ...props,
    overrides: [{ ...special, close_time: "14:00:00", note: "Short day" }],
    blockouts: [{ ...block, ends_on: "2027-01-12", reason: "Closed for repairs" }],
  });
  expect(section("special-hours").textContent).toContain("2:00 PM · Short day");
  expect(section("blocked-time").textContent).toContain("3 days · Closed for repairs");
  expect(host.querySelector<HTMLInputElement>('[placeholder="Note (optional)"]')!.value).toBe("New hours");
  expect(host.querySelector<HTMLInputElement>('[placeholder="Optional"]')!.value).toBe("New block");
  expect(host.querySelector<HTMLInputElement>('[aria-label="Monday opens"]')!.value).toBe("08:30");
  click("Cancel", section("weekly-hours"));
  expect(host.querySelector('[aria-label="Monday opens"]')).toBeNull();
  expect(dirty()).toBe(true);
});
