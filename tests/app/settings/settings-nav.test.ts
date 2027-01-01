import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/booking/new-client-admission", () => ({
  getNewClientAdmissionMode: async () => ({ ok: true, mode: "open", source: "persisted" }),
}));
vi.mock("@/lib/booking/new-client-waitlist-durability-bridge", () => ({
  newClientWaitlistCommitIsDurable: () => false,
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/waitlist/operator-queue-presence", () => ({
  hasActiveWaitlistEntries: async () => false,
}));
import { resolveSettingsNav, resolveSettingsNavWithReachable, type SettingsNavEntry } from "@/lib/settings/nav";
import { buildSettingsOverview } from "@/lib/settings/overview";
import { SETTINGS_NAV } from "@/lib/settings/nav-registry";
import { NAV_ENTRIES, isNavEntryVisible, matchNavEntries } from "@/lib/search/navigation-registry";
import type { Studio } from "@/lib/types/database";
const enabled = vi.hoisted(() => vi.fn<(id: string) => Promise<boolean>>().mockResolvedValue(false));
vi.mock("@/lib/billing/tax/settings-card-server", () => ({ studioTaxesEnabled: enabled }));
const studio = { id: "s", slug: "x" } as unknown as Studio;
const hrefs = async (role: "owner" | "practitioner") =>
  (await resolveSettingsNav(SETTINGS_NAV, { role, studio })).flatMap((i) =>
    i.children.length ? i.children.map((c) => c.href) : [i.href],
  );
describe("settings nav registry", () => {
  it("shows Payments → Taxes only for owners in the studio rollout", async () => {
    enabled.mockResolvedValueOnce(true);
    const items = await resolveSettingsNav(SETTINGS_NAV, { role: "owner", studio });
    const sections = buildSettingsOverview(items, { isOwner: true, googleCalendarEnabled: false });
    const tabs = sections.find((section) => section.name === "Payments & fees")?.links;
    expect(tabs?.[1]).toMatchObject({ label: "Country & currency", href: "/settings/payments/country" });
    expect(tabs?.[2]).toMatchObject({ label: "Taxes", href: "/settings/payments/taxes" });
    expect(enabled).toHaveBeenCalledWith(studio.id);
    expect(await hrefs("owner")).not.toContain("/settings/payments/taxes");
    enabled.mockClear();
    expect(await hrefs("practitioner")).not.toContain("/settings/payments/taxes");
    expect(enabled).not.toHaveBeenCalled();
  });
  it("HON-108: Getting started is in Settings for owners only, whatever the setup state", async () => {
    const entry = SETTINGS_NAV.find((e) => e.id === "getting-started");
    expect(entry?.href).toBe("/getting-started");
    expect(entry?.roles).toEqual(["owner"]);
    expect(entry?.visibleWhen).toBeUndefined();
    expect(await hrefs("owner")).toContain("/getting-started");
    expect(await hrefs("practitioner")).not.toContain("/getting-started");
  });
  it("HON-108: staff search still finds Getting started, unchanged by the owner-only Settings link", () => {
    const search = NAV_ENTRIES.find((e) => e.id === "getting-started");
    expect(search?.visibility).toBe("practitioner");
    const staff = { isOwner: false, googleCalendarEnabled: false };
    expect(search && isNavEntryVisible(search, staff)).toBe(true);
    expect(matchNavEntries("getting started", staff).map((m) => m.entry.href)).toContain("/getting-started");
    expect(matchNavEntries("", staff).map((m) => m.entry.href)).toContain("/getting-started");
  });
  it("an owner sees every studio view, including Marketing & analytics", async () => {
    const owner = await hrefs("owner");
    for (const h of [
      "/settings/profile",
      "/settings/calendar/display",
      "/settings/studio/details",
      "/settings/studio/email",
      "/settings/studio/text-messages",
      "/settings/studio/client-self-service",
      "/settings/forms/postcare",
      "/settings/forms/intake-preview",
      "/settings/forms/cancellation-policy",
      "/settings/team",
      "/settings/booking/link",
      "/settings/booking/window",
      "/settings/availability",
      "/settings/services",
      "/settings/machines",
      "/settings/consent",
      "/settings/payments/setup",
      "/settings/payments/card-on-file",
      "/settings/payments/fees",
      "/settings/integrations/google-calendar",
      "/settings/integrations/text-messaging",
      "/settings/integrations/marketing",
      "/settings/import",
      "/settings/data",
    ]) {
      expect(owner).toContain(h);
    }
  });
  it("a practitioner is never handed an owner-only view", async () => {
    const practitioner = await hrefs("practitioner");
    for (const h of [
      "/settings/calendar/display",
      "/settings/studio/details",
      "/settings/team",
      "/settings/booking/link",
      "/waitlist",
      "/settings/availability",
      "/settings/services",
      "/settings/machines",
      "/settings/consent",
      "/settings/payments/setup",
      "/settings/integrations/google-calendar",
      "/settings/integrations/marketing",
      "/settings/forms/postcare",
      "/settings/forms/cancellation-policy",
      "/settings/forms/intake-preview",
      "/settings/import",
      "/settings/data",
    ]) {
      expect(practitioner).not.toContain(h);
    }
    expect(practitioner).toContain("/settings/profile");
    expect(practitioner.filter((h) => h.startsWith("/settings/forms"))).toEqual([]);
  });
  it("HON-44: a practitioner gets no Forms & postcare group; the owner keeps all three views", async () => {
    const items = await resolveSettingsNav(SETTINGS_NAV, { role: "practitioner", studio });
    expect(items.find((i) => i.id === "forms")).toBeUndefined();
    const owner = await resolveSettingsNav(SETTINGS_NAV, { role: "owner", studio });
    expect(owner.find((i) => i.id === "forms")?.children.map((c) => c.id)).toEqual([
      "forms-postcare",
      "forms-intake-preview",
      "forms-cancellation-policy",
    ]);
  });
  it("a group opens at its first visible view", async () => {
    const owner = await resolveSettingsNav(SETTINGS_NAV, { role: "owner", studio });
    const forms = owner.find((i) => i.id === "forms");
    expect(forms?.href).toBe("/settings/forms/postcare");
    const practitioner = await resolveSettingsNav(SETTINGS_NAV, { role: "practitioner", studio });
    expect(practitioner.find((i) => i.id === "forms")).toBeUndefined();
  });
  it("with no Calendar slot, a practitioner has no Calendar group (no placeholder)", async () => {
    const practitioner = await resolveSettingsNav(SETTINGS_NAV, { role: "practitioner", studio });
    expect(practitioner.find((i) => i.id === "calendar")).toBeUndefined();
  });
  it("flat pages have no dropdown", async () => {
    const owner = await resolveSettingsNav(SETTINGS_NAV, { role: "owner", studio });
    for (const id of ["team", "availability", "services", "machines", "consent", "import", "data"]) {
      expect(owner.find((i) => i.id === id)?.children).toEqual([]);
    }
  });
  it("every view route sits under its group's base, and routes are unique", async () => {
    const owner = await resolveSettingsNav(SETTINGS_NAV, { role: "owner", studio });
    const seen: string[] = [];
    for (const g of owner.filter((i) => i.children.length)) {
      for (const c of g.children) {
        if (g.id !== "profile") expect(c.href.startsWith(`${g.base}/`)).toBe(true);
        seen.push(c.href);
      }
    }
    expect(new Set(seen).size).toBe(seen.length);
  });
  it("every old-hash redirect lands on a real rail route", async () => {
    const { SETTINGS_HASH_REDIRECTS } = await import("@/lib/settings/redirects");
    const owner = new Set(await hrefs("owner"));
    for (const [hash, target] of Object.entries(SETTINGS_HASH_REDIRECTS)) {
      expect(owner.has(target), `#${hash} -> ${target}`).toBe(true);
    }
  });
  it("entry ids and hrefs are unique", () => {
    const ids = SETTINGS_NAV.map((e) => e.id);
    const paths = SETTINGS_NAV.map((e) => e.href);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(paths).size).toBe(paths.length);
  });
});
describe("resolveSettingsNav", () => {
  const entry = (over: Partial<SettingsNavEntry>): SettingsNavEntry => ({
    id: "e",
    group: "studio",
    label: "E",
    href: "/settings/e",
    roles: ["owner", "practitioner"],
    order: 1,
    ...over,
  });
  it("checks independent links once while a parent is pending, then keeps registry order on ties", async () => {
    const parent = Promise.withResolvers<boolean>();
    const checkParent = vi.fn(() => parent.promise);
    const checkChild = vi.fn(() => true);
    const checkOther = vi.fn(async () => true);
    const checkTaxes = vi.fn(async () => true);
    const pending = resolveSettingsNav([
      entry({ id: "first", visibleWhen: checkParent, children: [
        { id: "child", label: "Child", href: "/first/child", visibleWhen: checkChild },
      ] }),
      entry({ id: "other", visibleWhen: checkOther }),
      entry({ id: "payments", children: [
        { id: "taxes", label: "Taxes", href: "/payments/taxes", visibleWhen: checkTaxes },
      ] }),
    ], { role: "owner", studio });

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(checkOther).toHaveBeenCalledOnce();
    expect(checkTaxes).toHaveBeenCalledOnce();
    expect(checkChild).not.toHaveBeenCalled();
    parent.resolve(true);
    expect((await pending).map((item) => item.id)).toEqual(["first", "other", "payments"]);
    for (const check of [checkParent, checkChild, checkOther, checkTaxes]) expect(check).toHaveBeenCalledOnce();
  });
  it("isolates failed checks, skips ineligible children and keeps only reachable hidden pages", async () => {
    const excluded = vi.fn(() => true);
    const reject = async () => { throw new Error("offline"); };
    const child = { id: "child", label: "Child", href: "/child", visibleWhen: excluded };
    const { items, reachable } = await resolveSettingsNavWithReachable([
      entry({ id: "hidden", order: 2, visibleWhen: reject }),
      entry({ id: "disabled", visibleWhen: reject, reachableWhenHidden: false }),
      entry({ id: "closed", visibleWhen: reject, children: [child] }),
      entry({ id: "excluded", roles: ["practitioner"], children: [child] }),
      entry({ id: "empty", children: [{ ...child, roles: ["practitioner"] }] }),
      entry({ id: "second", order: 1, visibleWhen: () => false }),
      entry({ id: "group", href: "/group", children: [
        { ...child, visibleWhen: reject },
        { id: "one", label: "One", href: "/group/one", visibleWhen: async () => true },
        { id: "two", label: "Two", href: "/group/two" },
      ] }),
    ], { role: "owner", studio });

    expect(excluded).not.toHaveBeenCalled();
    expect(reachable.map((item) => item.id)).toEqual(["hidden", "second"]);
    expect(items).toMatchObject([{
      id: "group", base: "/group", href: "/group/one", children: [{ id: "one" }, { id: "two" }],
    }]);
  });
  it("a visibleWhen that throws hides the entry (fails closed)", async () => {
    const out = await resolveSettingsNav(
      [
        entry({
          visibleWhen: () => {
            throw new Error("flag read failed");
          },
        }),
      ],
      { role: "owner", studio },
    );
    expect(out).toEqual([]);
  });
  it("visibleWhen is not consulted for a role the static list excludes", async () => {
    const visibleWhen = vi.fn(async () => true);
    const out = await resolveSettingsNav([entry({ roles: ["owner"], visibleWhen })], {
      role: "practitioner",
      studio,
    });
    expect(out).toEqual([]);
    expect(visibleWhen).not.toHaveBeenCalled();
  });
  it("orders by group, then order, then registry position", async () => {
    const out = await resolveSettingsNav(
      [
        entry({ id: "b", href: "/b", group: "studio", order: 2 }),
        entry({ id: "a", href: "/a", group: "studio", order: 1 }),
        entry({ id: "p", href: "/p", group: "personal", order: 9 }),
        entry({ id: "s", href: "/s", group: "setup", order: 9 }),
      ],
      { role: "owner", studio },
    );
    expect(out.map((i) => i.id)).toEqual(["s", "p", "a", "b"]);
  });
});
