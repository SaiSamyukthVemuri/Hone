import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({ requirePractitionerWithStudio: vi.fn() }));
const send = vi.hoisted(() => ({ sendEmailSafely: vi.fn() }));
const store = vi.hoisted(() => ({ loadStudioBranding: vi.fn(), loadTemplateState: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: queries.requirePractitionerWithStudio,
  getCurrentPractitionerWithStudio: queries.requirePractitionerWithStudio,
}));
vi.mock("@/lib/email/send-appointment", () => ({ sendEmailSafely: send.sendEmailSafely }));
vi.mock("@/lib/email/templates-store", async (orig) => ({
  ...(await orig<typeof import("@/lib/email/templates-store")>()),
  loadStudioBranding: store.loadStudioBranding,
  loadTemplateState: store.loadTemplateState,
}));

import Page from "@/app/(app)/settings/messages/email-templates/page";
import { sendTestEmailAction } from "@/app/(app)/settings/messages/email-templates/actions";
import { TEMPLATES } from "@/lib/email/render/registry";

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

  it("an unknown template falls back to the reminder", async () => {
    await resolve(await Page({ searchParams: Promise.resolve({ template: "../../etc" }) }));
    expect(store.loadTemplateState).toHaveBeenCalledWith("s-1", "appointment_reminder");
  });

  it("sends the editor's unsaved wording as a test, and refuses wording that does not parse", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    const content = TEMPLATES.appointment_reminder.defaultContent();
    content.subject = [{ type: "text", text: "A fresh subject from " }, { type: "field", key: "studio.name" }];
    const ok = await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 0, content, branding: { primaryColor: "#37618D" } });
    expect(ok.ok).toBe(true);
    expect(send.sendEmailSafely.mock.calls[0][0].subject).toMatch(/^\[TEST\] A fresh subject from /);
    content.subject = [{ type: "field", key: "client.firstName" }];
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 0, content })).toEqual({ ok: false, reason: "invalid" });
    expect(send.sendEmailSafely).toHaveBeenCalledTimes(1);
  });

  it("sends a test only to an allowlisted inbox, marked TEST", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    const r = await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 0 });
    expect(r).toEqual({ ok: true, sentTo: "q***@test.example" });
    const arg = send.sendEmailSafely.mock.calls[0][0];
    expect(arg.to).toBe("qa-inbox@test.example");
    expect(arg.subject.startsWith("[TEST] ")).toBe(true);
    expect(arg.text).toContain("TEST EMAIL");
  });

  it("refuses on the production address, without an allowlist, or outside it", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://hone.care");
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 0 })).toEqual({ ok: false, reason: "test_sending_off" });
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 3 })).toEqual({ ok: false, reason: "recipient_not_allowed" });
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "");
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 0 })).toEqual({ ok: false, reason: "test_sending_off" });
    expect(send.sendEmailSafely).not.toHaveBeenCalled();
  });

  it("on the Kappa test site, captures the exact TEST email for the owner and never calls the sender", async () => {
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://staging.example");
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    const r = await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 0 });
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
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 0 })).toEqual({ ok: false, reason: "test_sending_off" });
    vi.stubEnv("HONE_EMAIL_TEST_RECIPIENTS", "qa-inbox@test.example");
    vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "https://hone.care");
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 0 })).toEqual({ ok: false, reason: "test_sending_off" });
    expect(send.sendEmailSafely).not.toHaveBeenCalled();
  });

  it("refuses a practitioner", async () => {
    queries.requirePractitionerWithStudio.mockResolvedValue({ ...owner, practitioner: { ...owner.practitioner, role: "practitioner" } });
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 0 })).toEqual({ ok: false, reason: "not_owner" });
  });
});
