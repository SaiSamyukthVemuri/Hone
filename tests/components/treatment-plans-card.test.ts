// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TreatmentPlansCard } from "@/components/treatment-plans-card";
import * as dates from "@/lib/clients/last-visit";
import type { TreatmentPlanWithStages } from "@/lib/treatment-plans/queries";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const active: TreatmentPlanWithStages = {
  id: "current", name: "Current plan", status: "active",
  studio_id: "studio", client_id: "client",
  created_at: "2026-01-15T16:00:00Z", created_by_practitioner_id: "staff",
  closed_at: null, closed_by_practitioner_id: null,
  primary_area: "Chin", treatment_areas: ["Chin"],
  estimated_timeline_months_min: null, estimated_timeline_months_max: null,
  budget_notes: null, practitioner_notes: null, treatment_goal_minutes_override: null,
  suggested_visit_count: 6, attached_count: 0, stages: [],
  actual_logged_minutes: 0, actual_session_count: 0,
};
const closed: TreatmentPlanWithStages = {
  ...active, id: "previous", name: "Previous plan", status: "closed",
  closed_at: "2026-01-20T16:00:00Z",
};
const success = async () => ({ ok: true as const });
const props = {
  clientId: "client", plans: [active, closed], autoOpenCreate: true,
  timeZone: "America/New_York", practitionerNames: { staff: "Staff" },
  createAction: success, closeAction: success, updateNotesAction: success,
  createStageAction: success, updateStageAction: success, deleteStageAction: success,
};
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const buttons = (text: string) =>
  [...host.querySelectorAll("button")].filter(b => b.textContent === text);

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it("skips existing plan dates while typing and updates them when the studio zone changes", () => {
  const format = vi.spyOn(dates, "formatStudioDateTime");
  act(() => root.render(createElement(TreatmentPlansCard, props)));
  const times = () => [...host.querySelectorAll("time")].map(t => t.textContent);
  expect(times()).toEqual(Array(3).fill(expect.stringContaining("11:00 AM")));
  expect(format).toHaveBeenCalled();
  format.mockClear();

  const input = host.querySelector<HTMLInputElement>('input[placeholder="e.g. Chin treatment plan"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Draft");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(document.activeElement).toBe(input);
  expect(input.defaultValue).toBe("Draft");
  expect(format).not.toHaveBeenCalled();

  act(() => root.render(createElement(TreatmentPlansCard, {
    ...props, timeZone: "America/Los_Angeles",
  })));
  expect(times()).toEqual(Array(3).fill(expect.stringContaining("8:00 AM")));
  expect(input.value).toBe("Draft");
});

it("uses the latest close action for the active plan and re-enables controls after a refusal", async () => {
  const pending = Promise.withResolvers<{ ok: false; error: string }>();
  const closeAction = vi.fn<ComponentProps<typeof TreatmentPlansCard>["closeAction"]>()
    .mockReturnValue(pending.promise);
  act(() => root.render(createElement(TreatmentPlansCard, props)));
  act(() => root.render(createElement(TreatmentPlansCard, { ...props, closeAction })));
  expect(buttons("Close plan")).toHaveLength(1);
  await act(async () => buttons("Close plan")[0].click());
  expect(closeAction).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(closeAction.mock.calls[0][0])).toEqual({
    client_id: "client", plan_id: "current",
  });
  expect(buttons("Close plan")[0].disabled).toBe(true);
  expect(buttons("Create plan")[0].disabled).toBe(true);

  await act(async () => pending.resolve({ ok: false, error: "Plan is still in use." }));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Plan is still in use.");
  expect(buttons("Close plan")[0].disabled).toBe(false);
  expect(buttons("Create plan")[0].disabled).toBe(false);

  closeAction.mockResolvedValueOnce({ ok: true });
  act(() => root.render(createElement(TreatmentPlansCard, {
    ...props, clientId: "next", closeAction,
    plans: [{ ...active, client_id: "next", id: "another" }],
  })));
  await act(async () => buttons("Close plan")[0].click());
  expect(Object.fromEntries(closeAction.mock.calls[1][0])).toEqual({
    client_id: "next", plan_id: "another",
  });
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
