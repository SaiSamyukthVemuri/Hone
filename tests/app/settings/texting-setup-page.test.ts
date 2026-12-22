import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedNumberState } from "@/lib/sms/shared-number-setup";

const m = vi.hoisted(() => ({
  country: vi.fn(), smsCountry: vi.fn(), sender: vi.fn(), resolved: vi.fn(), pause: vi.fn(), listed: vi.fn(), reading: vi.fn(),
  recovery: vi.fn(), identity: vi.fn(), shared: vi.fn(), profile: vi.fn(), visits: vi.fn(),
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { role: "owner", user_id: "owner", email: "private@owner.example", phone: "+16045550999" },
    studio: { id: "studio", name: "Maple Studio", timezone: "America/Vancouver", postcare_contact_email: "care@maple.example", owner_email: "private@owner.example", send_confirmation_sms: true },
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
vi.mock("@/lib/sms/studio-sender", async (load) => ({ ...(await load<object>()), resolveStudioSmsSender: m.resolved }));
vi.mock("@/lib/sms/studio-pause", async (load) => ({ ...(await load<object>()), readStudioSmsPauseState: m.pause }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: m.smsCountry }));
vi.mock("@/lib/sms/studio-allowlist", async (load) => ({ ...(await load<object>()), studioMaySendSms: m.listed }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: () => "fake" }));
vi.mock("@/lib/sms/customer-profile", async (load) => ({ ...(await load<object>()), createCustomerProfileStore: () => ({ read: m.profile }) }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/simulator-visits", () => ({ readSimulatorVisits: m.visits }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/pending-link", () => ({ PendingLink: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/settings/view-heading", () => ({ OwnerOnlyNotice: () => null, STUDIO_WIDE_SCOPE: "", SettingsViewHeading: () => null }));

const { default: Page } = await import("@/app/(app)/settings/integrations/text-messaging/page");
const { renderToStaticMarkup } = await import("react-dom/server");
const row = (over: Record<string, unknown>) => ({ ok: true, sender: { id: "s", studio_id: "studio", status: "active", phone_number: null, last_error_code: null, last_test_ok_at: null, ...over } });
const render = async () => renderToStaticMarkup((await Page()) as ReactNode).replace(/&#x27;/g, "'");
const SHARED_NUMBER = "+14165550100";
const inCountry = (country: "CA" | "US") => {
  m.country.mockResolvedValue({ ok: true, jurisdiction: { country } });
  m.smsCountry.mockResolvedValue(country);
};
const onKappa = () => vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
const sharedApproved = () => {
  m.shared.mockResolvedValue({ kind: "approved" });
  m.resolved.mockResolvedValue({ ok: true, source: "shared", messagingServiceSid: null, senderE164: SHARED_NUMBER });
  m.reading.mockResolvedValue({ approval: "pending", texting: "shared", reason: null });
};
const AWAITING: SharedNumberState = { kind: "awaiting_approval", requestedAt: "2026-12-21T20:00:00Z" };
const SHARED_STATES: SharedNumberState[] = [{ kind: "not_requested" }, AWAITING, { kind: "declined", reason: null }, { kind: "approved" }, { kind: "unreadable" }];
const state = (html: string, id: string) => new RegExp(`data-step="${id}" data-step-state="([a-z_]+)"`).exec(html)?.[1];

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  inCountry("CA");
  m.sender.mockResolvedValue({ ok: true, sender: null });
  m.resolved.mockResolvedValue({ ok: false, reason: "no_active_sender" });
  m.pause.mockResolvedValue("not_paused");
  m.listed.mockReturnValue(false);
  m.reading.mockResolvedValue({ approval: "pending", texting: "none", reason: null });
  m.recovery.mockResolvedValue(null);
  m.identity.mockResolvedValue(null);
  m.shared.mockResolvedValue({ kind: "not_requested" } satisfies SharedNumberState);
  m.profile.mockResolvedValue(null);
  m.visits.mockResolvedValue([]);
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC-test");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token-test");
});
afterEach(() => vi.unstubAllEnvs());

describe("the texting setup page", () => {
  it("Canada, nothing set up: status, then steps, then the two choices, prefilled from the studio only", async () => {
    const html = await render();
    const order = ['data-testid="texting-overview"', 'data-testid="setup-steps"', 'data-testid="number-choice"', 'data-testid="shared-number-setup"'].map((t) => html.indexOf(t));
    expect(order.every((at, i) => at > (order[i - 1] ?? -1))).toBe(true);
    expect(html).toContain('value="Maple Studio"');
    expect(html).toContain('value="care@maple.example"');
    expect(html).not.toMatch(/private@owner|5550999/);
    expect(html).not.toContain('data-testid="sender-picker"');
  });
  it("the United States gets its own toll-free number and never the shared one", async () => {
    inCountry("US");
    const html = await render();
    expect(html).toContain('data-testid="sender-picker"');
    expect(html).not.toMatch(/number-choice|shared-number|shared number/i);
  });
  it.each(SHARED_STATES)("the United States is never offered the shared number, whatever its request reads ($kind)", async (shared) => {
    inCountry("US");
    m.shared.mockResolvedValue(shared);
    const html = await render();
    expect(html).toContain('data-testid="sender-picker"');
    expect(html).not.toMatch(/number-choice|shared-number-setup|shared-number-review/);
    expect(html).not.toContain('data-texting-state="active"');
  });
  it("a return after asking for the shared number lands on the wait, with the details step kept", async () => {
    m.shared.mockResolvedValue(AWAITING);
    m.identity.mockResolvedValue({ displayName: "Maple", helpContact: "hello@maple.example" });
    const html = await render();
    expect(html).toContain("Waiting for Hone's approval");
    expect([state(html, "details"), state(html, "approval"), state(html, "enabled")]).toEqual(["completed", "pending_approval", "not_started"]);
  });
  it("a studio already texting from the shared number reads as approved and active", async () => {
    sharedApproved();
    const html = await render();
    expect(html).toContain('data-texting-state="active"');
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
    inCountry("US");
    m.sender.mockResolvedValue(row({ status: "awaiting_verification", phone_number: "+18445550123" }));
    m.reading.mockResolvedValue({ approval: "not_filed", texting: "none", reason: null });
    m.identity.mockResolvedValue({ displayName: "Maple", helpContact: "hello@maple.example" });
    const html = await render();
    expect(html).toContain('data-testid="toll-free-verification"');
    expect(html).not.toContain("Check back in a minute");
    expect([state(html, "number"), state(html, "mobile"), state(html, "registration")]).toEqual(["completed", undefined, "action_required"]);
  });
  it("the simulator stays last, after setup is done", async () => {
    onKappa();
    m.sender.mockResolvedValue(row({ phone_number: "+16045550102" }));
    m.resolved.mockResolvedValue({ ok: true, source: "studio", messagingServiceSid: "MG" + "a".repeat(32), senderE164: "+16045550102" });
    m.reading.mockResolvedValue({ approval: "approved", texting: "none", reason: null });
    const html = await render();
    expect(html).toContain('data-testid="setup-steps"');
    expect(html.indexOf('data-testid="text-simulator"')).toBeGreaterThan(html.indexOf('data-testid="setup-steps"'));
  });
  it("Hone's review simulation shows only on synthetic Kappa, and only while a shared request waits", async () => {
    const review = 'data-testid="shared-number-review"';
    m.shared.mockResolvedValue(AWAITING);
    expect(await render()).not.toContain(review);
    onKappa();
    expect(await render()).toContain(review);
    for (const other of SHARED_STATES.filter((s) => s.kind !== "awaiting_approval")) {
      m.shared.mockResolvedValue(other);
      expect(await render(), other.kind).not.toContain(review);
    }
  });
  it("the simulator shows for an approved shared number on synthetic Kappa, and never in production", async () => {
    sharedApproved();
    const live = await render();
    expect(live).toContain('data-texting-state="active"');
    expect(live).not.toContain('data-testid="text-simulator"');
    expect(m.visits).not.toHaveBeenCalled();
    onKappa();
    const practice = await render();
    expect(practice).toContain('data-texting-state="practice"');
    expect(practice).toContain('data-testid="text-simulator"');
  });
  it("the simulator stays hidden on synthetic Kappa until Hone approves the shared number", async () => {
    onKappa();
    m.shared.mockResolvedValue(AWAITING);
    expect(await render()).not.toContain('data-testid="text-simulator"');
    expect(m.visits).not.toHaveBeenCalled();
  });
});
