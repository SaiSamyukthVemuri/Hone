import { describe, expect, it } from "vitest";
import { publicAnswer, type PublicMenu } from "../lib/concierge/public-answer";

const service = { studioId: "s", name: "Consult", price_cents: 0, default_duration_minutes: 15 };
const menu: PublicMenu = {
  studioId: "s", slug: "test-studio", surface: "booking_form", currency: "CAD", services: [service],
};

describe("public voice and chat answers", () => {
  it("uses the actual public entry path without claiming a confirmed booking", () => {
    expect(publicAnswer("s", menu, "new-client")).toEqual({
      kind: "check-availability", path: "/book/test-studio",
    });
    expect(publicAnswer("s", { ...menu, surface: "waitlist_journey" }, "new-client"))
      .toEqual({ kind: "join-waitlist", path: "/book/test-studio" });
    expect(publicAnswer("s", { ...menu, surface: "closed_notice" }, "new-client"))
      .toEqual({ kind: "closed" });
  });

  it("returns only public fields and distinguishes free from unknown", () => {
    const extra = { ...service, internal: "private" };
    expect(publicAnswer("s", { ...menu, services: [extra, { ...service, price_cents: null }] },
      "service-menu")).toEqual({ kind: "menu", services: [
      { name: "Consult", price: expect.stringMatching(/^CAD\s0\.00$/), minutes: 15 },
      { name: "Consult", price: null, minutes: 15 },
    ] });
  });

  it("hands off unknown topics, writes and clinical requests", () => {
    for (const topic of ["treatment-settings", "reschedule", "last-visit", { slug: "other" }]) {
      expect(publicAnswer("s", menu, topic)).toEqual({ kind: "staff" });
    }
  });

  it("never returns a partial menu on bad data or a mixed studio read", () => {
    for (const change of [{ studioId: "other" }, { price_cents: -1 }, { default_duration_minutes: 0 }]) {
      expect(publicAnswer("s", { ...menu, services: [service, { ...service, ...change }] },
        "service-menu")).toEqual({ kind: "staff" });
    }
  });

  it("fails closed on invalid or missing routing information", () => {
    for (const snapshot of [null, { ...menu, studioId: "other" }, { ...menu, slug: "../x" },
      { ...menu, surface: "setup_notice" as const }, { ...menu, surface: "unknown_notice" as const }]) {
      expect(publicAnswer("s", snapshot, "new-client")).toEqual({ kind: "staff" });
    }
  });
});
