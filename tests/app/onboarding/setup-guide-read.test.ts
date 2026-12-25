import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Studio } from "@/lib/types/database";
import type { NewClientReadiness } from "@/lib/booking/new-client-readiness";

const h = vi.hoisted(() => ({
  reads: [] as string[],
  payment: { data: [] as unknown[] | null, error: null as unknown },
  appointments: { count: 0 as number | null, error: null as unknown },
  row: null as unknown,
  readiness: { status: "ready" } as unknown,
  platform: { ok: true, platform: "CA" } as unknown,
  card: "ready",
  wizard: { currentStep: "availability", steps: [] as unknown[] },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string) => { h.reads.push(name); return h.payment; },
    from: (table: string) => {
      h.reads.push(table);
      const filters: unknown[] = [];
      const b = { select: () => b, eq: (...a: unknown[]) => { filters.push(a); return b; }, then: (ok: (v: unknown) => unknown) => { h.reads.push(`${table}:${JSON.stringify(filters)}`); return ok(h.appointments); } };
      return b;
    },
  }),
}));
vi.mock("@/lib/booking/new-client-readiness", () => ({
  getNewClientReadiness: async () => { h.reads.push("readiness"); if (h.readiness === "throw") throw new Error("read"); return h.readiness; },
  isOpenDay: (d: { is_open: boolean }) => d.is_open,
}));
vi.mock("@/lib/booking/queries", () => ({ getActiveServices: async () => { h.reads.push("services"); return [{ id: "s" }]; } }));
vi.mock("@/lib/booking/studio-wide-availability", () => ({ getStudioWideDefaultsSafe: async () => { h.reads.push("days"); return [{ is_open: true }]; } }));
vi.mock("@/lib/booking/first-visit-card", () => ({ readFirstVisitCard: async () => { h.reads.push("card"); return { status: h.card }; } }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/stripe/studio-platform", () => ({ resolveStudioPlatform: async () => { h.reads.push("platform"); return h.platform; } }));
vi.mock("@/lib/onboarding/state", async (original) => ({ ...(await original<object>()), getOnboardingRow: async () => { h.reads.push("onboarding"); return h.row; } }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("no service role here"); } }));
vi.mock("@/lib/onboarding/signals", () => ({
  getOnboardingSignals: async () => ({ studioName: "Example", hasSlug: true, hasService: true, hasAvailability: false, isPubliclyBookable: false, bookingReadiness: { state: "unknown" }, paymentsReady: false, publicBookingUrl: "" }),
}));

const { loadSetupGuide, loadDashboardSetupGuide } = await import("@/lib/onboarding/setup-guide-read");

const studio = (over: Partial<Studio> = {}) => ({
  id: "studio-a", name: "Example Studio", slug: "example", onboarding_v2_enabled: false,
  send_confirmation_emails: true, postcare_aftercare_text: "a", cancellation_policy_text: "b", no_show_policy_text: "c", ...over,
}) as Studio;
const owner = { role: "owner" };
const status = async (key: string, s = studio()) => (await loadSetupGuide(owner, s))!.steps.find((x) => x.key === key)!.status;
const notReady = (key: string): NewClientReadiness => ({ status: "not_ready", blockers: [{ key: key as never, label: "x", href: "/settings/x" }], nextStep: null, unavailable: [] });

beforeEach(() => {
  h.reads.length = 0;
  h.payment = { data: [], error: null };
  h.appointments = { count: 0, error: null };
  h.row = null;
  h.readiness = { status: "ready" };
  h.platform = { ok: true, platform: "CA" };
  h.card = "ready";
});

describe("who may read the setup guide", () => {
  it("nobody but the owner, and nothing is read first", async () => {
    expect(await loadSetupGuide({ role: "practitioner" }, studio())).toBeNull();
    expect(await loadDashboardSetupGuide({ role: "practitioner" }, studio(), { readiness: null, activeServices: 0, appointments: 0 })).toBeNull();
    expect(h.reads).toEqual([]);
  });
  it("counts appointments for this studio only", async () => {
    await loadSetupGuide(owner, studio());
    expect(h.reads).toContain('appointments:[["studio_id","studio-a"]]');
  });
});

describe("payments", () => {
  const row = (account_status: string | null, charges_enabled = false, payouts_enabled = false) => ({ data: [{ account_status, charges_enabled, payouts_enabled }], error: null });
  it.each([
    ["no account", { data: [], error: null }, "todo"],
    ["restricted", row("restricted"), "todo"],
    ["pending", row("pending"), "waiting"],
    ["rejected", row("rejected"), "unavailable"],
    ["enabled", row("enabled", true, true), "done"],
    ["payouts missing", row("enabled", true, false), "todo"],
    ["a failed read", { data: null, error: { code: "57014" } }, "unknown"],
  ])("%s", async (_name, payment, expected) => {
    h.payment = payment;
    expect(await status("payments")).toBe(expected);
  });
  it("a studio Hone cannot connect today is not offered payments", async () => {
    h.platform = { ok: false, reason: "missing" };
    expect(await status("payments")).toBe("unavailable");
    h.platform = { ok: false, reason: "read_failed" };
    expect(await status("payments")).toBe("unknown");
  });
  it("a skip the owner saved in the wizard is honoured", async () => {
    h.row = { skipped_steps: ["payments"], completed_steps: [], completed_at: "2026-01-01" };
    expect(await status("payments")).toBe("skipped");
  });
});

describe("a card required to book", () => {
  const enabled = { data: [{ account_status: "enabled", charges_enabled: true, payouts_enabled: true }], error: null };
  const required = [{ booking_all_card_mode: "test" as const }, { booking_steps_v6_enabled: true, booking_card_policy: "required" as const }];
  it.each(required)("with no live card form is not finished, on the page and on the dashboard: %j", async (over) => {
    h.payment = enabled;
    h.appointments = { count: 3, error: null };
    h.card = "form_needed";
    const page = await loadSetupGuide(owner, studio(over));
    const card = await loadDashboardSetupGuide(owner, studio(over), { readiness: { status: "ready" }, activeServices: 1, appointments: 3 });
    expect(page).toMatchObject({ complete: false, next: { key: "policies", href: "/settings/consent" } });
    expect(card?.next).toEqual(page?.next);
    h.card = "ready";
    expect((await loadSetupGuide(owner, studio(over)))?.complete).toBe(true);
  });
  it("is not checked when the studio does not require one", async () => {
    await loadSetupGuide(owner, studio({ booking_steps_v6_enabled: true, booking_card_policy: "optional" }));
    expect(h.reads).not.toContain("card");
  });
});

describe("failed reads", () => {
  it("a failed appointment count or readiness check is unknown, never zero", async () => {
    h.appointments = { count: null, error: { code: "57014" } };
    expect(await status("test_booking")).toBe("unknown");
    h.readiness = "throw";
    expect(await status("hours")).toBe("unknown");
  });
});

describe("the first-run wizard", () => {
  it("chooses the step while it is open, and not after it is finished", async () => {
    h.readiness = { status: "not_ready", blockers: [{ key: "consultation_service", label: "x", href: "/settings/services" }, { key: "availability", label: "x", href: "/settings/availability" }], nextStep: null, unavailable: [] };
    const s = studio({ onboarding_v2_enabled: true });
    // Until the owner confirms the time zone, the page names what the dashboard calls required.
    expect((await loadSetupGuide(owner, s))!.next).toMatchObject({ key: "studio", detail: "Confirm your studio's time zone.", href: "/dashboard?setup=resume" });
    h.row = { skipped_steps: [], completed_steps: ["welcome", "timezone"], completed_at: null };
    const confirmed = (await loadSetupGuide(owner, s))!;
    expect(confirmed.next!.key).toBe("hours");
    expect(confirmed.steps[0].status).toBe("done");
    h.row = { skipped_steps: [], completed_steps: [], completed_at: "2026-01-01" };
    expect((await loadSetupGuide(owner, s))!.next!.key).toBe("services");
  });
});

describe("the dashboard card", () => {
  const known = { readiness: { status: "ready" } as NewClientReadiness, activeServices: 1, appointments: 4 };
  it("an established studio costs no extra read and shows nothing", async () => {
    expect(await loadDashboardSetupGuide(owner, studio(), known)).toBeNull();
    expect(h.reads).toEqual([]);
  });
  it("shows the next step while a needed step is left", async () => {
    const guide = await loadDashboardSetupGuide(owner, studio({ cancellation_policy_text: null }), known);
    expect(guide?.next).toMatchObject({ key: "policies", href: "/settings/forms/cancellation-policy" });
  });
  it("names the same next step as the Getting started page", async () => {
    for (const key of ["studio_name", "consultation_service", "availability", "treatment_consent"]) {
      h.readiness = notReady(key);
      const page = await loadSetupGuide(owner, studio());
      const card = await loadDashboardSetupGuide(owner, studio(), { readiness: notReady(key), activeServices: 1, appointments: 0 });
      expect(card?.next).toEqual(page?.next);
    }
  });
  it("stays away while the wizard is open", async () => {
    const s = studio({ onboarding_v2_enabled: true, cancellation_policy_text: null });
    expect(await loadDashboardSetupGuide(owner, s, known)).toBeNull();
    h.row = { skipped_steps: [], completed_steps: [], completed_at: "2026-01-01" };
    expect(await loadDashboardSetupGuide(owner, s, known)).not.toBeNull();
  });
});
