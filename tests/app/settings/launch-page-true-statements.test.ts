import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const S = vi.hoisted(() => ({ studio: {} as Record<string, unknown> }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: { role: "owner", calendar_feed_token_hash: null }, studio: S.studio }),
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://example.test" }));
vi.mock("@/lib/booking/new-client-readiness", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getNewClientReadiness: async () => ({
    status: "not_ready",
    blockers: [{ key: "availability", label: "No open day in the weekly availability.", href: "/settings/availability" }],
    nextStep: null,
    unavailable: [],
  }),
}));
const { default: LaunchChecklistPage } = await import("@/app/(app)/settings/launch/page");
const { bookingCardPolicyCopy } = await import("@/lib/payments/payment-status-presenter");

const text = async () =>
  renderToStaticMarkup((await LaunchChecklistPage()) as ReactElement).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

beforeEach(() => {
  S.studio = { id: "s", name: "Synthetic Studio", slug: "synthetic", send_confirmation_emails: true };
});

describe("the launch checklist says what is true for this studio", () => {
  it.each([
    ["every booking needs a card", { booking_all_card_mode: "live" }, /Every new booking requires an authorized card/],
    ["first visits need a card", { booking_steps_v6_enabled: true, booking_card_policy: "required" }, /First visits require an authorized card/],
    ["a card is optional", { booking_steps_v6_enabled: true, booking_card_policy: "optional" }, /Clients can choose whether to save a card/],
  ])("%s: the card row and the notice both say so", async (_name, settings, expected) => {
    Object.assign(S.studio, settings);
    const page = await text();
    expect(page.match(new RegExp(expected, "g"))).toHaveLength(2);
    expect(page).not.toMatch(/card collection is off/i);
    expect(page).not.toMatch(/can still book without entering a card/i);
  });

  it("a studio that collects no card at booking still reads that it is off", async () => {
    expect((await text()).match(/Booking-time card collection is off\. Clients can still book without entering a card\./g)).toHaveLength(2);
  });

  it("a card policy left over from before the new booking steps is ignored, as it is on the Payments page", () => {
    expect(bookingCardPolicyCopy({ booking_steps_v6_enabled: false, booking_card_policy: "required" })).toBeNull();
  });

  it("does not promise that booking works while a listed step is stopping it", async () => {
    const page = await text();
    expect(page).toMatch(/Open at least one weekday/);
    expect(page).not.toMatch(/regardless of these statuses/i);
  });

  it("still says the checklist charges nobody", async () => {
    expect(await text()).toMatch(/Nothing on this checklist charges anyone\./);
  });
});
