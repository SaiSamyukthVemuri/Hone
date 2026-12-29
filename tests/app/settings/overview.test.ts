import { createElement, type ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import SettingsIndexPage from "@/app/(app)/settings/page";
import { resolveSettingsNav } from "@/lib/settings/nav";
import { SETTINGS_NAV } from "@/lib/settings/nav-registry";
import { buildSettingsOverview } from "@/lib/settings/overview";
import type { Studio } from "@/lib/types/database";
import type { OverviewSection } from "@/lib/settings/overview";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/booking/new-client-admission", () => ({
  getNewClientAdmissionMode: async () => ({ ok: true, mode: "closed", source: "persisted" }),
}));
vi.mock("@/lib/booking/new-client-waitlist-durability-bridge", () => ({ newClientWaitlistCommitIsDurable: () => false }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/waitlist/operator-queue-presence", () => ({ hasActiveWaitlistEntries: async () => false }));
const studio = { id: "studio-1", slug: "synthetic" } as Studio;
const viewer = { role: "owner" };
const rendered: { href: string; prefetch?: boolean }[] = [];
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({ practitioner: viewer, studio }),
}));
vi.mock("@/lib/booking/new-client-readiness", () => ({
  getNewClientReadiness: async () => ({ status: "unknown", unavailable: [] }),
}));
vi.mock("@/lib/booking/studio-wide-availability", () => ({ getStudioWideDefaultsSafe: async () => [] }));
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: string; prefetch?: boolean; children: ReactNode }) => {
    rendered.push({ href, prefetch });
    return createElement("a", { href }, children);
  },
  useLinkStatus: () => ({ pending: false }),
}));
async function renderOverview(role: "owner" | "practitioner") {
  viewer.role = role;
  rendered.length = 0;
  const stream = await renderToReadableStream(await SettingsIndexPage());
  await stream.allReady;
  return rendered.filter(link => link.prefetch == null).map(link => link.href);
}
const links = (sections: OverviewSection[]) => sections.flatMap((section) => section.links);
describe("Settings overview", () => {
  it("keeps the booking shortcuts warm and defers the owner directory headings and links", async () => {
    expect(await renderOverview("owner")).toEqual([
      "/settings/booking/link#admission-options", "/settings/availability#weekly-hours",
    ]);
    expect(rendered.filter(link => link.href === "/settings/services").map(link => link.prefetch)).toEqual([false, false]);
    expect(rendered).toContainEqual({ href: "/settings/machines", prefetch: false });
  });
  it("keeps the single practitioner category eligible for prefetch", async () => {
    expect(await renderOverview("practitioner")).toEqual(["/settings/profile", "/settings/profile", "/settings/sounds"]);
  });
  it("offers the exact visible owner paths and their search vocabulary", async () => {
    const items = await resolveSettingsNav(SETTINGS_NAV, { role: "owner", studio });
    const sections = buildSettingsOverview(items, { isOwner: true, googleCalendarEnabled: false });
    const results = links(sections);
    const urls = results.map((l) => l.href);
    const reachable = results.flatMap((l) => [l.href, ...(l.controls ?? []).map((c) => c.href)]);
    for (const item of items) {
      for (const leaf of item.children.length ? item.children : [item]) expect(reachable).toContain(leaf.href);
    }
    expect(results.find((l) => l.href === "/settings/services")?.keywords).toContain("colour picker");
    expect(results.find((l) => l.href === "/settings/booking/window")?.keywords).toContain("buffer");
    expect(urls).not.toContain("/waitlist");
    expect(urls).not.toContain("/settings/profile#google-calendar");
    const controls = results.flatMap((link) => link.controls ?? []);
    expect(controls.find((link) => link.href === "/settings/availability#special-hours")?.keywords).toContain("holiday hours");
    expect(controls.find((link) => link.href === "/settings/team#invite-practitioner")?.keywords).toContain("add staff");
    const destinations = [...urls, ...controls.map((control) => control.href)];
    expect(new Set(destinations).size).toBe(destinations.length);
    expect(sections.map(({ name }) => name)).not.toContain("Other settings");
  });
  it("has one Text messages entry, found by what it sends", async () => {
    const items = await resolveSettingsNav(SETTINGS_NAV, { role: "owner", studio });
    const messages = buildSettingsOverview(items, { isOwner: true, googleCalendarEnabled: false }).find((s) => s.name === "Messages")!;
    expect(messages.links.map((l) => l.label)).toEqual(["Email notifications", "Text messages"]);
    const texts = messages.links.find((l) => l.label === "Text messages")!;
    expect(texts.href).toBe("/settings/integrations/text-messaging");
    expect(texts.controls).toEqual([]);
    expect(texts.keywords).toContain("text reminders");
    expect(JSON.stringify(messages)).not.toContain("/settings/studio/text-messages");
  });
  it("only ships role-visible pages and search vocabulary, including flag-gated personal integrations", async () => {
    const items = await resolveSettingsNav(SETTINGS_NAV, { role: "practitioner", studio });
    const sections = buildSettingsOverview(items, { isOwner: false, googleCalendarEnabled: false });
    const urls = links(sections).map((l) => l.href);
    expect(urls.sort()).toEqual(["/settings/profile", "/settings/profile#calendar-feed", "/settings/sounds"]);
    expect(sections.map(({ name }) => name)).not.toContain("Client forms & care");
    expect(JSON.stringify(sections)).not.toMatch(/Stripe setup|Payments & fees|settings\/team|colour picker|google-calendar/);
    expect(links(buildSettingsOverview(items, { isOwner: false, googleCalendarEnabled: true })).map((l) => l.href))
      .toContain("/settings/profile#google-calendar");
  });
});
