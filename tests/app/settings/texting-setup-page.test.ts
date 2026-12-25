import type { ReactNode } from "react";
import { HONE_OPEN_ENV, LEGACY } from "@/tests/fixtures/twilio-accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedNumberState } from "@/lib/sms/shared-number-setup";

const m = vi.hoisted(() => ({
  country: vi.fn(), smsCountry: vi.fn(), sender: vi.fn(), resolved: vi.fn(), pause: vi.fn(), listed: vi.fn(), own: vi.fn(), reading: vi.fn(),
  recovery: vi.fn(), identity: vi.fn(), shared: vi.fn(), profile: vi.fn(), visits: vi.fn(), registration: vi.fn(), reminders: vi.fn(), createdAt: vi.fn(),
}));
const SHARED = vi.hoisted(() => ({ takes: vi.fn() }));
vi.mock("@/lib/sms/shared-number-account", async (load) => ({ ...(await load<object>()), sharedNumberTakesStudios: SHARED.takes }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { role: "owner", user_id: "owner", email: "private@owner.example", phone: "+16045550999" },
    studio: { id: "studio", name: "Maple Studio", timezone: "America/Toronto", created_at: m.createdAt(), postcare_contact_email: "care@maple.example", owner_email: "private@owner.example", send_confirmation_sms: true },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: m.reminders }) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: m.country }));
vi.mock("@/lib/sms/sender-approval-read", () => ({ readOwnSenderReading: m.reading }));
vi.mock("@/lib/sms/sender-setup-recovery", () => ({ readOwnSenderRecovery: m.recovery }));
vi.mock("@/lib/sms/sms-identity", async (load) => ({ ...(await load<object>()), readStudioSmsIdentity: m.identity }));
vi.mock("@/lib/sms/shared-number-setup", async (load) => ({ ...(await load<object>()), readSharedNumberSetup: m.shared }));
vi.mock("@/lib/sms/sender-status", async (load) => ({ ...(await load<object>()), readOwnStudioSmsSender: m.sender }));
vi.mock("@/lib/sms/studio-sender", async (load) => ({ ...(await load<object>()), resolveStudioSmsSender: m.resolved }));
vi.mock("@/lib/sms/studio-pause", async (load) => ({ ...(await load<object>()), readStudioSmsPauseState: m.pause }));
vi.mock("@/lib/sms/kappa-carrier-review", () => ({ readSimulatedRegistration: m.registration }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: m.smsCountry }));
vi.mock("@/lib/sms/studio-allowlist", async (load) => ({ ...(await load<object>()), studioMaySendSms: m.listed, studioMaySetUpTexts: m.own }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: () => "fake", pickerWebhookUrls: () => ({}) }));
vi.mock("@/lib/sms/studio-twilio", () => ({ studioStatusReader: async () => null }));
vi.mock("@/lib/sms/test-phone-verification", () => ({ pickerVerificationProvider: () => ({}) }));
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
  m.resolved.mockResolvedValue({ ok: true, source: "shared", account: LEGACY, messagingServiceSid: null, senderE164: SHARED_NUMBER });
  m.reading.mockResolvedValue({ approval: "pending", texting: "shared", reason: null });
};
const AWAITING: SharedNumberState = { kind: "awaiting_approval", requestedAt: "2026-12-21T20:00:00Z" };
const SHARED_STATES: SharedNumberState[] = [{ kind: "not_requested" }, AWAITING, { kind: "declined", reason: null }, { kind: "approved" }, { kind: "unreadable" }];
const onlySharedOpen = () => {
  SHARED.takes.mockReturnValue(true);
  vi.stubEnv("HONE_SMS_SHARED_NUMBER_REQUESTS_ENABLED", "true");
  vi.stubEnv("TWILIO_HONE_NOTIFICATION_EMAIL", "");
};
const steps = (html: string) => [...html.matchAll(/data-step="[a-z]+" data-step-state="([a-z]+)"/g)].map((m) => m[1]);
const view = (html: string) => /data-setup-view="([a-z_]+)"/.exec(html)?.[1];
const card = (html: string) => /data-texting-status="([a-z_]+)"/.exec(html)?.[1];
const ownNumber = (status: string, approval: string, phone_number = "+16045550102") => {
  m.sender.mockResolvedValue(row({ status, phone_number }));
  m.reading.mockResolvedValue({ approval, texting: "none", reason: null });
};

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  SHARED.takes.mockReturnValue(false);
  inCountry("CA");
  m.sender.mockResolvedValue({ ok: true, sender: null });
  m.resolved.mockResolvedValue({ ok: false, reason: "no_active_sender" });
  m.pause.mockResolvedValue("not_paused");
  m.listed.mockReturnValue(false);
  m.own.mockReturnValue(true);
  m.reading.mockResolvedValue({ approval: "pending", texting: "none", reason: null });
  m.recovery.mockResolvedValue(null);
  m.createdAt.mockReturnValue("2026-12-23T00:00:00Z");
  m.reminders.mockResolvedValue({ data: "none", error: null });
  m.identity.mockResolvedValue(null);
  m.shared.mockResolvedValue({ kind: "not_requested" } satisfies SharedNumberState);
  m.profile.mockResolvedValue(null);
  m.visits.mockResolvedValue([]);
  m.registration.mockResolvedValue("Pending");
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC-test");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token-test");
  for (const [name, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(name, value);
  vi.stubEnv("TWILIO_HONE_NOTIFICATION_EMAIL", "verification@example.test");
  vi.stubEnv("HONE_SMS_SHARED_NUMBER_REQUESTS_ENABLED", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("the texting setup page", () => {
  it("Twilio's real form is absent unless its own switch is on, and shows to the named US studio only", async () => {
    inCountry("US");
    onKappa();
    expect(await render()).not.toContain("kappa-real-form");
    vi.stubEnv("KAPPA_FORM_ENABLED", "true");
    expect(await render()).toContain("Missing or wrong in Vercel: KAPPA_FORM_STUDIO_ID");
    inCountry("CA");
    expect(await render()).not.toContain("kappa-real-form");
    inCountry("US");
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
    expect(await render()).not.toContain("kappa-real-form");
  });
  it("Canada, only the shared number open: progress first, then the shared number alone", async () => {
    m.own.mockReturnValue(true);
    onlySharedOpen();
    const html = await render();
    expect(view(html)).toBe("setup");
    expect(steps(html)).toEqual(["current", "todo", "todo"]);
    expect(html.indexOf('data-testid="setup-progress"')).toBeLessThan(html.indexOf('data-testid="shared-number-setup"'));
    expect(html).toMatch(/>Your number<[\s\S]*Hone shared number/);
    expect(html).not.toMatch(/number-choice|dedicated|Recommended|Choose|area code|text-preview/i);
  });
  it("a studio with no country gets a full-size link to set it", async () => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: null });
    m.smsCountry.mockResolvedValue("missing");
    const html = await render();
    expect(view(html)).toBe("closed");
    expect(html).toMatch(/<a class="[^"]*min-h-11[^"]*" href="\/settings\/payments\/country">Set your studio's country<\/a>/);
  });
  it.each<[string, () => void]>([
    ["the shared number cannot be requested yet", () => { m.own.mockReturnValue(true); m.shared.mockResolvedValue({ kind: "not_available" }); onlySharedOpen(); }],
    ["the studio is in Canada", () => { m.own.mockReturnValue(true); vi.stubEnv("HONE_SMS_SHARED_NUMBER_REQUESTS_ENABLED", "true"); }],
    ["a Canadian request waits from before", () => { m.shared.mockResolvedValue(AWAITING); }],
    ["a Canadian request was declined", () => { m.shared.mockResolvedValue({ kind: "declined", reason: "Not available yet." }); }],
    ["a Canadian toll-free setup was left half done", () => { ownNumber("awaiting_verification", "not_filed", "+18335550102"); m.reminders.mockResolvedValue({ data: "on", error: null }); }],
    ["setup is not open for this studio", () => { m.own.mockReturnValue(false); }],
    ["setup is not open for this US studio", () => { m.own.mockImplementation((asked: object) => { expect(asked).toEqual({ studioId: "studio", studioCreatedAt: m.createdAt() }); return false; }); inCountry("US"); }],
  ])("says calmly that setup isn't open, with no button, when %s", async (_name, arrange) => {
    arrange();
    const html = await render();
    expect(view(html)).toBe("closed");
    expect(html).toContain("Text messages aren't available for your studio yet. Your emails still go out.");
    expect(html).not.toMatch(/<button|<input|shared number/i);
  });
  it.each([["CA", true], ["CA", false], ["US", true], ["US", false]] as const)("a new studio in %s (setup open: %s) is never told that texts already go out, or from which number", async (country, open) => {
    inCountry(country);
    m.own.mockReturnValue(open);
    const html = await render();
    expect(html).not.toMatch(/shared sender|messages are sent|no sender configured/i);
    expect(html).not.toContain("data-texting-status");
  });
  it("a declined Canadian studio sees why and can ask again where only the shared number is open", async () => {
    m.own.mockReturnValue(true);
    onlySharedOpen();
    m.shared.mockResolvedValue({ kind: "declined", reason: null });
    const html = await render();
    expect(view(html)).toBe("changes_needed");
    expect(html).toContain("Contact Hone support for help.");
    expect(html).toContain('data-testid="shared-number-setup"');
    expect(html).toMatch(/name="consentSharedNumber"[\s\S]*>Continue</);
    expect(html).not.toMatch(/dedicated|testDestination/i);
  });
  it.each([["on", true], ["stopped", false], ["none", false]] as const)("the reminder emails can be stopped while the owner's part is open and they are %s: %s", async (state, shown) => {
    inCountry("US");
    m.own.mockReturnValue(true);
    m.reminders.mockResolvedValue({ data: state, error: null });
    expect((await render()).includes('data-testid="texting-reminder-emails"')).toBe(shown);
  });
  it("a request under review shows no reminder to stop", async () => {
    m.own.mockReturnValue(true);
    m.reminders.mockResolvedValue({ data: "on", error: null });
    ownNumber("awaiting_verification", "pending", "+18335550102");
    expect(await render()).not.toContain('data-testid="texting-reminder-emails"');
  });
  it("the details are prefilled from the studio only", async () => {
    m.own.mockReturnValue(true);
    onlySharedOpen();
    m.shared.mockResolvedValue({ kind: "declined", reason: "Add your studio's name." });
    const html = await render();
    expect(view(html)).toBe("changes_needed");
    expect(html).toContain("Add your studio's name.");
    expect(html).toContain('value="Maple Studio"');
    expect(html).toContain('value="care@maple.example"');
    expect(html).not.toMatch(/private@owner|5550999/);
  });
  it.each([{ kind: "not_available" } as SharedNumberState, ...SHARED_STATES])("a new US studio is offered only its own number, whatever a shared request reads ($kind)", async (shared) => {
    inCountry("US");
    m.shared.mockResolvedValue(shared);
    m.own.mockReturnValue(true);
    const html = await render();
    expect(html).toContain('data-testid="sender-picker"');
    expect(html).toContain("Your studio's texting number");
    expect(html).not.toMatch(/number-choice|shared-number|shared number/i);
  });
  it("a US studio on the shared-number list is still offered only its own toll-free number", async () => {
    inCountry("US");
    m.listed.mockReturnValue(true);
    m.own.mockReturnValue(true);
    const html = await render();
    expect(view(html)).toBe("setup");
    expect(html).toContain("Your studio's texting number");
    expect(html).not.toMatch(/Texting enabled|shared number/i);
  });
  it("a return after asking for the shared number lands on the submitted request and nothing else", async () => {
    onlySharedOpen();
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
    expect(html).not.toMatch(/setup-progress|request-submitted|test-site-tools|own-number-status/);
  });
  it.each([
    ["pending", "Your own number (604) 555-0102 is waiting for approval."],
    ["rejected", "Your own number (604) 555-0102 isn't ready yet. Hone is looking into it."],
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
    expect(html).toContain("Setup stopped, and Hone has to finish it. You don't need to do anything. Email reminders still go out.");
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
    expect(await render()).toMatch(/Your request is being reviewed[\s\S]*Reviews typically take 3–5 business days\./);
  });
  it("a refused US request asks for the correction by Twilio's last day, in the studio's own time", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-22T12:00:00Z"), toFake: ["Date"] });
    vi.stubEnv("TWILIO_HONE_NOTIFICATION_EMAIL", "verification@example.test");
    try {
      inCountry("US");
      ownNumber("awaiting_verification", "needs_changes", "+18445550123");
      m.reading.mockResolvedValue({ approval: "needs_changes", texting: "none", reason: "Carrier codes: 30498. Correct by 2026-12-29T03:30:00.000Z." });
      const html = await render();
      expect(view(html)).toBe("changes_needed");
      expect(steps(html)).toEqual(["done", "done", "current"]);
      expect(html).toContain("Send your changes by December 28 at 10:30 PM to keep your place in the faster review.");
      expect(html).toContain("Review and resubmit");
    } finally {
      vi.useRealTimers();
    }
  });
  it("a refused US request Twilio takes no changes to offers no button at all", async () => {
    inCountry("US");
    ownNumber("awaiting_verification", "rejected", "+18445550123");
    const html = await render();
    expect(html).toContain('data-testid="not-approved"');
    expect(html).toContain("Hone has been told and is looking into it.");
    expect(html).not.toMatch(/<button|contact hone/i);
  });
  it("the carrier simulation shows only on synthetic Kappa for a synthetic number", async () => {
    ownNumber("active", "pending");
    expect(await render()).not.toContain('data-testid="carrier-simulation"');
    onKappa();
    expect(await render()).toMatch(/Request submitted[\s\S]*data-testid="carrier-simulation"/);
    ownNumber("active", "pending", "+14162361234");
    expect(await render()).not.toContain('data-testid="carrier-simulation"');
  });
  it("Hone's review simulation shows only on synthetic Kappa, and only while a shared request waits", async () => {
    const review = 'data-testid="shared-number-review"';
    onlySharedOpen();
    m.shared.mockResolvedValue(AWAITING);
    expect(await render()).not.toContain(review);
    onKappa();
    expect(await render()).toContain(review);
    for (const other of SHARED_STATES.filter((s) => s.kind !== "awaiting_approval")) {
      m.shared.mockResolvedValue(other);
      expect(await render(), other.kind).not.toContain(review);
    }
  });
  it("the simulator sits last, closed, for a ready number on synthetic Kappa, and never in production", async () => {
    sharedApproved();
    expect(await render()).not.toMatch(/text-simulator|test-site-tools/);
    expect(m.visits).not.toHaveBeenCalled();
    onKappa();
    const practice = await render();
    expect(card(practice)).toBe("test_site");
    expect(practice).toMatch(/data-testid="texting-settings"[\s\S]*<details data-testid="test-site-tools">[\s\S]*data-testid="text-simulator"/);
  });
  it("the simulator stays hidden on synthetic Kappa until Hone approves the shared number", async () => {
    onKappa();
    m.shared.mockResolvedValue(AWAITING);
    expect(await render()).not.toContain('data-testid="text-simulator"');
    expect(m.visits).not.toHaveBeenCalled();
  });
});

describe("the owner's choice of texts before the approval", () => {
  const answers = (open: boolean, chosen: object | null) => m.reminders.mockImplementation(async (fn: string) => ({ data: fn === "studio_text_choice" ? { open, chosen } : "none", error: null }));
  const ticked = (html: string) => [...html.matchAll(/<input type="checkbox"[^>]*name="(send_[a-z0-9_]+)"[^>]*>/g)].map(([tag, name]) => [name, / checked=/.test(tag)]);
  beforeEach(() => {
    inCountry("US");
    m.own.mockReturnValue(true);
  });
  it("stays visible and can be changed while Twilio reviews the number", async () => {
    answers(true, { send_confirmation_sms: false, send_24h_sms_reminders: true, send_2h_sms_reminders: true });
    ownNumber("awaiting_verification", "pending", "+18445550123");
    const html = await render();
    expect(html).toContain('data-testid="text-kinds-card"');
    expect(ticked(html)).toEqual([["send_confirmation_sms", false], ["send_24h_sms_reminders", true], ["send_2h_sms_reminders", true]]);
  });
  it.each<[string, () => void]>([
    ["a studio of before the change", () => answers(false, null)],
    ["a read that failed", () => m.reminders.mockResolvedValue({ data: null, error: { code: "XX000" } })],
  ])("is not shown for %s", async (_name, arrange) => {
    arrange();
    ownNumber("awaiting_verification", "pending", "+18445550123");
    expect(await render()).not.toContain("text-kinds");
  });
});
