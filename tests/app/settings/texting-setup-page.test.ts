import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedNumberState } from "@/lib/sms/shared-number-setup";

const m = vi.hoisted(() => ({
  country: vi.fn(), smsCountry: vi.fn(), sender: vi.fn(), resolved: vi.fn(), pause: vi.fn(), listed: vi.fn(), own: vi.fn(), reading: vi.fn(),
  recovery: vi.fn(), identity: vi.fn(), shared: vi.fn(), profile: vi.fn(),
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
vi.mock("@/lib/sms/studio-allowlist", async (load) => ({ ...(await load<object>()), studioMaySendSms: m.listed, studioMaySetUpOwnNumber: m.own }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: () => "fake", pickerWebhookUrls: () => ({}) }));
vi.mock("@/lib/sms/test-phone-verification", () => ({ pickerVerificationProvider: () => ({}) }));
vi.mock("@/lib/sms/customer-profile", async (load) => ({ ...(await load<object>()), createCustomerProfileStore: () => ({ read: m.profile }) }));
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
const sharedApproved = () => {
  m.shared.mockResolvedValue({ kind: "approved" });
  m.resolved.mockResolvedValue({ ok: true, source: "shared", messagingServiceSid: null, senderE164: SHARED_NUMBER });
  m.reading.mockResolvedValue({ approval: "pending", texting: "shared", reason: null });
};
const AWAITING: SharedNumberState = { kind: "awaiting_approval", requestedAt: "2026-12-21T20:00:00Z" };
const SHARED_STATES: SharedNumberState[] = [{ kind: "not_requested" }, AWAITING, { kind: "declined", reason: null }, { kind: "approved" }, { kind: "unreadable" }];
const steps = (html: string) => [...html.matchAll(/data-step="[a-z]+" data-step-state="([a-z]+)"/g)].map((m) => m[1]);
const view = (html: string) => /data-setup-view="([a-z_]+)"/.exec(html)?.[1];
const card = (html: string) => /data-texting-status="([a-z_]+)"/.exec(html)?.[1];
const ownNumber = (status: string, approval: string, phone_number = "+16045550102") => {
  m.sender.mockResolvedValue(row({ status, phone_number }));
  m.reading.mockResolvedValue({ approval, texting: "none", reason: null });
};

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  inCountry("CA");
  m.sender.mockResolvedValue({ ok: true, sender: null });
  m.resolved.mockResolvedValue({ ok: false, reason: "no_active_sender" });
  m.pause.mockResolvedValue("not_paused");
  m.listed.mockReturnValue(false);
  m.own.mockReturnValue(false);
  m.reading.mockResolvedValue({ approval: "pending", texting: "none", reason: null });
  m.recovery.mockResolvedValue(null);
  m.identity.mockResolvedValue(null);
  m.shared.mockResolvedValue({ kind: "not_requested" } satisfies SharedNumberState);
  m.profile.mockResolvedValue(null);
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC-test");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token-test");
  vi.stubEnv("HONE_SMS_TOLLFREE_NOTIFICATION_EMAIL", "verification@example.test");
});
afterEach(() => vi.unstubAllEnvs());

describe("the texting setup page", () => {
  it.each([false, true])("Canada, nothing set up: progress first, then the shared number alone (own numbers open: %s)", async (open) => {
    m.own.mockReturnValue(open);
    const html = await render();
    expect(view(html)).toBe("setup");
    expect(steps(html)).toEqual(["current", "todo", "todo"]);
    expect(html.indexOf('data-testid="setup-progress"')).toBeLessThan(html.indexOf('data-testid="shared-number-setup"'));
    expect(html).toMatch(/>Your number<[\s\S]*Hone shared number/);
    expect(html).not.toMatch(/number-choice|dedicated|Recommended|Choose|area code|text-preview/i);
  });
  it("a studio with no country is told who can add it, with no dead link", async () => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: null });
    m.smsCountry.mockResolvedValue("missing");
    const html = await render();
    expect(view(html)).toBe("closed");
    expect(html).toContain("Hone doesn't have your studio's country yet. Contact Hone support to add it.");
    expect(html).not.toContain("<a ");
  });
  it("offers no shared number until it can be requested, and with nothing left says so with no button", async () => {
    m.shared.mockResolvedValue({ kind: "not_available" });
    const html = await render();
    expect(view(html)).toBe("closed");
    expect(html).toContain("Text setup isn't open for your studio yet. Email reminders still go out.");
    expect(html).not.toMatch(/<button|<input|shared number/i);
  });
  it("a declined Canadian studio sees why and can ask again for the shared number, never for its own", async () => {
    m.own.mockReturnValue(true);
    m.shared.mockResolvedValue({ kind: "declined", reason: null });
    const html = await render();
    expect(view(html)).toBe("changes_needed");
    expect(html).toContain("Contact Hone support for help.");
    expect(html).toContain('data-testid="shared-number-setup"');
    expect(html).toMatch(/name="consentSharedNumber"[\s\S]*>Continue</);
    expect(html).not.toMatch(/dedicated|testDestination/i);
  });
  it("the details are prefilled from the studio only", async () => {
    m.shared.mockResolvedValue({ kind: "declined", reason: "Add your studio's name." });
    const html = await render();
    expect(view(html)).toBe("changes_needed");
    expect(html).toContain("Add your studio's name.");
    expect(html).toContain('value="Maple Studio"');
    expect(html).toContain('value="care@maple.example"');
    expect(html).not.toMatch(/private@owner|5550999/);
  });
  it.each<SharedNumberState>([{ kind: "not_available" }, ...SHARED_STATES])("the United States is offered only its own toll-free number, whatever a shared request reads ($kind)", async (shared) => {
    inCountry("US");
    m.shared.mockResolvedValue(shared);
    m.own.mockReturnValue(true);
    const html = await render();
    expect(html).toContain('data-testid="sender-picker"');
    expect(html).toContain("Choose your toll-free number");
    expect(html).not.toMatch(/number-choice|shared-number|shared number/i);
  });
  it("a US studio on the shared-number list is still offered only its own toll-free number", async () => {
    inCountry("US");
    m.listed.mockReturnValue(true);
    m.own.mockReturnValue(true);
    const html = await render();
    expect(view(html)).toBe("setup");
    expect(html).toContain("Choose your toll-free number");
    expect(html).not.toMatch(/Texting enabled|shared number/i);
  });
  it("a return after asking for the shared number lands on the submitted request and nothing else", async () => {
    m.shared.mockResolvedValue(AWAITING);
    const html = await render();
    expect(view(html)).toBe("waiting");
    expect(steps(html)).toEqual(["done", "done", "current"]);
    expect(html).toContain("We'll notify you when texting is ready.");
    expect(html).not.toMatch(/<button|<input|<details/);
  });
  it("a studio already texting from the shared number sees one settings card with that number", async () => {
    sharedApproved();
    const html = await render();
    expect(card(html)).toBe("on");
    expect(html).toContain("Texting enabled");
    expect(html).toContain("(416) 555-0100");
    expect(html).not.toMatch(/setup-progress|request-submitted|own-number-status/);
  });
  it.each([
    ["pending", "Your own number (604) 555-0102 is waiting for approval."],
    ["rejected", "Your own number (604) 555-0102 needs changes. Contact Hone support."],
  ])("a %s own number is said on the card while the shared number sends", async (approval, line) => {
    sharedApproved();
    m.sender.mockResolvedValue(row({ phone_number: "+16045550102" }));
    m.reading.mockResolvedValue({ approval, texting: "shared", reason: null });
    const html = await render();
    expect(card(html)).toBe("on");
    expect(html).toContain("(416) 555-0100");
    expect(/data-testid="own-number-status"[^>]*>(.*?)<\/p>/.exec(html)![1].split(/<[^>]+>/).join("")).toBe(line);
  });
  it.each([
    ["paused", "paused", () => m.pause.mockResolvedValue("paused")],
    ["unknown", "unreadable", () => m.pause.mockResolvedValue("unknown")],
    ["an unreadable sender", "unreadable", () => m.sender.mockResolvedValue({ ok: false })],
  ] as const)("%s texting is never shown as enabled", async (_name, status, arrange) => {
    sharedApproved();
    arrange();
    const html = await render();
    expect(card(html)).toBe(status);
    expect(html).not.toMatch(/Texting enabled|data-step-check/);
  });
  it("an interrupted setup resumes at the details with the number and details kept, and no choice", async () => {
    inCountry("US");
    m.own.mockReturnValue(true);
    m.sender.mockResolvedValue(row({ status: "error", phone_number: "+18445550123", last_error_code: "provider_timeout" }));
    m.recovery.mockResolvedValue({ attempt: { phoneNumber: "+18445550123", country: "US", areaCode: null, method: "saved" }, messagingServiceSid: "MG" + "a".repeat(32) });
    m.identity.mockResolvedValue({ displayName: "Maple", helpContact: "hello@maple.example" });
    const html = await render();
    expect(html).toContain("Finish setting up");
    expect(html).toContain('value="hello@maple.example"');
    expect(html).not.toMatch(/number-choice|MGa|messaging service/i);
    expect(steps(html)).toEqual(["done", "current", "todo"]);
  });
  it("an interrupted Canadian setup offers no form, even where own numbers are open", async () => {
    m.own.mockReturnValue(true);
    m.sender.mockResolvedValue(row({ status: "error", phone_number: "+16045550102", last_error_code: "provider_timeout" }));
    m.recovery.mockResolvedValue({ attempt: { phoneNumber: "+16045550102", country: "CA", areaCode: null, method: "saved" }, messagingServiceSid: "MG" + "a".repeat(32) });
    const html = await render();
    expect(html).toContain('data-testid="setup-stopped"');
    expect(html).toContain("Setup stopped. Contact Hone support.");
    expect(html).not.toMatch(/reload/i);
    expect(html).not.toMatch(/<button|<input/);
  });
  it("a US number waiting to be filed shows the approval step alone", async () => {
    inCountry("US");
    ownNumber("awaiting_verification", "not_filed", "+18445550123");
    const html = await render();
    expect(html).toContain('data-testid="toll-free-verification"');
    expect(steps(html)).toEqual(["done", "done", "current"]);
    expect(html).not.toMatch(/sender-picker|request-submitted/);
  });
  it("a US request under review says how long carriers take", async () => {
    inCountry("US");
    ownNumber("awaiting_verification", "pending", "+18445550123");
    expect(await render()).toMatch(/Request submitted[\s\S]*Carrier reviews usually take 3 to 5 business days\./);
  });
});
