import { describe, expect, it } from "vitest";
import { dismissAll, toastIds, toastText, visibleToastIds } from "@/lib/notifications/toast";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

describe("which arrivals the toast announces", () => {
  it("every arrival not yet dismissed", () => {
    expect(toastIds([A, B], [])).toEqual([A, B]);
  });
  it("nothing once all of them are dismissed", () => {
    expect(toastIds([A, B], dismissAll([], [A, B]))).toEqual([]);
  });
  it("only the event that arrived after a dismissal", () => {
    expect(toastIds([A, B, C], dismissAll([], [A, B]))).toEqual([C]);
  });
  it("a repeated id is announced once", () => {
    expect(toastIds([A, A, B], [])).toEqual([A, B]);
  });
  it("dismissing twice keeps one entry per id", () => {
    expect(dismissAll(dismissAll([], [A]), [A, B])).toEqual([A, B]);
  });
});

describe("the toast's words", () => {
  it.each([
    [1, "1 new notification"],
    [2, "2 new notifications"],
    [50, "50 new notifications"],
  ])("%i reads %s", (n, text) => {
    expect(toastText(n)).toBe(text);
  });
});

describe("when the toast stops showing without the dismiss button", () => {
  const live = { onNotificationsPage: false, persistedUnread: 2 };
  it("shows undismissed arrivals while unread notifications remain", () => {
    expect(visibleToastIds([A, B], [], live)).toEqual([A, B]);
  });
  it("hides on the notifications page, where the list itself shows them", () => {
    expect(visibleToastIds([A, B], [], { ...live, onNotificationsPage: true })).toEqual([]);
  });
  it("hides once nothing is unread (marked read here or in another tab)", () => {
    expect(visibleToastIds([A, B], [], { ...live, persistedUnread: 0 })).toEqual([]);
  });
  it("still respects dismissals", () => {
    expect(visibleToastIds([A, B, C], [A, B], live)).toEqual([C]);
  });
});
