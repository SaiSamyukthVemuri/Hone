// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describePair, findDuplicatePairs, SHARED_NUMBER_LIMIT, type ReviewClient } from "@/lib/clients/duplicate-review";
import type { DuplicateRead, DuplicateView } from "@/lib/clients/duplicate-review-read";

type Answer = { ok: true } | { ok: false; code: string };
const h = vi.hoisted(() => ({ answer: (): Promise<Answer> => Promise.resolve({ ok: true }), calls: [] as unknown[][] }));
vi.mock("server-only", () => ({}));
vi.mock("next/link", async () => {
  const { createElement: el } = await import("react");
  return { default: ({ href, children, prefetch: _p, ...rest }: { href: string; prefetch?: boolean; children?: unknown }) => el("a", { href, ...rest }, children as never), useLinkStatus: () => ({ pending: false }) };
});
vi.mock("@/app/(app)/clients/duplicates/actions", () => ({
  keepSeparateAction: (...a: unknown[]) => (h.calls.push(["keep", ...a]), h.answer()),
  reviewAgainAction: (...a: unknown[]) => (h.calls.push(["again", ...a]), h.answer()),
}));
const { DuplicatesScreen } = await import("@/app/(app)/clients/duplicates/duplicate-screen");

const A = "0b0e6c1e-0000-4000-8000-000000000001";
const B = "0b0e6c1e-0000-4000-8000-000000000002";
const client = (id: string, over: Partial<ReviewClient> = {}): ReviewClient => ({ id, name: "Ana Lee", preferred_name: null, phone: "416 555 0100", sms_phone: "+14165550100", email: null, date_of_birth: "1990-01-02", created_at: "2026-03-03T15:00:00Z", ...over });
const pair = describePair(client(A, { email: "ana.lee@example.com" }), client(B, { created_at: "2026-11-09T15:00:00Z" }))!;
const read = (over: Partial<DuplicateView> = {}): DuplicateRead => ({
  access: "granted", ok: true,
  view: { show: "review", page: 1, pageCount: 1, pairs: [pair], counts: { review: 1, separate: 0 }, sharedNumbers: [], lastVisits: new Map([[A, "2026-12-01T15:00:00Z"]]), nextVisits: new Map([[A, "2027-01-05T15:00:00Z"]]), remembering: "on", rememberedCapped: false, ...over },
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
const show = (r: DuplicateRead) => act(() => root.render(createElement(DuplicatesScreen, { read: r, params: { show: "review", page: 1 }, timeZone: "America/Toronto" })));
const button = (name: string) => [...box.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
const click = (name: string) => act(async () => button(name)!.click());
const cells = (label: string) => [...box.querySelectorAll("tbody tr")].find((r) => r.querySelector("th")!.textContent!.startsWith(label))?.textContent;

describe("a pair, side by side", () => {
  it("shows masked details for both records and what matches", () => {
    show(read());
    expect(cells("Phone")).toBe("PhoneSameEnds in 0100Ends in 0100");
    expect(cells("Date of birth")).toBe("Date of birthSameBorn 1990Born 1990");
    expect(cells("Email")).toContain("Cannot compare");
    expect(cells("Added")).toBe("AddedMar 3, 2026Nov 9, 2026");
    expect(cells("Last visit")).toBe("Last visitDec 1, 2026None");
    expect(box.innerHTML).not.toMatch(/ana\.lee|416|01-02/);
    expect(box.textContent).not.toMatch(/[—–]|NaN|null|undefined/);
  });
  it("tells two identical names apart in the links", () => {
    show(read());
    expect([...box.querySelectorAll("thead a")].map((a) => [a.getAttribute("aria-label"), a.getAttribute("href")])).toEqual([
      ["Open Ana Lee, added Mar 3, 2026", `/clients/${A}`],
      ["Open Ana Lee, added Nov 9, 2026", `/clients/${B}`],
    ]);
  });
  it("does not offer to archive the record with the history and email when the new one has the booking", () => {
    show(read({ lastVisits: new Map([[A, "2026-03-05T15:00:00Z"]]), nextVisits: new Map([[B, "2027-01-05T15:00:00Z"]]) }));
    expect(box.querySelector('a[href*="#client-archive"]')).toBeNull();
    expect(cells("Not needed?")).toBe("Not needed?Has the visit historyHas a visit booked");
    expect(box.textContent).toContain("Neither can be archived yet.");
  });
  it("explains why neither is offered when the history and the email are on different records", () => {
    show(read({ lastVisits: new Map([[B, "2026-03-05T15:00:00Z"]]), nextVisits: new Map() }));
    expect(cells("Not needed?")).toBe("Not needed?Has the only emailHas the visit history");
    expect(box.textContent).toContain("Open both before you archive one.");
  });
  it("gives steps Hone can carry out", () => {
    show(read());
    const steps = [...box.querySelectorAll("ol li")].map((li) => li.textContent).join(" ");
    expect(steps).not.toMatch(/move any booked visit/i);
    expect(steps).toContain("Hone cannot move it");
    expect(steps).toContain("Take it off the other record first");
    expect(steps).toContain("keep the record that already has it");
    expect(box.textContent).not.toContain("an email is never the reason");
    expect(box.textContent).toContain("first visit online with an email saved on another client");
  });
  it("offers Archive only for a record known to have no visit booked", () => {
    show(read());
    expect([...box.querySelectorAll('a[href*="#client-archive"]')].map((a) => a.getAttribute("href"))).toEqual([`/clients/${B}/edit#client-archive`]);
    expect(cells("Not needed?")).toContain("Has a visit booked");
    show(read({ nextVisits: null }));
    expect(box.querySelector('a[href*="#client-archive"]')).toBeNull();
    expect(cells("Next visit")).toBe("Next visitCould not checkCould not check");
    expect(box.textContent).not.toContain("Has a visit booked");
    expect(cells("Not needed?")).toContain("Could not check visits");
    expect(box.textContent).not.toContain("Neither can be archived yet.");
  });
  it("never offers to archive someone who is often family", () => {
    const family = describePair(client(A, { name: "Pat Roe" }), client(B, { name: "Cody Roe", date_of_birth: "2012-05-06" }))!;
    show(read({ pairs: [family], nextVisits: new Map() }));
    expect(box.textContent).toContain("Often family");
    expect(box.querySelector('a[href*="#client-archive"]')).toBeNull();
    expect(cells("Not needed?")).toBeUndefined();
  });
  it("never offers a merge", () => {
    show(read());
    expect([...box.querySelectorAll("a,button")].map((e) => e.textContent).join(" ")).not.toMatch(/merge|combine|join/i);
  });
});

describe("Keep separate", () => {
  const KEEP = "Keep Ana Lee and Ana Lee separate";
  it("sends what the owner saw, takes the pair off the list and can be undone", async () => {
    let finish = (_: Answer) => {};
    h.answer = () => new Promise((r) => (finish = r));
    show(read());
    await click(KEEP);
    expect(h.calls).toEqual([["keep", A, B, "phone.name.dob"]]);
    expect(box.querySelector("[data-duplicate]")).toBeNull();
    expect(document.activeElement).toBe(box.querySelector('[data-testid="duplicate-status"]'));
    await act(async () => finish({ ok: true }));
    expect(box.querySelector('[data-testid="duplicate-status"]')!.textContent).toContain("kept separate");
    h.answer = () => Promise.resolve({ ok: true });
    await click("Undo");
    expect(h.calls.at(-1)).toEqual(["again", A, B]);
  });
  it("puts the pair back and says so when it was not saved", async () => {
    for (const [answer, words] of [
      [() => Promise.resolve({ ok: false, code: "unavailable" } as const), "Could not save that."],
      [() => Promise.reject(new Error("offline")), "Could not save that."],
      [() => Promise.resolve({ ok: false, code: "changed" } as const), "changed after you opened this page"],
    ] as Array<[() => Promise<Answer>, string]>) {
      h.answer = answer;
      show(read());
      await click(KEEP);
      expect(box.querySelector('[role="alert"]')!.textContent).toContain(words);
      expect(box.querySelectorAll("[data-duplicate]")).toHaveLength(1);
      expect(button("Undo")).toBeUndefined();
    }
  });
  it("keeps Undo within reach when the undo itself fails", async () => {
    show(read());
    await click(KEEP);
    h.answer = () => Promise.resolve({ ok: false, code: "unavailable" });
    await click("Undo");
    expect(box.querySelector('[role="alert"]')!.textContent).toContain("Could not put the pair back.");
    expect(button("Undo")).toBeDefined();
  });
  it("lists kept pairs with Review again", async () => {
    show(read({ show: "separate", counts: { review: 0, separate: 1 } }));
    expect(button(KEEP)).toBeUndefined();
    await click("Review Ana Lee and Ana Lee again");
    expect(h.calls).toEqual([["again", A, B]]);
  });
  it("is not offered when Hone cannot remember it", () => {
    for (const remembering of ["off", "unavailable"] as const) {
      show(read({ remembering }));
      expect(box.querySelectorAll("[data-duplicate]")).toHaveLength(1);
      expect(box.querySelectorAll("button")).toHaveLength(0);
      expect(box.textContent!.includes("Could not read which pairs you kept separate")).toBe(remembering === "unavailable");
      expect(box.textContent).not.toContain("Keep separate only changes");
    }
  });
});

describe("the other states", () => {
  it("refuses, fails and is empty in plain words", () => {
    show({ access: "refused" });
    expect(box.textContent).toBe("Only studio owners can review possible duplicates.");
    show({ access: "granted", ok: false });
    expect(box.querySelector('[role="alert"]')!.textContent).toContain("Could not check for duplicates");
    show(read({ pairs: [], counts: { review: 0, separate: 0 } }));
    expect(box.textContent).toContain("No possible duplicates");
  });
  it("names the clients on a number many people use, without the number", () => {
    show(read({ pairs: [], counts: { review: 0, separate: 0 }, sharedNumbers: [{ lastFour: "0199", clients: [client(A), client(B, { name: "Bo Diaz" })] }] }));
    expect(box.textContent).toContain("Number ending in 0199: 2 clients");
    expect(box.querySelector(`a[href="/clients/${B}"]`)!.textContent).toBe("Bo Diaz");
    expect(box.innerHTML).not.toContain("416");
  });
  it("sends no full phone, email or birthday to the browser, not even as a list key", () => {
    const crowd = Array.from({ length: SHARED_NUMBER_LIMIT + 1 }, (_, i) => client(`0b0e6c1e-0000-4000-8000-00000000010${i}`, { name: `Walk-in ${i}`, phone: "416 555 0199", sms_phone: "+14165550199" }));
    const booked = client(B, { phone: null, sms_phone: null, pending_email: "ana.lee@example.com", first_visit_isolated_at: "2026-12-20", first_visit_match_client_id: A });
    const { pairs, sharedNumbers } = findDuplicatePairs([client(A, { email: "ana.lee@example.com" }), booked, ...crowd]);
    const tree = JSON.stringify(DuplicatesScreen({ read: read({ pairs, sharedNumbers }), params: { show: "review", page: 1 }, timeZone: "America/Toronto" }));
    expect(tree).toContain("Number ending in 0199: 7 clients");
    expect(tree).toContain('"key":');
    expect(tree).toContain("Booked with");
    expect(tree).not.toMatch(/416|ana\.lee|1990-01-02/);
  });
});
