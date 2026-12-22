import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({ requirePractitionerWithStudio: vi.fn() }));
const send = vi.hoisted(() => ({ sendEmailSafely: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: queries.requirePractitionerWithStudio }));
vi.mock("@/lib/email/send-appointment", () => ({ sendEmailSafely: send.sendEmailSafely }));

import Page from "@/app/(app)/settings/messages/email-templates/page";
import { sendTestEmailAction } from "@/app/(app)/settings/messages/email-templates/actions";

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
});

describe("Settings > Messages > Email templates", () => {
  it("shows the owner a sandboxed preview built from their studio", async () => {
    const html = renderToStaticMarkup((await resolve(await Page({ searchParams: Promise.resolve({ template: "booking_confirmation", design: "botanical" }) }))) as ReactElement);
    expect(html).toContain("<iframe");
    expect(html).toContain('sandbox=""');
    expect(html).toContain("Synthetic Studio");
    expect(html).toContain("Your clients still receive your current emails");
    expect(html).toContain("Test emails are not set up on this site yet");
    expect(send.sendEmailSafely).not.toHaveBeenCalled();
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

  it("refuses a practitioner", async () => {
    queries.requirePractitionerWithStudio.mockResolvedValue({ ...owner, practitioner: { ...owner.practitioner, role: "practitioner" } });
    expect(await sendTestEmailAction({ templateKey: "appointment_reminder", designKey: "minimal", source: "us", recipientIndex: 0 })).toEqual({ ok: false, reason: "not_owner" });
  });
});
