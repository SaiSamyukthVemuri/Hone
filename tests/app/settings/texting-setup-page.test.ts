import type { ReactNode } from "react";
import { HONE_OPEN_ENV, LEGACY } from "@/tests/fixtures/twilio-accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedTextingState } from "@/lib/sms/shared-texting";

const m = vi.hoisted(() => ({
  us: vi.fn(), canada: vi.fn(), appointmentChanges: vi.fn(), pilot: vi.fn(), switches: vi.fn(),
  country: vi.fn(), smsCountry: vi.fn(), sender: vi.fn(), resolved: vi.fn(), pause: vi.fn(), listed: vi.fn(), own: vi.fn(), reading: vi.fn(),
  recovery: vi.fn(), identity: vi.fn(), subscription: vi.fn(), shared: vi.fn(), profile: vi.fn(), reminders: vi.fn(), createdAt: vi.fn(),
}));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    practitioner: { role: "owner", active: true, studio_id: "11111111-1111-4111-8111-111111111111", user_id: "22222222-2222-4222-8222-222222222222", email: "private@owner.example", phone: "+16045550999" },
    studio: { id: "11111111-1111-4111-8111-111111111111", name: "Maple Studio", timezone: "America/Toronto", created_at: m.createdAt(), postcare_contact_email: "care@maple.example", owner_email: "private@owner.example", send_confirmation_sms: true, ...m.switches() },
  }),
}));
vi.mock("@/lib/sms/canadian-enrollment", () => ({ readCanadianEnrollment: m.canada }));
vi.mock("@/lib/sms/us-texting-entitlement", () => ({ readUsTextingEntitlement: m.us }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/AppointmentChangeSettings", () => ({ AppointmentChangeSettings: m.appointmentChanges }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({
  rpc: (fn: string, args: unknown) => fn === "hone_admin_subscriptions" ? m.subscription(args) :
    fn === "read_us_sms_pilot" ? m.pilot(args) : m.reminders(fn, args),
}) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: m.country }));
vi.mock("@/lib/sms/sender-approval-read", () => ({ readOwnSenderReading: m.reading }));
vi.mock("@/lib/sms/sender-setup-recovery", () => ({ readOwnSenderRecovery: m.recovery }));
vi.mock("@/lib/sms/sms-identity", async (load) => ({ ...(await load<object>()), readStudioSmsIdentity: m.identity }));
vi.mock("@/lib/sms/shared-texting", async (load) => ({ ...(await load<object>()), readSharedTexting: async () => ({ state: m.shared(), byItself: true }) }));
vi.mock("@/lib/sms/sender-status", async (load) => ({ ...(await load<object>()), readOwnStudioSmsSender: m.sender }));
vi.mock("@/lib/sms/studio-sender", async (load) => ({ ...(await load<object>()), resolveStudioSmsSender: m.resolved }));
vi.mock("@/lib/sms/studio-pause", async (load) => ({ ...(await load<object>()), readStudioSmsPauseState: m.pause }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: m.smsCountry }));
vi.mock("@/lib/sms/studio-allowlist", async (load) => ({ ...(await load<object>()), studioMaySendSms: m.listed, studioMaySetUpTexts: m.own }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: () => "fake", pickerWebhookUrls: () => ({}) }));
vi.mock("@/lib/sms/studio-twilio", () => ({ studioStatusReader: async () => null }));
vi.mock("@/lib/sms/test-phone-verification", () => ({ pickerVerificationProvider: () => ({}) }));
vi.mock("@/lib/sms/customer-profile", async (load) => ({ ...(await load<object>()), createCustomerProfileStore: () => ({ read: m.profile }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/components/pending-link", () => ({ PendingLink: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/settings/view-heading", () => ({ OwnerOnlyNotice: () => null, STUDIO_WIDE_SCOPE: "", SettingsViewHeading: () => null }));

const { default: Page } = await import("@/app/(app)/settings/integrations/text-messaging/page");
const { renderToStaticMarkup } = await import("react-dom/server");
const row = (over: Record<string, unknown>) => ({ ok: true, sender: { id: "s", studio_id: "11111111-1111-4111-8111-111111111111", status: "active", phone_number: null, last_error_code: null, last_test_ok_at: null, ...over } });
const render = async () => renderToStaticMarkup((await Page()) as ReactNode).replace(/&#x27;/g, "'");
const SHARED_NUMBER = "+14165550100";
const inCountry = (country: "CA" | "US") => {
  m.country.mockResolvedValue({ ok: true, jurisdiction: { country } });
  m.smsCountry.mockResolvedValue(country);
};
const sharedApproved = () => {
  m.shared.mockReturnValue("on");
  m.resolved.mockResolvedValue({ ok: true, source: "shared", account: LEGACY, messagingServiceSid: null, senderE164: SHARED_NUMBER });
  m.reading.mockResolvedValue({ approval: "pending", texting: "shared", reason: null });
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
  inCountry("CA");
  m.us.mockResolvedValue("legacy");
  m.pilot.mockResolvedValue({ data: { state: "unavailable" }, error: null });
  m.canada.mockImplementation(async () => ({ revision: "33333333-3333-4333-8333-333333333333", state: m.shared(), mode: "legacy" }));
  m.appointmentChanges.mockResolvedValue(null);
  m.sender.mockResolvedValue({ ok: true, sender: null });
  m.resolved.mockResolvedValue({ ok: false, reason: "no_active_sender" });
  m.pause.mockResolvedValue("not_paused");
  m.listed.mockReturnValue(false);
  m.own.mockReturnValue(false);
  m.reading.mockResolvedValue({ approval: "pending", texting: "none", reason: null });
  m.recovery.mockResolvedValue(null);
  m.createdAt.mockReturnValue("2026-12-23T00:00:00Z");
  m.reminders.mockResolvedValue({ data: "none", error: null });
  m.subscription.mockResolvedValue({ data: [{ studio_id: "11111111-1111-4111-8111-111111111111", status: "active", cancel_at: null }], error: null });
  m.identity.mockResolvedValue(null);
  m.shared.mockReturnValue("not_open" satisfies SharedTextingState);
  m.profile.mockResolvedValue(null);
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC-test");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token-test");
  for (const [name, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(name, value);
  vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", "11111111-1111-4111-8111-111111111111");
  vi.stubEnv("TWILIO_HONE_NOTIFICATION_EMAIL", "verification@example.test");
});
afterEach(() => vi.unstubAllEnvs());

describe("the texting setup page", () => {
  it("a studio with no country gets a full-size link to set it", async () => {
    m.country.mockResolvedValue({ ok: true, jurisdiction: null });
    m.smsCountry.mockResolvedValue("missing");
    const html = await render();
    expect(view(html)).toBe("closed");
    expect(html).toContain("Hone doesn't have your studio's country yet. Contact Hone support to add it.");
    expect(html).not.toContain("<a ");
  });
  it.each<[string, () => void]>([
    ["the shared number is not open for Canada", () => { m.shared.mockReturnValue("not_open"); }],
    ["the database does not know the shared number yet", () => { m.shared.mockReturnValue("not_available"); }],
    ["setup is not open for this US studio", () => { m.own.mockReturnValue(false); inCountry("US"); }],
  ])("says calmly that setup isn't open, with no button, when %s", async (_name, arrange) => {
    arrange();
    const html = await render();
    expect(view(html)).toBe("closed");
    expect(html).toContain("Text setup isn't open for your studio yet. Your email settings stay the same.");
    expect(html).not.toMatch(/<button|<input|shared number/i);
  });
  it.each([["CA", true], ["CA", false], ["US", true], ["US", false]] as const)("a new studio in %s (setup open: %s) is never told that texts already go out, or from which number", async (country, open) => {
    inCountry(country);
    m.own.mockReturnValue(open);
    const html = await render();
    expect(html).not.toMatch(/shared sender|messages are sent|no sender configured/i);
    expect(html).not.toContain("data-texting-status");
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
  it.each(["past_due", "paused", "canceled", "missing", "unknown", "unreadable"])("an invited studio with a %s payment state has no purchase controls", async (status) => {
    inCountry("US");
    m.own.mockReturnValue(true);
    m.subscription.mockResolvedValue({
      data: status === "missing" ? [] : [{ studio_id: "11111111-1111-4111-8111-111111111111", status, cancel_at: null }],
      error: status === "unreadable" ? { code: "08006" } : null,
    });
    const html = await render();
    expect(m.subscription).toHaveBeenCalledWith({ p_studio: "11111111-1111-4111-8111-111111111111" });
    expect(html).not.toContain("Choose your number");
    if (status === "unknown" || status === "unreadable") {
      expect(card(html)).toBe("unreadable");
    } else {
      expect(view(html)).toBe("closed");
      expect(html).toContain("Texts come with a Hone plan. Your email settings stay the same.");
    }
  });
  it("a held number and shared Canadian routing do not use the initial purchase check", async () => {
    m.own.mockReturnValue(true);
    inCountry("US");
    ownNumber("awaiting_verification", "pending", "+18445550123");
    expect(view(await render())).toBe("waiting");
    inCountry("CA");
    m.sender.mockResolvedValue({ ok: true, sender: null });
    sharedApproved();
    expect(view(await render())).toBe("ready");
    expect(m.subscription).not.toHaveBeenCalled();
  });
  it("a US studio on the shared-number list is still offered only its own toll-free number", async () => {
    inCountry("US");
    m.listed.mockReturnValue(true);
    m.own.mockReturnValue(true);
    const html = await render();
    expect(view(html)).toBe("setup");
    expect(html).toContain("Choose your number");
    expect(html).not.toMatch(/Texting enabled|shared number/i);
  });
  it("an existing Canadian studio turns texts on alone: one button, what clients get, STOP and the terms, and no form or approval", async () => {
    m.shared.mockReturnValue("off");
    const html = await render();
    expect(view(html)).toBe("turn_on");
    expect(html).toContain('data-testid="turn-on-texts"');
    for (const said of [
      "Turning on texts enables booking confirmations and 24-hour reminders.",
      "Your other text and email settings stay the same.",
      "Clients must agree to appointment texts themselves.",
      "Waitlist texts require a separate personal choice.",
      "Each text names your studio.",
      "A STOP to this number stops texts from every studio using it.",
    ]) expect(html).toContain(said);
    expect(html).not.toContain("Everyone else keeps getting email.");
    expect(html).toMatch(/<a href="\/sms-terms"[^>]*>SMS Terms<\/a>/);
    expect([...html.matchAll(/<button[^>]*>/g)]).toHaveLength(1);
    expect(html).not.toMatch(/<input(?![^>]*type="hidden")|setup-progress|request|approv/i);
  });
  it("a Canadian studio without a running plan is told so, with a link to its plan and no button", async () => {
    m.shared.mockReturnValue("no_plan");
    const html = await render();
    expect(view(html)).toBe("closed");
    expect(html).toContain("Texts come with a Hone plan. Your email settings stay the same.");
    expect(html).toContain('href="/settings/subscription"');
    expect(html).not.toContain("<button");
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
    expect(html).toContain("Setup stopped, and Hone has to finish it. You don't need to do anything. Your email settings stay the same.");
    expect(html).not.toMatch(/reload/i);
    expect(html).not.toMatch(/<button|<input/);
  });
  it("a held number outside the one-studio window cannot start a filing", async () => {
    inCountry("US");
    ownNumber("awaiting_verification", "not_filed", "+18445550123");
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", "22222222-2222-4222-8222-222222222222");
    const html = await render();
    expect(html).not.toContain('data-testid="toll-free-verification"');
    expect(html).not.toContain("Review and resubmit");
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
});

describe("the owner's choice of texts before the approval", () => {
  const answers = (open: boolean, chosen: object | null) => m.reminders.mockImplementation(async (fn: string) => ({ data: fn === "studio_text_choice" ? { open, chosen } : "none", error: null }));
  const ticked = (html: string) => [...html.matchAll(/<input type="checkbox"[^>]*name="(send_[a-z0-9_]+)"[^>]*>/g)].map(([tag, name]) => [name, / checked=/.test(tag)]);
  beforeEach(() => { m.own.mockReturnValue(true); inCountry("US"); });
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

describe("managed texting access", () => {
  const studio = "11111111-1111-4111-8111-111111111111";
  const owner = "22222222-2222-4222-8222-222222222222";
  const revision = "33333333-3333-4333-8333-333333333333";
  const grant = () => ({
    state: "offered", grant_id: revision, expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    terms_version: "us_sms_pilot_v1", max_parts: 117, confirmations: false, reminder_24h: false, reminder_2h: false,
  });
  function reviewing(choices: number, saved = 7) {
    inCountry("US");
    m.us.mockResolvedValue("sponsored");
    m.identity.mockResolvedValue({ displayName: "Spruce", helpContact: "private@support.example" });
    m.switches.mockReturnValue({
      send_confirmation_sms: !!(saved & 1), send_24h_sms_reminders: !!(saved & 2),
      send_2h_sms_reminders: !!(saved & 4), send_waitlist_invitation_sms: true,
    });
    m.pilot.mockResolvedValue({ data: {
      ...grant(), state: "accepted", confirmations: !!(choices & 1),
      reminder_24h: !!(choices & 2), reminder_2h: !!(choices & 4),
    }, error: null });
    ownNumber("awaiting_verification", "not_filed", "+18445550123");
  }

  it.each([
    [1, "booking confirmations"], [2, "24-hour reminders"], [3, "booking confirmations and 24-hour reminders"],
    [4, "2-hour reminders"], [5, "booking confirmations and 2-hour reminders"], [6, "24-hour reminders and 2-hour reminders"],
    [7, "booking confirmations, 24-hour reminders, and 2-hour reminders"],
  ] as const)("shows the exact optional consent for receipt %s before filing, without a real opt-in", async (mask, purpose) => {
    reviewing(mask);
    const html = await render();
    const preview = html.split('data-testid="pilot-consent-preview"')[1]!.split("</details>")[0]!;
    expect(preview).toContain(`This studio currently offers only ${purpose} by text.`);
    expect(preview).toContain("Changes, cancellations and waitlist texts aren’t included.");
    expect(preview).toContain(`I agree to receive only ${purpose} by text from Spruce through Hone.`);
    expect(preview).toContain("Reply STOP to opt out or HELP for help.");
    expect(preview).toContain("Consent is optional and is not required to book.");
    expect(preview).toContain('href="/sms-terms"');
    expect(preview).toContain('href="/privacy#appointment-text-messages"');
    expect(preview).toMatch(/<input [^>]*disabled/);
    expect(preview).not.toMatch(/checked=|name=|<form|<button|Maple|@|[0-9]{10}/);
    expect(html).toContain('data-testid="toll-free-verification"');
    expect(m.reminders.mock.calls.map(([fn]) => fn)).not.toContain("client_sms_scope");
  });

  it("narrows the preview to the saved settings and excludes unreadable or unrelated arrangements", async () => {
    reviewing(5, 6);
    expect(await render()).toContain("I agree to receive only 2-hour reminders by text from Spruce through Hone.");
    reviewing(5, 2);
    expect(await render()).not.toContain("pilot-consent-preview");
    reviewing(1);
    m.identity.mockResolvedValueOnce(null).mockResolvedValueOnce({ displayName: "Bad\nname", helpContact: "unusable" });
    for (let i = 0; i < 2; i++) expect(await render()).not.toContain("pilot-consent-preview");
    m.us.mockResolvedValueOnce("paid").mockResolvedValueOnce("billing_review");
    for (let i = 0; i < 2; i++) expect(await render()).not.toContain("pilot-consent-preview");
    m.pilot.mockResolvedValueOnce({ data: grant(), error: null }).mockResolvedValueOnce({ data: null, error: "held" });
    for (let i = 0; i < 2; i++) expect(await render()).not.toContain("pilot-consent-preview");
    inCountry("CA");
    expect(await render()).not.toContain("pilot-consent-preview");
  });

  it("discards a stale setup preference read for a limited grant while retaining ordinary sponsored choices", async () => {
    inCountry("US");
    m.us.mockResolvedValue("sponsored");
    m.reminders.mockImplementation(async (fn: string) => ({
      data: fn === "studio_text_choice" ? { open: true, chosen: null } : "none", error: null,
    }));
    ownNumber("awaiting_verification", "pending", "+18445550123");
    m.pilot.mockResolvedValueOnce({ data: { ...grant(), state: "accepted", reminder_24h: true }, error: null });
    const limited = await render();
    expect(limited).toContain("Choices on the receipt · 24-hour reminders");
    expect(limited).not.toContain('data-testid="text-kinds');
    expect(limited).toContain("You can turn off saved text settings");
    expect(await render()).toContain('data-testid="text-kinds-card"');
  });
  it("holds setup if the kind of sponsorship cannot be determined", async () => {
    inCountry("US");
    m.us.mockResolvedValue("sponsored");
    m.pilot.mockResolvedValueOnce({ data: null, error: { code: "unreadable" } });
    const html = await render();
    expect(html).toContain("couldn’t verify sponsorship details");
    expect(html).toContain("You can turn off saved text settings");
    expect(html).not.toMatch(/text-kinds|Choose your number|Texting enabled/);
  });
  it("shows a verified US offer without inheriting a saved confirmation switch or requiring a plan", async () => {
    inCountry("US");
    m.us.mockResolvedValue("no_plan");
    const offer = grant();
    m.pilot.mockResolvedValue({ data: offer, error: null });
    const html = await render();
    expect(m.pilot).toHaveBeenCalledExactlyOnceWith({ p_studio_id: studio, p_owner_user_id: owner });
    expect(html).toContain("US text sponsorship offer");
    expect(html).toContain("Accept sponsorship");
    expect(html).toContain("No subscription purchase is required");
    expect(html).toContain("Text setup is off");
    expect(html).toContain("117");
    expect(html).toContain(offer.expires_at);
    expect(html).not.toMatch(/Choose your number|Review and resubmit|Texting enabled|requires an eligible plan|See your plan/);
    const panel = html.split('data-testid="us-sms-pilot"')[1]!.split("</section>")[0]!;
    expect(panel.match(/type="checkbox"/g)).toHaveLength(4);
    expect(panel).not.toMatch(/checked=""|name="send_|waitlist_invitation/);
    for (const raw of [studio, owner, revision, "private@owner.example"]) expect(panel).not.toContain(raw);
    expect(m.subscription).not.toHaveBeenCalled();
  });
  it("never tries the US grant for Canada and keeps paid setup independent before acceptance", async () => {
    m.pilot.mockResolvedValue({ data: grant(), error: null });
    expect(await render()).not.toContain("us-sms-pilot");
    expect(m.pilot).not.toHaveBeenCalled();
    inCountry("US");
    m.us.mockResolvedValue("paid");
    const html = await render();
    expect(html).toContain("Your paid Hone plan includes text setup");
    expect(html).toContain("Choose your number");
    expect(html).toContain("Decline offer");
    expect(html).not.toContain("Accept sponsorship");
  });
  it.each(["paid", "sponsored"])("preserves ordinary %s choices only for never-accepted offers", async access => {
    inCountry("US");
    m.us.mockResolvedValue(access);
    m.reminders.mockImplementation(async (fn: string) => ({
      data: fn === "studio_text_choice" ? { open: true, chosen: null } : "none", error: null,
    }));
    ownNumber("awaiting_verification", "pending", "+18445550123");
    for (const offer of [grant(), { ...grant(), state: "revoked" },
      { ...grant(), state: "expired", expires_at: new Date(0).toISOString() }]) {
      m.pilot.mockResolvedValueOnce({ data: offer, error: null });
      const ordinary = await render();
      expect(ordinary).toContain('data-testid="text-kinds-card"');
      expect(ordinary).not.toContain("Accept sponsorship");
      if (offer.state === "offered") expect(ordinary).toContain("Decline offer");
      m.pilot.mockResolvedValueOnce({ data: { ...offer, reminder_2h: true }, error: null });
      expect(await render()).not.toContain('data-testid="text-kinds');
    }
    m.reminders.mockResolvedValue({ data: { open: false, chosen: null }, error: null });
    m.pilot.mockResolvedValueOnce({ data: grant(), error: null });
    expect(await render()).not.toContain('data-testid="text-kinds');
  });
  it("keeps a held selection closed after reload without hiding the owner's off controls", async () => {
    inCountry("US");
    m.us.mockResolvedValue("account_stopped");
    m.pilot.mockResolvedValueOnce({ data: { ...grant(), state: "accepted", reminder_24h: true }, error: null });
    const html = await render();
    expect(html).toContain("Do not retry");
    expect(html).toContain("Contact Hone support");
    expect(html).toContain("End sponsorship");
    expect(html).toContain("You can turn off saved text settings");
    expect(html).not.toMatch(/text-kinds|Choose your number|Texting enabled|Accept sponsorship|See your plan/);
  });
  it.each(["billing_review", "paid"])("keeps an accepted grant withdrawable and never converts it under %s", async access => {
    inCountry("US");
    m.us.mockResolvedValue(access);
    m.pilot.mockResolvedValueOnce({ data: { ...grant(), state: "accepted", reminder_24h: true }, error: null });
    const html = await render();
    expect(html).toContain("End sponsorship");
    expect(html).toContain("You can turn off saved text settings");
    expect(html).not.toMatch(/text-kinds|Choose your number|Texting enabled|Accept sponsorship/);
    m.pilot.mockResolvedValueOnce({ data: grant(), error: { code: "timeout" } });
    expect(await render()).not.toMatch(/text-kinds|Choose your number|Texting enabled|Accept sponsorship/);
  });
  it("does not grant setup from a receipt, a missing read or a request for paused access", async () => {
    inCountry("US");
    m.us.mockResolvedValue("paused");
    m.pilot.mockResolvedValue({ data: { ...grant(), state: "accepted", reminder_2h: true }, error: null });
    const html = await render();
    expect(html).toContain("End sponsorship");
    expect(html).toContain("Choices on the receipt · 2-hour reminders");
    expect(html).not.toMatch(/Texting enabled|Choose your number|Accept sponsorship/);
    m.pilot.mockResolvedValue({ data: grant(), error: { message: "private failure" } });
    const failed = await render();
    expect(failed).toContain("couldn’t verify sponsorship details");
    expect(failed).not.toMatch(/private failure|Accept sponsorship|Choose your number/);
  });
  it.each(["controlled", "general"])("shows the current Canadian %s terms and selected settings without a purchase", async (mode) => {
    m.shared.mockReturnValue("off");
    m.canada.mockResolvedValue({ revision, state: "off", mode });
    const html = await render();
    expect(view(html)).toBe("turn_on");
    expect(html).toContain("Your current choices are Booking confirmations.");
    expect(html).toContain("Your current text and email settings stay the same");
    expect(html).toContain("STOP to this number stops texts from every studio");
    expect(html).toContain("Waitlist texts require a separate personal choice");
    expect(html).not.toContain("Choose your number");
    expect(html).not.toContain(owner);
    expect(html).not.toContain(revision);
    expect(m.us).not.toHaveBeenCalled();
    expect(m.subscription).not.toHaveBeenCalled();
  });

  it("keeps the existing listed number and never offers another agreement", async () => {
    m.listed.mockReturnValue(true);
    sharedApproved();
    const html = await render();
    expect(card(html)).toBe("on");
    expect(html).not.toContain("turn-on-texts");
    expect(m.canada).not.toHaveBeenCalled();
    expect(m.us).not.toHaveBeenCalled();
  });

  it("a mismatched second read never offers the old button", async () => {
    m.shared.mockReturnValue("off");
    for (const policy of [null, { revision, state: "not_open", mode: "controlled" }]) {
      m.canada.mockResolvedValue(policy);
      const html = await render();
      expect(card(html)).toBe("unreadable");
      expect(html).not.toContain("turn-on-texts");
    }
  });

  it.each(["not_open", "no_plan"])("keeps saved choices available to turn off when Canadian access is %s", async (state) => {
    m.shared.mockReturnValue(state);
    m.canada.mockResolvedValue({ revision, state, mode: "general" });
    const html = await render();
    expect(view(html)).toBe("closed");
    expect(html).toContain("You can turn off saved text settings");
    expect(html).not.toMatch(/turn-on-texts|Texting enabled|Choose your number/);
    expect(m.appointmentChanges).toHaveBeenCalledWith({ studioId: studio });
  });

  it.each(["paid", "sponsored"])("only the current %s US owner is offered setup without a legacy invitation", async (status) => {
    inCountry("US");
    m.own.mockReturnValue(false);
    m.us.mockResolvedValue(status);
    const html = await render();
    expect(html).toContain("Choose your number");
    expect(html).toContain(status === "paid" ? "paid Hone plan" : "sponsoring");
    expect(m.us).toHaveBeenCalledWith(expect.anything(), studio, "setup", owner);
    expect(m.canada).not.toHaveBeenCalled();
    expect(m.subscription).not.toHaveBeenCalled();
  });

  it.each(["out_of_scope", "no_plan", "sponsor_revoked", "sponsor_expired", "billing_review", "unreadable"])(
    "a managed US refusal (%s) cannot fall through to a legacy invitation", async (status) => {
      inCountry("US");
      m.own.mockReturnValue(true);
      m.us.mockResolvedValue(status);
      const html = await render();
      expect(html).not.toMatch(/Choose your number|Review and resubmit|turn-on-texts|Texting enabled/);
      expect(html).toContain("You can turn off saved text settings");
      expect(m.subscription).not.toHaveBeenCalled();
    },
  );

  it("rechecks the filing and correction stages independently, preserving the status when access is held", async () => {
    inCountry("US");
    m.us.mockResolvedValue("out_of_scope");
    ownNumber("awaiting_verification", "not_filed", "+18445550123");
    expect(await render()).not.toContain('data-testid="toll-free-verification"');
    expect(m.us).toHaveBeenLastCalledWith(expect.anything(), studio, "filing", owner);
    ownNumber("awaiting_verification", "pending", "+18445550123");
    expect(view(await render())).toBe("waiting");
    ownNumber("awaiting_verification", "needs_changes", "+18445550123");
    expect(await render()).not.toContain("Review and resubmit");
    expect(m.us).toHaveBeenLastCalledWith(expect.anything(), studio, "correction", owner);
    expect(m.profile).not.toHaveBeenCalled();
  });
});
