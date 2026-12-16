import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const server = vi.hoisted(() => ({ client: null as unknown, created: 0 }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    server.created += 1;
    return server.client;
  },
}));
const admin = vi.hoisted(() => ({ client: null as unknown, created: 0 }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    admin.created += 1;
    return admin.client;
  },
}));

import {
  EMAIL_SENTENCE_AWAITING_COPY_APPROVAL,
  readClientLatestEmailDelivered,
  readClientSmsDeliveryFailure,
  readOwnerSmsDeliveryFailures,
  smsDeliveryNoticeText,
} from "@/lib/sms/owner-delivery-notice";
import { SmsDeliveryNotice } from "@/components/sms/SmsDeliveryNotice";

const STUDIO = "4f0a1b2c-3d4e-4f50-8a6b-7c8d9e0f1a2b";
const BLOCKED = "9e8d7c6b-5a49-4382-a716-152433221100";
const OTHER = "11111111-2222-4333-8444-555555555555";
const RESOLVED = "22222222-3333-4444-8555-666666666666";

const incidents = [
  {
    channel: "sms",
    failure_class: "undelivered",
    resolved_at: null,
    retained_failed_appointments: [{ appointment_id: BLOCKED, last_reason: "twilio_30034" }],
  },
  {
    channel: "sms",
    failure_class: "failed",
    resolved_at: null,
    retained_failed_appointments: [{ appointment_id: OTHER, last_reason: "twilio_30003" }],
  },
  {
    channel: "sms",
    failure_class: "undelivered",
    resolved_at: "2026-12-01T00:00:00Z",
    retained_failed_appointments: [{ appointment_id: RESOLVED, last_reason: "twilio_30034" }],
  },
  {
    channel: "email",
    failure_class: "bounced",
    resolved_at: null,
    retained_failed_appointments: [{ appointment_id: OTHER, last_reason: "bounce" }],
  },
];

function fake(answer: { data: unknown; error: unknown } | "throw", clientAppointments: string[] = []) {
  const rpc = vi.fn(async () => {
    if (answer === "throw") throw new Error("boom");
    return answer;
  });
  const from = vi.fn(() => {
    const query = {
      select: () => query,
      eq: () => query,
      then: (resolve: (v: { data: Array<{ id: string }>; error: null }) => unknown) =>
        resolve({ data: clientAppointments.map((id) => ({ id })), error: null }),
    };
    return query;
  });
  return { client: { rpc, from } as unknown as SupabaseClient, rpc, from };
}

describe("owner read of SMS delivery failures", () => {
  it("maps a 30034 to US carrier blocked and any other SMS failure to not delivered; ignores email and resolved", async () => {
    const f = fake({ data: incidents, error: null });
    const failures = await readOwnerSmsDeliveryFailures(f.client, { studioId: STUDIO, isOwner: true });
    expect(f.rpc).toHaveBeenCalledWith("owner_delivery_incidents", { p_studio_id: STUDIO });
    expect(Object.fromEntries(failures)).toEqual({ [BLOCKED]: "us_carrier_blocked", [OTHER]: "not_delivered" });
  });

  it("a non-owner makes no call at all and sees nothing", async () => {
    const f = fake({ data: incidents, error: null });
    const failures = await readOwnerSmsDeliveryFailures(f.client, { studioId: STUDIO, isOwner: false });
    expect(failures.size).toBe(0);
    expect(f.rpc).not.toHaveBeenCalled();
    server.client = f.client;
    server.created = 0;
    expect(await readClientSmsDeliveryFailure({ studioId: STUDIO, clientId: "c", isOwner: false })).toBeNull();
    expect(server.created).toBe(0);
    expect(f.from).not.toHaveBeenCalled();
  });

  it("a refused or failing read hides the notice instead of breaking the page", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const answer of [{ data: null, error: { code: "42501" } }, "throw" as const]) {
      const failures = await readOwnerSmsDeliveryFailures(fake(answer).client, { studioId: STUDIO, isOwner: true });
      expect(failures.size).toBe(0);
    }
    vi.restoreAllMocks();
  });

  it("the client notice uses only that client's appointments, preferring the US carrier block", async () => {
    server.client = fake({ data: incidents, error: null }, [OTHER, BLOCKED]).client;
    expect(await readClientSmsDeliveryFailure({ studioId: STUDIO, clientId: "c", isOwner: true })).toBe("us_carrier_blocked");
    server.client = fake({ data: incidents, error: null }, []).client;
    expect(await readClientSmsDeliveryFailure({ studioId: STUDIO, clientId: "c", isOwner: true })).toBeNull();
  });
});

function emailLedger(rows: Array<{ status: string }> | "error") {
  const calls: Array<[string, ...unknown[]]> = [];
  const query = {
    select: (...a: unknown[]) => (calls.push(["select", ...a]), query),
    eq: (...a: unknown[]) => (calls.push(["eq", ...a]), query),
    order: (...a: unknown[]) => (calls.push(["order", ...a]), query),
    limit: (...a: unknown[]) => (calls.push(["limit", ...a]), query),
    then: (resolve: (v: unknown) => unknown) =>
      resolve(rows === "error" ? { data: null, error: { code: "42501" } } : { data: rows, error: null }),
  };
  const from = vi.fn((table: string) => (calls.push(["from", table]), query));
  return { client: { from }, calls, from };
}

describe("notice wording", () => {
  it("ships with the email sentence off: the copy is the default sentence only", () => {
    expect(EMAIL_SENTENCE_AWAITING_COPY_APPROVAL.approved).toBe(false);
    expect(smsDeliveryNoticeText("us_carrier_blocked", { latestEmailDelivered: true })).toBe(
      "Text not delivered: US carrier blocked.",
    );
    expect(smsDeliveryNoticeText("us_carrier_blocked", { latestEmailDelivered: false })).toBe(
      "Text not delivered: US carrier blocked.",
    );
    expect(smsDeliveryNoticeText("not_delivered", { latestEmailDelivered: true })).toBe("Text not delivered.");
  });

  it("approved and the latest email was delivered: adds the email sentence", () => {
    expect(
      smsDeliveryNoticeText("us_carrier_blocked", { latestEmailDelivered: true, emailSentenceApproved: true }),
    ).toBe(`Text not delivered: US carrier blocked. ${EMAIL_SENTENCE_AWAITING_COPY_APPROVAL.text}`);
  });

  it("approved but the client's email is also failing: no email sentence", () => {
    expect(
      smsDeliveryNoticeText("us_carrier_blocked", { latestEmailDelivered: false, emailSentenceApproved: true }),
    ).toBe("Text not delivered: US carrier blocked.");
    expect(
      smsDeliveryNoticeText("not_delivered", { latestEmailDelivered: false, emailSentenceApproved: true }),
    ).toBe("Text not delivered.");
  });

  it("renders as a status line, and renders nothing when there is no failure", () => {
    const html = renderToStaticMarkup(
      createElement(SmsDeliveryNotice, { failure: "us_carrier_blocked", latestEmailDelivered: true }),
    );
    expect(html).toContain('role="status"');
    expect(html).toContain(">Text not delivered: US carrier blocked.</p>");
    expect(html).not.toMatch(/email/i);
    expect(renderToStaticMarkup(createElement(SmsDeliveryNotice, { failure: null, latestEmailDelivered: true }))).toBe("");
  });
});

describe("latest email delivery for the client", () => {
  const input = { studioId: STUDIO, clientId: "c", isOwner: true };

  it("does not read the email ledger while the sentence awaits approval, or for a non-owner", async () => {
    admin.client = emailLedger([{ status: "delivered" }]).client;
    admin.created = 0;
    expect(await readClientLatestEmailDelivered(input)).toBe(false);
    expect(await readClientLatestEmailDelivered({ ...input, isOwner: false, emailSentenceApproved: true })).toBe(false);
    expect(admin.created).toBe(0);
  });

  it("approved: true only when the client's most recent email is delivered, scoped to the studio and client", async () => {
    const delivered = emailLedger([{ status: "delivered" }]);
    admin.client = delivered.client;
    expect(await readClientLatestEmailDelivered({ ...input, emailSentenceApproved: true })).toBe(true);
    expect(delivered.calls).toContainEqual(["from", "email_outbound_messages"]);
    expect(delivered.calls).toContainEqual(["eq", "studio_id", STUDIO]);
    expect(delivered.calls).toContainEqual(["eq", "appointments.client_id", "c"]);
    expect(delivered.calls).toContainEqual(["order", "claimed_at", { ascending: false }]);
    expect(delivered.calls).toContainEqual(["limit", 1]);

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const rows of [[{ status: "bounced" }], [{ status: "sent" }], [], "error" as const]) {
      admin.client = emailLedger(rows).client;
      expect(await readClientLatestEmailDelivered({ ...input, emailSentenceApproved: true })).toBe(false);
    }
    vi.restoreAllMocks();
  });
});

describe("the pages ask only as the owner", () => {
  it("both pages pass the owner flag derived from the owner role", async () => {
    const { readFileSync } = await import("node:fs");
    const appt = readFileSync("app/(app)/calendar/[id]/page.tsx", "utf8");
    expect(appt).toMatch(/const isOwner = practitioner\.role === "owner";/);
    expect(appt).toMatch(/readOwnerSmsDeliveryFailures\(supabase, \{ studioId: studio\.id, isOwner \}\)/);
    const client = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    expect(client).toMatch(/const isOwner = canViewClientBilling\(practitioner\.role\);/);
    expect(client).toMatch(/isOverview && isOwner\s*\?/);
  });
});
