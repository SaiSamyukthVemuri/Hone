// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InviteComposer, type InviteComposerProps } from "@/components/waitlist/invite-composer";
import { emptyDraft } from "@/lib/waitlist/b4-invitation-draft";
import { field, leavePage, page, startAfter } from "@/tests/helpers/slow-page";

type Estimate = NonNullable<InviteComposerProps["estimateCapacity"]>;
const answer = { ok: true, fit: 3, outstanding: 0, open: 3, outstandingScope: "window" } as const;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const select = (days: number) => act(() => { field(`[data-testid="composer-window-${days}"]`).click(); });
const mount = (estimateCapacity: Estimate) => startAfter(createElement(InviteComposer, {
  entryId: "entry", entryName: "Test", estimateCapacity,
  draft: { ...emptyDraft(), serviceId: "s", windowDays: 7 },
  services: [{ id: "s", name: "Consultation", modality: "consultation" }],
}));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
});
afterEach(async () => {
  await leavePage();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("combines fast changes and checks the last booking window within 40ms", async () => {
  const estimate = vi.fn<Estimate>().mockResolvedValue(answer);
  await mount(estimate);
  await advance(20);
  select(14);
  await advance(39);
  expect(estimate).not.toHaveBeenCalled();
  await advance(1);
  expect(estimate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ windowDays: 14 }));
  expect(page().textContent).toContain("2 more people");
});

it("keeps one estimate running and discards both stale replies and intermediate edits", async () => {
  let finish!: (value: typeof answer) => void;
  const estimate = vi.fn<Estimate>().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockRejectedValueOnce(new Error("unavailable"));
  await mount(estimate);
  await advance(40);
  select(14);
  await advance(60);
  select(7);
  await advance(60);
  expect(estimate).toHaveBeenCalledTimes(1);
  await act(async () => finish(answer));
  expect(estimate.mock.calls.map(([input]) => input.windowDays)).toEqual([7, 7]);
  expect(page().textContent).not.toContain("2 more people");
  expect(page().textContent).toContain("Nothing is reserved");
});
