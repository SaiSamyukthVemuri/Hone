import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Sam (6 Dec): ordinary pages carry no standing subscription section. A notice appears only when there is something to
// act on (a failed renewal, paused access, a canceled subscription), and it links to Settings, Subscription.
const S = vi.hoisted(() => ({ billing: null as Record<string, unknown> | null }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/subscriptions/owner-billing", () => ({ readOwnerBilling: async () => ({ billing: S.billing, error: false }) }));
import { OwnerBillingNotice } from "@/lib/subscriptions/OwnerBillingNotice";
import { SETTINGS_NAV } from "@/lib/settings/nav-registry";

const render = async () => renderToStaticMarkup((await OwnerBillingNotice({ studioId: "s1", timeZone: "America/Toronto" })) ?? createElement(Fragment));
const base = { plan: "studio", change_id: null, pending: null, canceled_at: null, deadline: null, overdue: false };

beforeEach(() => vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true"));
afterEach(() => vi.unstubAllEnvs());

it("renders nothing for an active subscription, a scheduled cancellation, or no subscription", async () => {
  for (const billing of [null, { ...base, status: "active" }, { ...base, status: "canceling", pending: "cancel" }]) {
    S.billing = billing;
    expect(await render()).toBe("");
  }
});

it("a failed renewal shows the grace-period warning with a link to act on it", async () => {
  S.billing = { ...base, status: "past_due", deadline: "2026-12-13T00:00:00Z" };
  const html = await render();
  expect(html).toContain("Your Hone renewal payment failed");
  expect(html).toContain('href="/settings/subscription"');
  expect(html).toContain("Update payment");
  expect(html).not.toContain("Hone subscription<");
});

it("paused and canceled access say so and link to the subscription", async () => {
  S.billing = { ...base, status: "paused", deadline: "2026-12-01T00:00:00Z" };
  expect(await render()).toContain("New bookings and charts are paused until payment is received.");
  S.billing = { ...base, status: "canceled", canceled_at: "2026-12-01T00:00:00Z" };
  const html = await render();
  expect(html).toContain("New bookings and chart entries are paused because the subscription was canceled.");
  expect(html).toContain("Restart subscription");
  expect(html).toContain('href="/settings/subscription"');
});

it("Settings names the page Subscription", () => {
  const entry = SETTINGS_NAV.find((e) => e.id === "subscription")!;
  expect(entry.label).toBe("Subscription");
  expect(entry.href).toBe("/settings/subscription");
});
