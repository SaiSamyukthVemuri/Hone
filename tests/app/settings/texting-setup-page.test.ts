import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedNumberState } from "@/lib/sms/shared-number-setup";

const m = vi.hoisted(() => ({ country: vi.fn(), sender: vi.fn(), reading: vi.fn(), recovery: vi.fn(), identity: vi.fn(), shared: vi.fn(), profile: vi.fn(), kappa: vi.fn(), visits: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { role: "owner", user_id: "owner", email: "private@owner.example", phone: "+16045550999" },
    studio: { id: "studio", name: "Maple Studio", timezone: "America/Vancouver", postcare_contact_email: "care@maple.example", owner_email: "private@owner.example" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: m.country }));
vi.mock("@/lib/sms/sender-approval-read", () => ({ readOwnSenderReading: m.reading }));
vi.mock("@/lib/sms/sender-setup-recovery", () => ({ readOwnSenderRecovery: m.recovery }));
vi.mock("@/lib/sms/sms-identity", async (load) => ({ ...(await load<object>()), readStudioSmsIdentity: m.identity }));
vi.mock("@/lib/sms/shared-number-setup", async (load) => ({ ...(await load<object>()), readSharedNumberSetup: m.shared }));
vi.mock("@/lib/sms/sender-status", async (load) => ({ ...(await load<object>()), readOwnStudioSmsSender: m.sender }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: () => "fake" }));
vi.mock("@/lib/sms/customer-profile", async (load) => ({ ...(await load<object>()), createCustomerProfileStore: () => ({ read: m.profile }) }));
vi.mock("@/lib/sms/kappa-simulation", async (load) => ({ ...(await load<object>()), onSyntheticKappa: m.kappa }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/simulator-visits", () => ({ readSimulatorVisits: m.visits }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/pending-link", () => ({ PendingLink: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/settings/view-heading", () => ({ OwnerOnlyNotice: () => null, STUDIO_WIDE_SCOPE: "", SettingsViewHeading: () => null }));

const { default: Page } = await import("@/app/(app)/settings/integrations/text-messaging/page");
const { renderToStaticMarkup } = await import("react-dom/server");
const row = (over: Record<string, unknown>) => ({ ok: true, sender: { id: "s", studio_id: "studio", status: "active", phone_number: null, last_error_code: null, last_test_ok_at: null, ...over } });
const render = async () => renderToStaticMarkup((await Page()) as ReactNode).replace(/&#x27;/g, "'");
const state = (html: string, id: string) => new RegExp(`data-step="${id}" data-step-state="([a-z_]+)"`).exec(html)?.[1];

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "CA" } });
  m.sender.mockResolvedValue({ ok: true, sender: null });
  m.reading.mockResolvedValue({ approval: "pending", texting: "none", reason: null });
  m.recovery.mockResolvedValue(null);
  m.identity.mockResolvedValue(null);
  m.shared.mockResolvedValue({ kind: "not_requested" } satisfies SharedNumberState);
  m.profile.mockResolvedValue(null);
  m.kappa.mockReturnValue(false);
});

describe("the texting setup page", () => {
  it("Canada, nothing set up: status, then steps, then the two choices, prefilled from the studio only", async () => {
    const html = await render();
    const order = ['data-testid="sms-sender-status"', 'data-testid="setup-steps"', 'data-testid="number-choice"', 'data-testid="shared-number-setup"'].map((t) => html.indexOf(t));
    expect(order.every((at, i) => at > (order[i - 1] ?? -1))).toBe(true);
    expect(html).toContain('value="Maple Studio"');
    expect(html).toContain('value="care@maple.example"');
    expect(html).not.toMatch(/private@owner|5550999/);
    expect(html).not.toContain('data-testid="sender-picker"');
  });
  it("the United States gets its own toll-free number and never the shared one", async () => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "US" } });
    const html = await render();
    expect(html).toContain('data-testid="sender-picker"');
    expect(html).not.toMatch(/number-choice|shared-number-setup/);
    expect(m.shared).not.toHaveBeenCalled();
  });
  it("a return after asking for the shared number lands on the wait, with the details step kept", async () => {
    m.shared.mockResolvedValue({ kind: "awaiting_approval", requestedAt: "2026-12-21T20:00:00Z" });
    m.identity.mockResolvedValue({ displayName: "Maple", helpContact: "hello@maple.example" });
    const html = await render();
    expect(html).toContain("Waiting for Hone's approval");
    expect([state(html, "details"), state(html, "approval"), state(html, "enabled")]).toEqual(["completed", "pending_approval", "not_started"]);
  });
  it("a studio already texting from the shared number reads as approved and active", async () => {
    m.reading.mockResolvedValue({ approval: "pending", texting: "shared", reason: null });
    const html = await render();
    expect([state(html, "approval"), state(html, "enabled")]).toEqual(["completed", "active"]);
  });
  it("an interrupted setup returns to a plain Retry with the number and details kept, and no choice", async () => {
    m.sender.mockResolvedValue(row({ status: "error", phone_number: "+16045550102", last_error_code: "provider_timeout" }));
    m.recovery.mockResolvedValue({ attempt: { phoneNumber: "+16045550102", country: "CA", areaCode: null, method: "saved" }, messagingServiceSid: "MG" + "a".repeat(32) });
    m.identity.mockResolvedValue({ displayName: "Maple", helpContact: "hello@maple.example" });
    const html = await render();
    expect(html).toContain("Retry this number");
    expect(html).toContain('value="hello@maple.example"');
    expect(html).not.toMatch(/number-choice|MGa|messaging service/i);
    expect([state(html, "number"), state(html, "details"), state(html, "mobile")]).toEqual(["completed", "completed", "action_required"]);
  });
  it("a US number waiting for verification shows the verification forms and no stale progress notice", async () => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: { country: "US" } });
    m.sender.mockResolvedValue(row({ status: "awaiting_verification", phone_number: "+18445550123" }));
    m.reading.mockResolvedValue({ approval: "not_filed", texting: "none", reason: null });
    m.identity.mockResolvedValue({ displayName: "Maple", helpContact: "hello@maple.example" });
    const html = await render();
    expect(html).toContain('data-testid="toll-free-verification"');
    expect(html).not.toContain("Check back in a minute");
    expect([state(html, "number"), state(html, "mobile"), state(html, "registration")]).toEqual(["completed", undefined, "action_required"]);
  });
  it("the simulator stays last, after setup is done", async () => {
    m.kappa.mockReturnValue(true);
    m.sender.mockResolvedValue(row({ phone_number: "+16045550102" }));
    m.reading.mockResolvedValue({ approval: "approved", texting: "none", reason: null });
    m.visits.mockResolvedValue([]);
    const html = await render();
    expect(html.indexOf('data-testid="text-simulator"')).toBeGreaterThan(html.indexOf('data-testid="setup-steps"'));
  });
});
