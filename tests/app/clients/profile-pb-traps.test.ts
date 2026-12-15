import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (p: string) => readFileSync(p, "utf8");
const PAGE = read("app/(app)/clients/[id]/page.tsx");
function tabBlock(open: string): string {
  const i = PAGE.indexOf(open);
  expect(i, open).toBeGreaterThan(-1);
  const rest = PAGE.slice(i + open.length);
  const next = rest.search(/\n      \{activeTab === "/);
  return PAGE.slice(i, next === -1 ? undefined : i + open.length + next);
}
describe("Billing is owner-only on the server (card, authorization, pricing)", () => {
  it("every card-on-file / authorization / pricing control sits inside the owner Billing block", () => {
    // The controls moved into BillingTab, which the page mounts only inside the owner Billing block.
    const billing = tabBlock('{activeTab === "billing" && isOwner && (');
    expect(PAGE.split("<BillingTab").length - 1).toBe(1);
    expect(billing).toContain("<BillingTab");
    const tab = read("app/(app)/clients/[id]/_profile/tabs/BillingTab.tsx");
    const otherTabs = ["PhotosTab", "HealthTab", "MessagesTab", "SessionsTab"]
      .map((f) => read(`app/(app)/clients/[id]/_profile/tabs/${f}.tsx`))
      .join("\n");
    for (const needle of ["<PaymentMethodCard", "<AddPricingForm", "cardAuthTemplate"]) {
      expect(tab, needle).toContain(needle);
      expect(PAGE, needle).not.toContain(needle);
      expect(otherTabs, needle).not.toContain(needle);
    }
  });
  it("the card read runs only for an owner on the Billing tab", () => {
    expect(PAGE).toMatch(/const isOwnerBilling = activeTab === "billing" && isOwner;/);
    expect(PAGE).toMatch(/const needsCard = isOwnerBilling;/);
    expect(PAGE).toMatch(/needsCard\s*\?\s*getActiveCardForStudioClient\(/);
    expect((PAGE.match(/getActiveCardForStudioClient\(/g) ?? []).length).toBe(1);
  });
  it("a non-owner asking for ?tab=billing is redirected to Overview before any tab read", () => {
    const at = PAGE.indexOf("resolveProfileTab(sp.tab");
    expect(at).toBeGreaterThan(-1);
    expect(PAGE).toMatch(/if \(resolved\.denied \|\| isLegacyProfileTab\(sp\.tab\)\) \{/);
    expect(PAGE.indexOf("redirect(`/clients/")).toBeLessThan(PAGE.indexOf('startPerfSpan("client-profile.domain")'));
    expect(PAGE.indexOf("redirect(`/clients/")).toBeLessThan(PAGE.indexOf("getClientById("));
  });
  it("recorded session prices and payment lookup both require the owner role", () => {
    expect(tabBlock('{sessionTimeline && (')).toMatch(/^\{sessionTimeline && \(\s*<SessionsTab[\s\S]*?isOwner=\{isOwner\}/);
    expect(readFileSync("app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx", "utf8")).toMatch(
      /isOwner && session\?\.price_paid_cents != null/,
    );
    expect(read("app/(app)/clients/[id]/_profile/tabs/session-timeline-data.ts")).toMatch(/owner \? loadCardPayments/);
    expect(read("app/(app)/clients/[id]/_profile/tabs/session-timeline-data.ts")).toMatch(/owner \? loadVisitPayments/);
  });
  it("no billing control is rendered on any other tab", () => {
    for (const open of ['{activeTab === "overview" && (', '{activeTab === "messages" && (', '{sessionTimeline && (']) {
      const b = tabBlock(open);
      expect(b, open).not.toMatch(/<PaymentMethodCard|<AddPricingForm|lifetimeCents/);
    }
    for (const f of ["MessagesTab", "SessionsTab", "HealthTab", "PhotosTab"]) {
      expect(read(`app/(app)/clients/[id]/_profile/tabs/${f}.tsx`), f).not.toMatch(/<PaymentMethodCard|<AddPricingForm|lifetimeCents/);
    }
  });
});
describe("old links redirect, and nothing scrolls", () => {
  it("create_plan is honoured on Treatment only", () => {
    expect(PAGE).toMatch(/const autoOpenCreatePlan = sp\.create_plan === "1" && activeTab === "notes";/);
  });
});
describe("opening a profile writes nothing", () => {
  it("the page issues no insert, update, delete, upsert or rpc", () => {
    expect(PAGE).not.toMatch(/\.(insert|update|delete|upsert|rpc)\(/);
    expect(PAGE).not.toMatch(/createAdminClient|markReviewed|markComplete/);
  });
  it("the profile tab modules have no write path or session creation", () => {
    for (const f of ["lib/clients/profile-tabs.ts", "lib/clients/profile-visits.ts", "lib/clients/profile-avatar.ts", "lib/clients/profile-pricing.ts"]) {
      expect(read(f), f).not.toMatch(/\.(insert|update|delete|upsert|rpc)\(|createClient|createAdminClient/);
    }
  });
});
describe("per-tab loading (PERF2) covers every tab that reads", () => {
  it("the deferred-read contract names each reading tab, Photos included now that it reads its photos", () => {
    const i = PAGE.indexOf("requireLoadedForTab(activeTab, {");
    const block = PAGE.slice(i, PAGE.indexOf("\n  });", i));
    for (const tab of ["overview", "sessions", "photos", "messages", "health", "notes", "billing"]) {
      expect(block, tab).toMatch(new RegExp(`\\n    ${tab}: \\{`));
    }
    expect(block).toMatch(/\n    photos: \{ photos: photosData !== null \}/);
  });
  it("portal access, consent and pending tasks are not read for Overview", () => {
    expect(PAGE).toMatch(/const needsPortalMessages = isMessages;/);
    expect(PAGE).toMatch(/isMessages\s*\?\s*getPortalAccessSummary\(/);
    expect(PAGE).toMatch(/isMessages\s*\?\s*getRecentPortalAccessEvents\(/);
  });
});
