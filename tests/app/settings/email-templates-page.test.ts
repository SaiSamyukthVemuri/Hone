import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({ requirePractitionerWithStudio: vi.fn() }));
const send = vi.hoisted(() => ({ sendEmailSafely: vi.fn() }));
const store = vi.hoisted(() => ({ loadStudioBranding: vi.fn(), loadTemplateState: vi.fn(), loadBrandingHistory: vi.fn(), getPractitionersForStudio: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: queries.requirePractitionerWithStudio,
  getCurrentPractitionerWithStudio: queries.requirePractitionerWithStudio,
  getPractitionersForStudio: store.getPractitionersForStudio,
}));
vi.mock("@/lib/email/send-appointment", () => ({ sendEmailSafely: send.sendEmailSafely }));
vi.mock("@/lib/email/templates-store", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/templates-store")>()),
  loadStudioBranding: store.loadStudioBranding,
  loadTemplateState: store.loadTemplateState,
  loadBrandingHistory: store.loadBrandingHistory,
}));

import Page from "@/app/(app)/settings/messages/email-templates/page";
import { sendTestEmailAction } from "@/app/(app)/settings/messages/email-templates/actions";
import { TEMPLATES } from "@/lib/email/render/registry";
import { EmailTemplatesNotSetUpError } from "@/lib/email/templates-store";

const owner = {
  practitioner: { id: "p-1", role: "owner", active: true },
  studio: { id: "s-1", name: "Synthetic Studio", slug: "synthetic", timezone: "America/Toronto", address: "1 Example St", address_visibility: "both", owner_email: "owner@synthetic.example", postcare_contact_email: null },
  user: { id: "u-1" },
};

async function resolve(node: unknown, depth = 0): Promise<unknown> {
  if (depth > 6) return node;
  if (isValidElement(node) && typeof node.type === "function" && node.type.constructor.name === "AsyncFunction") {
    return resolve(await (node.type as (p: unknown) => unknown)(node.props), depth + 1);
  }
  return node;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  queries.requirePractitionerWithStudio.mockResolvedValue(owner);
  send.sendEmailSafely.mockResolvedValue({ ok: true });
  store.loadStudioBranding.mockResolvedValue({ revision: 0, branding: {}, logoPath: null });
  store.loadBrandingHistory.mockResolvedValue([]);
  store.getPractitionersForStudio.mockResolvedValue([{ user_id: "u-1", display_name: "Jordan Lee" }]);
  store.loadTemplateState.mockImplementation(async (_s: string, key: keyof typeof TEMPLATES) => ({
    templateKey: key,
    content: TEMPLATES[key].defaultContent(),
    override: null,
    draftVersion: 0,
    publishedVersion: 0,
    publishedIsDefault: true,
    unreadable: false,
    history: [],
  }));
});

describe("Settings > Messages > Email templates", () => {
  it("opens the owner's editor with a sandboxed live preview built from their studio", async () => {
    const html = renderToStaticMarkup((await resolve(await Page({ searchParams: Promise.resolve({ template: "booking_confirmation" }) }))) as ReactElement);
    expect(store.loadTemplateState).toHaveBeenCalledWith("s-1", "booking_confirmation");
    expect(html).toContain("<iframe");
    expect(html).toContain('sandbox=""');
    expect(html).toContain("Synthetic Studio");
    expect(html).toContain("Your clients still receive your current emails");
    expect(html).toContain("Starting design");
    expect(html).toContain("Sections and order");
    expect(html).toContain("Test emails are not set up on this site.");
    expect(send.sendEmailSafely).not.toHaveBeenCalled();
  });

  it("tells the owner of a switched-on studio that clients get what is published", async () => {
    queries.requirePractitionerWithStudio.mockResolvedValue({ ...owner, studio: { ...owner.studio, email_templates_activated_at: "2026-12-20T00:00:00Z" } });
    const html = renderToStaticMarkup((await resolve(await Page({ searchParams: Promise.resolve({}) }))) as ReactElement);
    expect(html).toContain("clients get what you publish here");
    expect(html).not.toContain("nothing you publish here is sent yet");
  });

  it.each(["waitlist_confirmation", "client_cancel_confirmation", "refund_confirmation", "waitlist_invitation_reminder", "waitlist_invitation_withdrawn", "postcare_aftercare"])("never says clients get the published design of %s, which no email uses", async (template) => {
    for (const activated of ["2026-12-20T00:00:00Z", null]) {
      queries.requirePractitionerWithStudio.mockResolvedValue({ ...owner, studio: { ...owner.studio, email_templates_activated_at: activated } });
      const html = renderToStaticMarkup((await resolve(await Page({ searchParams: Promise.resolve({ template }) }))) as ReactElement);
      expect(html).toContain("Hone doesn&#x27;t use the design you publish for this email yet");
      expect(html).not.toContain("clients get what you publish here");
      expect(html).not.toContain("until new emails are switched on");
    }
  });

  it("before the template tables exist, says so instead of failing, and offers no editor", async () => {
    store.loadStudioBranding.mockRejectedValue(new EmailTemplatesNotSetUpError("email branding read failed"));
    const html = renderToStaticMarkup((await resolve(await Page({ searchParams: Promise.resolve({}) }))) as ReactElement);
    expect(html).toContain("Email templates aren&#x27;t available yet.");
    expect(html).toContain("Your clients still get Hone&#x27;s current emails");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("Publish");
  });

  it("any other read failure still reaches the error page, never the not-available note", async () => {
    store.loadTemplateState.mockRejectedValue(new Error("email template read failed"));
    await expect(Page({ searchParams: Promise.resolve({}) })).rejects.toThrow("email template read failed");
  });

  it("a test send whose branding cannot be read is refused, not thrown", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    store.loadStudioBranding.mockRejectedValue(new EmailTemplatesNotSetUpError("email branding read failed"));
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0, branding: {} })).toEqual({ ok: false, reason: "send_failed" });
    expect(send.sendEmailSafely).not.toHaveBeenCalled();
  });

  it("version history says who published each version and when, in the studio's zone, and never sends user ids", async () => {
    store.loadTemplateState.mockImplementation(async (_s: string, key: keyof typeof TEMPLATES) => ({
      templateKey: key,
      content: TEMPLATES[key].defaultContent(),
      override: null,
      draftVersion: 0,
      publishedVersion: 2,
      publishedIsDefault: false,
      unreadable: false,
      history: [
        { id: "v2", version: 2, state: "published", source: "revert", createdAt: "2026-12-16T18:00:00Z", publishedAt: "2026-12-16T19:05:00Z", authorId: "u-1" },
        { id: "v1", version: 1, state: "superseded", source: "edit", createdAt: "2026-12-15T15:00:00Z", publishedAt: "2026-12-15T15:30:00Z", authorId: "u-gone" },
      ],
    }));
    store.loadBrandingHistory.mockResolvedValue([{ revision: 3, publishedAt: "2026-12-16T19:05:00Z", authorId: "u-1" }]);
    const html = renderToStaticMarkup((await resolve(await Page({ searchParams: Promise.resolve({}) }))) as ReactElement);
    expect(html).toContain("An earlier version, brought back");
    expect(html).toContain("Your edit");
    expect(html, "version numbers have gaps, so they are never shown").not.toMatch(/Version \d/);
    expect(html).toContain("Dec 16, 2026, 2:05 PM · Jordan Lee");
    expect(html).toContain("Dec 15, 2026, 10:30 AM · A former team member");
    expect(html).toContain("Current branding");
    expect(html).toContain("In use");
    expect(html).not.toContain("u-1");
    expect(html).not.toContain("u-gone");
  });

  it("one grouped picker chooses the email and says what it is for, and that missed-appointment emails are not sent yet", async () => {
    const html = renderToStaticMarkup((await resolve(await Page({ searchParams: Promise.resolve({ template: "appointment_missed" }) }))) as ReactElement);
    expect(store.loadTemplateState).toHaveBeenCalledWith("s-1", "appointment_missed");
    expect(html).toContain("Hone doesn&#x27;t send it yet");
    expect(html).toContain('<label for="email-template-picker"');
    for (const g of ["Booking", "Waitlist", "Intake and consent", "Portal"]) expect(html).toContain(`<optgroup label="${g}">`);
    expect(html).toMatch(/<option value="appointment_missed" selected="">Missed appointment<\/option>/);
  });

  it("an unknown template falls back to the reminder", async () => {
    await resolve(await Page({ searchParams: Promise.resolve({ template: "../../etc" }) }));
    expect(store.loadTemplateState).toHaveBeenCalledWith("s-1", "appointment_reminder");
  });

  it("sends the editor's unsaved wording as a test, and refuses wording that does not parse", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    const content = TEMPLATES.appointment_reminder.defaultContent();
    content.subject = [{ type: "text", text: "A fresh subject from " }, { type: "field", key: "studio.name" }];
    const ok = await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0, content, branding: { primaryColor: "#37618D" } });
    expect(ok.ok).toBe(true);
    expect(send.sendEmailSafely.mock.calls[0][0].subject).toMatch(/^\[TEST\] A fresh subject from /);
    content.subject = [{ type: "field", key: "client.firstName" }];
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0, content })).toEqual({ ok: false, reason: "invalid" });
    expect(send.sendEmailSafely).toHaveBeenCalledTimes(1);
  });

  it("sends a test only to an allowlisted inbox, marked TEST", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    const r = await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0 });
    expect(r).toEqual({ ok: true, sentTo: "q***@test.example" });
    const arg = send.sendEmailSafely.mock.calls[0][0];
    expect(arg.to).toBe("qa-inbox@test.example");
    expect(arg.subject.startsWith("[TEST] ")).toBe(true);
    expect(arg.text).toContain("TEST EMAIL");
  });

  it("a test carries the treatment-time line exactly when the studio shows it to clients", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    const input = { templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0 };
    await sendTestEmailAction(input);
    queries.requirePractitionerWithStudio.mockResolvedValue({ ...owner, studio: { ...owner.studio, show_treatment_time_to_clients: true } });
    await sendTestEmailAction(input);
    const [off, on] = send.sendEmailSafely.mock.calls.map((c) => c[0].text as string);
    expect(off).not.toContain("Treatment time so far");
    expect(on).toContain("Treatment time so far: 1h 35m");
  });

  it("a test replies to the address the real email replies to", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    for (const templateKey of ["booking_confirmation", "appointment_reminder", "portal_message", "intake_reminder", "intake_request", "waitlist_invitation"]) {
      await sendTestEmailAction({ templateKey, designKey: "minimal", source: "studio", recipientIndex: 0 });
    }
    expect(send.sendEmailSafely.mock.calls.map((c) => c[0].studioIdentity)).toEqual([
      { displayName: "Synthetic Studio", replyTo: "owner@synthetic.example" },
      { displayName: "Synthetic Studio", replyTo: "owner@synthetic.example" },
      { displayName: "Synthetic Studio", replyTo: "owner@synthetic.example" },
      { displayName: "Synthetic Studio", replyTo: null },
      { displayName: "Synthetic Studio", replyTo: null },
      { displayName: "Synthetic Studio", replyTo: null },
    ]);
  });

  it("refuses on the production address, without an allowlist, or outside it", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://hone.care");
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0 })).toEqual({ ok: false, reason: "test_sending_off" });
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 3 })).toEqual({ ok: false, reason: "recipient_not_allowed" });
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "");
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0 })).toEqual({ ok: false, reason: "test_sending_off" });
    expect(send.sendEmailSafely).not.toHaveBeenCalled();
  });

  it("on the Kappa test site, captures the exact TEST email for the owner and never calls the sender", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    const r = await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0 });
    expect(send.sendEmailSafely).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
    if (!r.ok || !r.captured) throw new Error("expected a captured email");
    expect(r.sentTo).toBe("q***@test.example");
    expect(r.captured.subject.startsWith("[TEST] ")).toBe(true);
    expect(r.captured.text).toContain("TEST EMAIL");
    expect(r.captured.html).toContain("TEST");
  });

  it("capture mode stays off without an allowlist and never applies on hone.care", async () => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0 })).toEqual({ ok: false, reason: "test_sending_off" });
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://hone.care");
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0 })).toEqual({ ok: false, reason: "test_sending_off" });
    expect(send.sendEmailSafely).not.toHaveBeenCalled();
  });

  it("sample studios are refused for a test send unless the QA switch is on, and never on hone.care", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    const sample = { templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 0 };
    expect(await sendTestEmailAction(sample)).toEqual({ ok: false, reason: "invalid" });
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    const r = await sendTestEmailAction(sample);
    expect(r.ok).toBe(true);
    if (!r.ok || !r.captured) throw new Error("expected a captured sample");
    expect(r.captured.html).toContain(`>${r.captured.from.replace(/&/g, "&amp;")}</span>`);
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://hone.care");
    expect(await sendTestEmailAction(sample)).toEqual({ ok: false, reason: "invalid" });
    expect(send.sendEmailSafely).not.toHaveBeenCalled();
  });

  it("the test email comes from the same sender name as real emails, while the design shows its own name", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0, branding: { displayName: "Northside" } });
    const arg = send.sendEmailSafely.mock.calls[0][0];
    expect(arg.studioIdentity.displayName).toBe("Synthetic Studio");
    expect(arg.html).toContain(">Northside</span>");
  });

  it("refuses a practitioner", async () => {
    queries.requirePractitionerWithStudio.mockResolvedValue({ ...owner, practitioner: { ...owner.practitioner, role: "practitioner" } });
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "studio", recipientIndex: 0 })).toEqual({ ok: false, reason: "not_owner" });
  });
});
