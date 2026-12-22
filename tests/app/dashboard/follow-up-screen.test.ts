// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FollowUpRow } from "@/lib/retention/follow-up-model";
import type { FollowUpRead, FollowUpView } from "@/lib/retention/follow-up-read";

const h = vi.hoisted(() => ({ answer: (): Promise<{ ok: boolean }> => Promise.resolve({ ok: true }), calls: [] as unknown[][] }));
vi.mock("server-only", () => ({}));
vi.mock("next/link", async () => {
  const { createElement: el } = await import("react");
  return { default: ({ href, children, ...rest }: { href: string; children?: unknown }) => el("a", { href, ...rest }, children as never), useLinkStatus: () => ({ pending: false }) };
});
vi.mock("@/app/(app)/dashboard/capacity/follow-up-actions", () => ({
  dismissFollowUpAction: (...a: unknown[]) => (h.calls.push(["dismiss", ...a]), h.answer()),
  deferFollowUpAction: (...a: unknown[]) => (h.calls.push(["later", ...a]), h.answer()),
  restoreFollowUpAction: (...a: unknown[]) => (h.calls.push(["restore", ...a]), h.answer()),
}));
const { FollowUpScreen } = await import("@/app/(app)/dashboard/capacity/follow-up-screen");
const { parseFollowUpParams } = await import("@/lib/retention/follow-up-page");

const APPT = "0b0e6c1e-0000-4000-8000-0000000000aa";
const row = (id: string, reason: FollowUpRow["reason"], over: Partial<FollowUpRow> = {}): FollowUpRow => ({
  clientId: id, name: `Client ${id}`, reason, eventDate: "2026-11-01", lastVisitDate: "2026-11-01", usualGapDays: 28, openVisitDate: null, cancelledVisitDate: null, missedVisitDate: null, contact: null, contactAppointmentId: null, contactVisitDate: null, nextVisitDate: null, sourceAppointmentId: APPT, stamp: "v2c0", ...over,
});
const view = (over: Partial<FollowUpView> = {}): FollowUpRead => ({
  access: "granted", ok: true,
  view: {
    todayLocal: "2026-12-22",
    followUp: [row("o", "overdue"), row("n", "no_next_visit"), row("x", "cancelled", { cancelledVisitDate: "2026-12-10" }), row("q", "consultation")],
    hidden: [{ ...row("h", "no_next_visit"), hidden: { until: "2027-01-05" } }],
    paused: [row("p", "paused")], finished: [row("f", "finished")], hiding: "on", hiddenCapped: false, ...over,
  },
});
let root: Root;
let box: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  h.calls = [];
  h.answer = () => Promise.resolve({ ok: true });
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
});
const show = (read: FollowUpRead, params: Record<string, string> = {}) => act(() => root.render(createElement(FollowUpScreen, { read, params: parseFollowUpParams(params) })));
const rows = () => [...box.querySelectorAll("[data-follow-up]")].map((r) => r.getAttribute("data-follow-up"));
const button = (name: string) => [...box.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
const click = (name: string) => act(async () => button(name)!.click());

describe("the list", () => {
  it("gives every client one reason, plain words, and a Rebook link to the calendar for that visit", () => {
    show(view());
    expect(rows()).toEqual(["o", "n", "x", "q"]);
    expect(box.textContent).toContain("Last visit 51 days ago. Usually every 28 days.");
    expect(box.textContent).toContain("Visit on Dec 10, 2026 was cancelled. Last visit Nov 1, 2026.");
    expect(box.querySelector('[aria-label="Rebook Client o"]')!.getAttribute("href")).toBe(`/calendar?view=week&day=2026-12-22&rebook=${APPT}`);
    expect(box.textContent).not.toMatch(/[—–]|NaN|null/);
  });
  it("says whether a client who cancelled online agreed to be contacted", () => {
    const line = (contact: FollowUpRow["contact"]) => {
      show(view({ followUp: [row("x", "cancelled", { cancelledVisitDate: "2026-12-10", contact })] }));
      return box.querySelector("[data-follow-up]")!.textContent;
    };
    expect(line("yes")).toContain("They said it is OK to contact them about it.");
    expect(line("no")).toContain("They did not say it is OK to contact them about it.");
    expect(line("unknown")).toContain("Hone could not find out if it is OK to contact them about it.");
    expect(line(null)).not.toContain("contact");
  });
  it("names the visit the answer is about when the studio cancelled a later one", () => {
    show(view({ followUp: [row("x", "cancelled", { cancelledVisitDate: "2027-01-25", contact: "no", contactAppointmentId: APPT, contactVisitDate: "2026-12-28" })] }));
    expect(box.textContent).toContain("Visit on Jan 25, 2027 was cancelled. They cancelled their visit on Dec 28, 2026 and did not say it is OK to contact them about it. Last visit");
  });
  it("names a missed visit, and never says a missed treatment was not booked", () => {
    show(view({ followUp: [row("q", "consultation", { missedVisitDate: "2026-12-15" }), row("n", "no_next_visit", { missedVisitDate: "2026-12-17" })] }));
    expect(box.textContent).toContain("Consultation on Nov 1, 2026. No treatment visit since. The visit on Dec 15, 2026 was missed.");
    expect(box.textContent).toContain("Last visit Nov 1, 2026. The visit on Dec 17, 2026 was missed.");
    expect(box.textContent).not.toContain("booked since");
  });
  it("filters by reason, and falls back to the whole list for anything else", () => {
    show(view(), { show: "cancelled" });
    expect(rows()).toEqual(["x"]);
    show(view(), { show: "everything" });
    expect(rows()).toHaveLength(4);
  });
  it("never prompts for a paused or finished client", () => {
    for (const s of ["paused", "finished"]) {
      show(view(), { show: s });
      expect(rows()).toHaveLength(1);
      expect(box.querySelector('[aria-label^="Rebook"]')).toBeNull();
      expect(box.querySelectorAll("[data-follow-up] button")).toHaveLength(0);
    }
  });
  it("offers no Paused list before pausing exists, and no Later or Dismiss while the switch is off", () => {
    show(view({ paused: null, hiding: "off", hidden: [] }), { show: "paused" });
    expect(rows()).toHaveLength(4);
    expect(box.textContent).not.toMatch(/Paused|Hidden/);
    expect(button("Dismiss Client o")).toBeUndefined();
    expect(button("Later: Client o")).toBeUndefined();
  });
  it("a failed read says so and offers a retry, with no numbers", () => {
    show({ access: "granted", ok: false, reason: "read_failed" });
    expect(box.querySelector('[role="alert"]')!.textContent).toContain("Could not load clients to follow up");
    expect(box.querySelector("[data-testid^=follow-up-tile]")).toBeNull();
  });
  it("splits a long list into pages and clamps a page past the end", () => {
    show(view({ followUp: Array.from({ length: 30 }, (_, i) => row(`k${i}`, "overdue")) }), { page: "9" });
    expect(rows()).toHaveLength(5);
    expect(box.textContent).toContain("Page 2 of 2");
  });
});

describe("later, dismiss and put back", () => {
  it("hides the row at once, before the server has answered, and can be undone", async () => {
    let finish: (v: { ok: boolean }) => void = () => undefined;
    h.answer = () => new Promise((r) => (finish = r));
    show(view());
    await click("Dismiss Client o");
    expect(rows()).toEqual(["n", "x", "q"]);
    expect(h.calls).toEqual([["dismiss", "o", "v2c0"]]);
    const said = box.querySelector('[data-testid="follow-up-status"]')!;
    expect(said.textContent).toContain("Client o: dismissed");
    expect(document.activeElement).toBe(said);
    await act(async () => finish({ ok: true }));
    h.answer = () => Promise.resolve({ ok: true });
    await click("Undo");
    expect(h.calls.at(-1)).toEqual(["restore", "o"]);
  });
  it("later asks for how long first", async () => {
    show(view());
    const later = button("Later: Client n")!;
    expect(later.getAttribute("aria-expanded")).toBe("false");
    await click("Later: Client n");
    expect(later.getAttribute("aria-expanded")).toBe("true");
    const group = document.getElementById(later.getAttribute("aria-controls")!)!;
    expect(group.hidden).toBe(false);
    await act(async () => [...group.querySelectorAll("button")].find((b) => b.textContent === "1 month")!.click());
    expect(h.calls).toEqual([["later", "n", "v2c0", "one_month"]]);
  });
  it.each([["a refusal", () => Promise.resolve({ ok: false })], ["a lost connection", () => Promise.reject(new Error("offline"))]])("after %s the client is back and the owner is told", async (_n, answer) => {
    h.answer = answer;
    show(view());
    await click("Dismiss Client o");
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(rows()).toHaveLength(4);
    expect(box.querySelector('[role="alert"]')!.textContent).toContain("Could not save that");
    expect(box.textContent).not.toContain("dismissed");
  });
  it.each([["a refusal", () => Promise.resolve({ ok: false })], ["a lost connection", () => Promise.reject(new Error("offline"))]])("when Undo meets %s the owner is told the client is still hidden and can try again", async (_n, answer) => {
    show(view());
    await click("Dismiss Client o");
    h.answer = answer;
    await click("Undo");
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(box.querySelector('[role="alert"]')!.textContent).toBe("Could not put them back. They are still hidden. Try again.");
    h.answer = () => Promise.resolve({ ok: true });
    await click("Undo");
    expect(h.calls.filter(([what]) => what === "restore")).toHaveLength(2);
    expect(box.querySelector('[role="alert"]')).toBeNull();
    expect(button("Undo")).toBeUndefined();
  });
  it("when Put back fails the client stays on the Hidden list and the owner is told so", async () => {
    h.answer = () => Promise.resolve({ ok: false });
    show(view(), { show: "hidden" });
    await click("Put Client h back on the list");
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(rows()).toEqual(["h"]);
    expect(box.querySelector('[role="alert"]')!.textContent).toContain("They are still hidden.");
  });
  it("hidden clients say when they come back and can be put back", async () => {
    show(view(), { show: "hidden" });
    expect(box.textContent).toContain("Back on Jan 5, 2027.");
    await click("Put Client h back on the list");
    expect(h.calls).toEqual([["restore", "h"]]);
  });
});
