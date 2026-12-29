// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { RescheduleForm } from "@/app/reschedule/[token]/RescheduleForm";

const actions = vi.hoisted(() => ({ next: vi.fn(), slots: vi.fn(), move: vi.fn() }));
vi.mock("@/lib/booking/tz", () => ({ todayInTz: () => "2030-01-07" }));
vi.mock("@/app/reschedule/[token]/actions", () => ({
  fetchNextAvailableDateForRescheduleAction: actions.next,
  fetchRescheduleSlotsAction: actions.slots,
  rescheduleAppointmentViaTokenAction: actions.move,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const today = "2030-01-07";
const manual = "2030-01-09";
const found = "2030-01-12";
const windowEmpty = "No availability within the current booking window";
const resultFor = (date: string) => ({
  ok: true,
  slots: [manual, found].includes(date)
    ? [{ start: date + "T10:00:00.000Z", end: date + "T10:30:00.000Z", startLabel: "10:00 AM" }]
    : [],
});

beforeEach(() => {
  actions.next.mockReset();
  actions.slots.mockReset().mockImplementation(async ({ date }) => resultFor(date));
  actions.move.mockReset().mockResolvedValue({ ok: false, error: "Time just taken." });
});

async function search(run: (controls: {
  host: HTMLElement;
  day: HTMLInputElement;
  edit: (date: string) => Promise<void>;
  click: (label: string) => Promise<void>;
  finish: (value: unknown) => Promise<void>;
  replace: () => Promise<void>;
}) => Promise<void>) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (token: string) => act(async () => root.render(createElement(RescheduleForm, {
    token, durationMinutes: 30, studioTimezone: "UTC", studioPublicBookingHorizonMonths: 3,
    requiresAcknowledgement: true, presentedPolicyHash: "sample",
  })));
  const click = async (label: string) => {
    const button = [...host.querySelectorAll("button")].find(b => b.textContent === label);
    expect(button?.disabled).toBe(false);
    await act(async () => button!.click());
  };
  const pending = Promise.withResolvers<unknown>();
  actions.next.mockReturnValueOnce(pending.promise);
  const finish = async (value: unknown) => {
    await act(async () => {
      if (value instanceof Error) pending.reject(value);
      else pending.resolve(value);
    });
  };
  try {
    await render("original");
    const day = host.querySelector<HTMLInputElement>("input[type=date]")!;
    expect(day.value).toBe(today);
    const edit = async (date: string) => {
      expect(day.disabled).toBe(false);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(day, date);
        day.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await click("Next available");
    expect(actions.next).toHaveBeenCalledExactlyOnceWith({ token: "original", fromDate: "2030-01-08" });
    await run({ host, day, edit, click, finish, replace: async () => { await render("second"); } });
  } finally {
    await act(async () => { pending.resolve({ ok: true, date: null }); });
    await act(async () => root.unmount());
    host.remove();
  }
}

it("keeps an edited day when a delayed search finds a different day and submits only the chosen time with consent", async () => {
  await search(async ({ day, edit, finish, click, host }) => {
    await edit(manual);
    await finish({ ok: true, date: found });
    expect(day.value).toBe(manual);
    expect(actions.slots.mock.calls.map(([r]) => r.date)).toEqual([today, manual]);
    await click("10:00 AM");
    const submit = host.querySelector<HTMLButtonElement>("button[type=submit]")!;
    expect(submit.disabled).toBe(true);
    expect(actions.move).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    await click("Confirm new time");
    expect(actions.move).toHaveBeenCalledOnce();
    expect(Object.fromEntries(actions.move.mock.calls[0][0])).toEqual({
      token: "original", starts_at: manual + "T10:00:00.000Z",
      acknowledged_policy: "true", presented_policy_hash: "sample",
    });
    expect(host.textContent).toContain("Time just taken.");
  });
});

it.each([
  ["a later day", { ok: true, date: found }],
  ["no future slots", { ok: true, date: null }],
  ["a refusal", { ok: false, error: "Earlier search failed." }],
  ["a rejected request", new Error("Offline")],
] as const)("drops %s from the original search even after editing back to the same date", async (_, answer) => {
  await search(async ({ day, edit, finish, host }) => {
    await edit(manual);
    await edit(today);
    await finish(answer);
    expect(day.value).toBe(today);
    expect(host.textContent).not.toContain(windowEmpty);
    expect(host.textContent).not.toContain("Earlier search failed.");
    expect(host.textContent).toContain("Next available");
    expect(actions.move).not.toHaveBeenCalled();
  });
});

it("a cleared day cannot be replaced by a late search or cause an empty-date lookup", async () => {
  await search(async ({ day, edit, finish, host }) => {
    await edit("");
    await finish({ ok: true, date: found });
    expect(day.value).toBe("");
    expect(actions.slots).toHaveBeenCalledOnce();
    expect(host.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(true);
    expect(actions.move).not.toHaveBeenCalled();
    await edit(manual);
    expect(host.textContent).toContain("10:00 AM");
  });
});

it("a previous appointment's lookup cannot change the active appointment", async () => {
  await search(async ({ replace, finish, day }) => {
    await replace();
    await finish({ ok: true, date: found });
    expect(day.value).toBe(today);
    expect(actions.slots.mock.calls.map(([r]) => r.token)).toEqual(["original", "second"]);
  });
});

it("the current search still finds and loads the right day", async () => {
  await search(async ({ finish, day, host }) => {
    await finish({ ok: true, date: found });
    expect(day.value).toBe(found);
    expect(host.textContent).toContain("10:00 AM");
    expect(actions.slots).toHaveBeenLastCalledWith({ token: "original", date: found });
    expect(actions.move).not.toHaveBeenCalled();
  });
});

it("the current search still shows an empty window", async () => {
  await search(async ({ finish, day, host }) => {
    await finish({ ok: true, date: null });
    expect(day.value).toBe(today);
    expect(host.textContent).toContain(windowEmpty);
    expect(actions.move).not.toHaveBeenCalled();
  });
});

it("the current search still shows a refusal and a retry that can succeed", async () => {
  await search(async ({ finish, day, host, click }) => {
    await finish({ ok: false, error: "Please try again." });
    expect(day.value).toBe(today);
    expect(host.textContent).toContain("Please try again.");
    actions.next.mockResolvedValueOnce({ ok: true, date: found });
    await click("Next available");
    expect(day.value).toBe(found);
    expect(host.textContent).not.toContain("Please try again.");
    expect(actions.move).not.toHaveBeenCalled();
  });
});

it("prevents searching without a starting day and re-enables it after a valid day is restored", async () => {
  await search(async ({ day, edit, finish, host, click }) => {
    await edit("");
    await finish({ ok: true, date: found });
    const button = () => [...host.querySelectorAll("button")].find(b => b.textContent === "Next available")!;
    expect(day.value).toBe("");
    expect(button().disabled).toBe(true);
    await act(async () => button().click());
    expect(actions.next).toHaveBeenCalledOnce();
    await edit(today);
    actions.next.mockResolvedValueOnce({ ok: true, date: found });
    await click("Next available");
    expect(actions.next).toHaveBeenLastCalledWith({ token: "original", fromDate: "2030-01-08" });
    expect(day.value).toBe(found);
    expect(actions.move).not.toHaveBeenCalled();
  });
});

it("keeps the form usable when a cleared day's pending slots request rejects", async () => {
  await search(async ({ day, edit, finish, host, click }) => {
    await finish({ ok: true, date: null });
    const slow = Promise.withResolvers<unknown>();
    actions.slots.mockReturnValueOnce(slow.promise);
    await edit(manual);
    expect(host.textContent).toContain("Loading slots");
    await edit("");
    await act(async () => { slow.reject(new TypeError("Connection lost")); });
    expect(day.value).toBe("");
    expect(host.contains(day)).toBe(true);
    expect(actions.slots.mock.calls.map(([args]) => args.date)).toEqual([today, manual]);

    await edit(found);
    expect(day.value).toBe(found);
    expect(actions.slots).toHaveBeenLastCalledWith({ token: "original", date: found });
    await click("10:00 AM");
    expect(actions.move).not.toHaveBeenCalled();
  });
});
