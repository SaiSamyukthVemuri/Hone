import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({ requirePractitionerWithStudio: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: queries.requirePractitionerWithStudio,
  getCurrentPractitionerWithStudio: queries.requirePractitionerWithStudio,
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

import Page from "@/app/(app)/settings/messages/page";
import { EMAIL_SWITCH_KEYS } from "@/lib/messages/overview";

const studio = {
  id: "s-1",
  name: "Synthetic Studio",
  send_confirmation_emails: true,
  send_24h_reminders: true,
  send_2h_reminders: false,
  send_intake_reminders: true,
  send_confirmation_sms: false,
  send_24h_sms_reminders: true,
  send_2h_sms_reminders: false,
  send_waitlist_invitation_sms: false,
  postcare_delivery_mode: "manual",
};

async function html(role = "owner", origin = "https://preview.example", extra: Record<string, unknown> = {}) {
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", origin);
  queries.requirePractitionerWithStudio.mockResolvedValue({ practitioner: { id: "p-1", role }, studio: { ...studio, ...extra }, user: { id: "u-1" } });
  const node = await Page();
  expect(isValidElement(node)).toBe(true);
  return renderToStaticMarkup(node);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("Client messages overview page", () => {
  it("refuses a practitioner without showing any message", async () => {
    const out = await html("practitioner");
    expect(out).toContain("Only studio owners can see and change client messages.");
    expect(out).not.toContain("Required messages");
  });

  it("groups reminders, required, optional and promotional messages, in that order", async () => {
    const out = await html();
    const order = ["Reminders", "Required messages", "Optional messages", "Promotional and rebooking"].map((h) => out.indexOf(`>${h}</h3>`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(out).toContain("Hone doesn&#x27;t send promotional or rebooking messages.");
    expect(out).toContain("their own consent and unsubscribe, separate from appointment messages");
  });

  it("states the real reminder outcome when email and text are both on", async () => {
    const out = await html();
    expect(out).toContain("Clients who agreed to texts get an email and a text. Everyone else gets the email.");
    expect(out).toContain("No appointment reminder is sent at this time. Clients with an unfinished intake form still get the intake reminder email.");
  });

  it("shows whether the new email designs are active for the studio", async () => {
    const out = await html();
    expect(out).toContain('data-templates-active="false"');
    expect(out).toContain("Not active yet");
    expect(out).toContain("Clients get Hone&#x27;s current emails.");
  });

  it("says the new email designs are active once the studio is switched on", async () => {
    const out = await html("owner", undefined, { email_templates_activated_at: "2026-12-20T00:00:00Z" });
    expect(out).toContain('data-templates-active="true"');
    expect(out).toContain("Clients get the emails you publish in the editor.");
    expect(out).not.toContain("Not active yet");
    expect(out).toContain("Clients still get Hone&#x27;s own wording for this email.");
  });

  it("lists the confirmation email under optional messages", async () => {
    const out = await html();
    const optional = out.indexOf(">Optional messages</h3>");
    const promo = out.indexOf(">Promotional and rebooking</h3>");
    const row = out.indexOf('data-message="booking_confirmation"');
    expect(row > optional && row < promo).toBe(true);
  });

  it("says texts come from Hone's shared number today", async () => {
    expect(await html()).toContain("Texts come from Hone&#x27;s shared number");
  });

  it("links each template to the email editor", async () => {
    const out = await html();
    expect(out).toContain('href="/settings/messages/email-templates?template=booking_confirmation"');
    expect(out).toContain('href="/settings/messages/email-templates?template=appointment_reminder"');
  });

  it("gives each row one Edit button and keeps preview and test in the editor", async () => {
    const out = await html();
    const rows = out.split("<li ").slice(1).map((r) => r.split("</li>")[0]!);
    expect(rows.length).toBeGreaterThan(8);
    for (const row of rows) {
      expect(row.match(/href="\/settings\/messages\/email-templates\?template=/g)?.length ?? 0).toBeLessThanOrEqual(1);
      expect(row).not.toContain("Send test");
      expect(row).not.toContain(">Preview<");
    }
    expect(out).toContain('aria-label="Edit template: Booking confirmation"');
    expect(out).toContain("Open Edit to preview an email or send a test.");
  });

  it("says once that a message without a text choice goes by email only", async () => {
    const out = await html();
    expect(out.match(/goes by email only/g)).toHaveLength(1);
    for (const key of ["appointment_cancelled", "portal_message", "payment_receipt"]) {
      const row = out.slice(out.indexOf(`data-message="${key}"`)).split("</li>")[0]!;
      expect(row).toContain("Email");
      expect(row).not.toContain("Not available");
    }
    const waitlist = out.slice(out.indexOf('data-message="waitlist_invitation"')).split("</li>")[0]!;
    expect(waitlist).toContain("Change texts");
  });

  it("never shows an internal column name, a template key as text, or an em dash", async () => {
    const out = await html();
    const visible = out.replace(/<[^>]+>/g, " ");
    for (const key of [...EMAIL_SWITCH_KEYS, "send_24h_sms_reminders", "booking_confirmation", "appointment_missed"]) {
      expect(visible).not.toContain(key);
    }
    expect(visible).not.toContain("—");
  });
});
