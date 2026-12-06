import { describe, expect, it } from "vitest";

import { createSignOutFlight } from "@/app/(app)/signout-flight";

describe("SIGNOUT-02c · one hold, published by either shell", () => {
  it("a single logout raises and lowers it", () => {
    const flight = createSignOutFlight();
    flight.set(true);
    expect(flight.get()).toBe(true);
    flight.set(false);
    expect(flight.get()).toBe(false);
  });

  it("a second reporter settling cannot lower a first that is still running", () => {
    const flight = createSignOutFlight();
    flight.set(true);
    flight.set(true);
    flight.set(false);
    expect(
      flight.get(),
      "one reporter's ending released a hold another was still holding",
    ).toBe(true);
    flight.set(false);
    expect(flight.get()).toBe(false);
  });

  it("never goes negative, so a stray release cannot swallow the next hold", () => {
    const flight = createSignOutFlight();
    flight.set(false);
    flight.set(false);
    expect(flight.get()).toBe(false);

    flight.set(true);
    expect(
      flight.get(),
      "a stray release left the counter below zero and swallowed the next hold",
    ).toBe(true);
  });

  it("publishes every change to its subscribers", () => {
    const flight = createSignOutFlight();
    let notifications = 0;
    const unsubscribe = flight.subscribe(() => {
      notifications += 1;
    });

    flight.set(true);
    flight.set(false);
    expect(notifications, "a change was not published to subscribers").toBe(2);

    unsubscribe();
    flight.set(true);
    expect(notifications, "a change was published after unsubscribing").toBe(2);
  });
});

describe("SIGNOUT-02c · a hold cannot outlive the shell that can release it", () => {
  it("a NEW shell's hold starts clear while an old one is still held", () => {
    const stranded = createSignOutFlight();
    stranded.set(true);
    expect(stranded.get(), "precondition: the old shell is holding").toBe(true);

    const returned = createSignOutFlight();
    expect(
      returned.get(),
      "a shell that never submitted anything inherited a hold it can never clear — its menus are disabled for good",
    ).toBe(false);
  });

  it("neither shell's holds can reach the other", () => {
    const first = createSignOutFlight();
    const second = createSignOutFlight();

    first.set(true);
    expect(second.get(), "a hold leaked forwards into a later shell").toBe(false);

    second.set(true);
    first.set(false);
    expect(
      second.get(),
      "a stranded shell's release lowered a hold a live shell was still holding",
    ).toBe(true);
  });

  it("a stranded shell's subscribers are not notified by a live one", () => {
    const stranded = createSignOutFlight();
    let strandedNotifications = 0;
    stranded.subscribe(() => {
      strandedNotifications += 1;
    });

    const live = createSignOutFlight();
    live.set(true);
    expect(
      strandedNotifications,
      "a live shell's change notified a stranded shell's subscriber",
    ).toBe(0);
  });
});
