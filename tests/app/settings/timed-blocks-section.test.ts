// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TimedBlocksSection } from "@/app/(app)/settings/availability/TimedBlocksSection";
import { StudioClockProvider } from "@/components/studio-clock";
import type { StudioTimedBlock } from "@/lib/types/database";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
const actions = vi.hoisted(() => ({
  createTimedBlockAction: vi.fn(),
  updateTimedBlockAction: vi.fn(),
  deleteTimedBlockAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/app/(app)/settings/availability/actions", () => actions);

const block: StudioTimedBlock = {
  id: "block", studio_id: "studio", practitioner_id: "staff", category: "meeting",
  starts_at: "2027-01-03T16:00:00Z", ends_at: "2027-01-03T16:30:00Z", private_note: "Original",
  created_by: null, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00.123456Z",
};
const props = {
  blocks: [block], studioTimezone: "America/Toronto", todayLocal: "2027-01-01",
  timeFormat: "12h" as const, capacityOn: true,
  directory: { staff: { display_name: "Staff A", active: true } },
};

let host: HTMLDivElement;
let root: Root;
const note = () => host.querySelector<HTMLInputElement>('input[type="text"]')!;
const row = () => host.querySelector("li")!;
const click = (label: string) => act(async () => {
  [...host.querySelectorAll("button")].find((button) => button.textContent === label)!.click();
});

function typeNote(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(note(), value);
    note().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("leaves listed times alone during note input and picks up a new offset in the same zone", () => {
  const readStart = vi.fn(() => block.starts_at);
  const section = h(TimedBlocksSection, {
    ...props, blocks: [{ ...block, get starts_at() { return readStart(); } }],
  });
  const renderClock = (minutes: number) => act(() => {
    root.render(h(StudioClockProvider, {
      clock: { timeZone: props.studioTimezone, until: Date.UTC(2028, 0), offsets: [[0, minutes]] },
      children: section,
    }));
  });
  renderClock(-300);
  expect(row().textContent).toContain("11:00 AM to 11:30 AM");
  expect(readStart).toHaveBeenCalled();
  readStart.mockClear();
  note().focus();
  typeNote("Private");
  expect(note().value).toBe("Private");
  expect(document.activeElement).toBe(note());
  expect(row().textContent).toContain("Original");
  expect(readStart).not.toHaveBeenCalled();

  renderClock(-240);
  expect(row().textContent).toContain("12:00 PM to 12:30 PM");
  typeNote("Private draft");
  expect(row().textContent).toContain("12:00 PM to 12:30 PM");
  expect(note().value).toBe("Private draft");
});

it("keeps the opened version on save and uses the refreshed row on the next edit and delete", async () => {
  act(() => root.render(h(TimedBlocksSection, props)));
  await click("Edit");
  typeNote("Draft");
  const latest = { ...block, private_note: "Updated", updated_at: "2026-12-01T10:00:00.123457Z" };
  act(() => root.render(h(TimedBlocksSection, {
    ...props, blocks: [latest], timeFormat: "24h", studioTimezone: "UTC",
    directory: { staff: { display_name: "Staff B", active: false } },
  })));
  expect(row().textContent).toContain("16:00 to 16:30");
  expect(row().textContent).toContain("Only Staff B, inactive");
  expect(row().textContent).toContain("Updated");
  expect(note().value).toBe("Draft");

  const save = Promise.withResolvers<unknown>();
  actions.updateTimedBlockAction.mockReturnValueOnce(save.promise);
  await click("Save changes");
  expect([...row().querySelectorAll("button")].map((button) => button.disabled)).toEqual([true, true]);
  expect(Object.fromEntries(actions.updateTimedBlockAction.mock.calls[0][0])).toMatchObject({
    id: block.id, expected_updated_at: block.updated_at, keep_time: "true", private_note: "Draft",
  });
  await act(async () => save.resolve({ ok: false, stale: true, error: "Block changed" }));
  expect(router.refresh).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Block changed");
  expect(note().value).toBe("");

  await click("Edit");
  expect(note().value).toBe("Updated");
  expect(host.querySelector<HTMLInputElement>('input[type="time"]')!.value).toBe("16:00");
  actions.deleteTimedBlockAction.mockResolvedValueOnce({ ok: true });
  await click("Delete");
  expect(Object.fromEntries(actions.deleteTimedBlockAction.mock.calls[0][0])).toEqual({
    id: latest.id, expected_updated_at: latest.updated_at,
  });
  expect(note().value).toBe("");
});
