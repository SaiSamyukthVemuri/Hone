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

import {
  EMAIL_FAILING_WARNING,
  emailFailedAppointmentIds,
  readClientEmailFailing,
  readClientDeliveryNotice,
  readOwnerSmsDeliveryFailures,
  smsDeliveryNoticeText,
  usNumberSmsNotice,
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
  const rpc = vi.fn(async (name: string) => {
    if (name === "owner_client_delivery_failures") return { data: null, error: { code: "PGRST202" } };
    if (answer === "throw") throw new Error("boom");
    return answer;
  });
  const asked: string[][] = [];
  const from = vi.fn(() => {
    let only: string[] | null = null;
    const query = {
      select: () => query,
      eq: () => query,
      in: (_column: string, ids: string[]) => {
        only = ids;
        asked.push(ids);
        return query;
      },
      then: (resolve: (v: { data: Array<{ id: string }>; error: null }) => unknown) =>
        resolve({ data: clientAppointments.filter((id) => only === null || only.includes(id)).map((id) => ({ id })), error: null }),
    };
    return query;
  });
  return { client: { rpc, from } as unknown as SupabaseClient, rpc, from, asked };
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
    expect(await readClientDeliveryNotice({ studioId: STUDIO, clientId: "c", isOwner: false })).toEqual({ sms: null, emailFailing: false });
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

  it("the client notice uses only that client's appointments, preferring the US carrier block, in one incidents read", async () => {
    const both = fake({ data: incidents, error: null }, [OTHER, BLOCKED]);
    server.client = both.client;
    expect(await readClientDeliveryNotice({ studioId: STUDIO, clientId: "c", isOwner: true })).toEqual({ sms: "us_carrier_blocked", emailFailing: true });
    expect(both.rpc.mock.calls.filter(([name]) => name === "owner_delivery_incidents")).toHaveLength(1);
    expect(both.from).toHaveBeenCalledTimes(1);
    expect(both.asked.map((ids) => [...ids].sort())).toEqual([[BLOCKED, OTHER].sort()]);
    server.client = fake({ data: incidents, error: null }, []).client;
    expect(await readClientDeliveryNotice({ studioId: STUDIO, clientId: "c", isOwner: true })).toEqual({ sms: null, emailFailing: false });
    server.client = fake({ data: incidents, error: null }, [OTHER, BLOCKED]).client;
    expect(await readClientDeliveryNotice({ studioId: STUDIO, clientId: "c", isOwner: true, warningEnabled: false })).toEqual({ sms: "us_carrier_blocked", emailFailing: false });
  });
});

describe("Codex P2: the appointment lookup asks only for the failed appointments", () => {
  it("a client with more appointments than one API page still finds the failed one, because the lookup is filtered to failure ids", async () => {
    const many = Array.from({ length: 1500 }, (_, i) => `appt-${i}`);
    const f = fake({ data: incidents, error: null }, [...many, BLOCKED]);
    server.client = f.client;
    expect((await readClientDeliveryNotice({ studioId: STUDIO, clientId: "c", isOwner: true })).sms).toBe("us_carrier_blocked");
    expect(f.asked.flat()).not.toContain("appt-0");
    const email = [{ channel: "email", resolved_at: null, retained_failed_appointments: [{ appointment_id: "appt-1499" }] }];
    const g = fake({ data: email, error: null }, many);
    server.client = g.client;
    expect(await readClientEmailFailing({ studioId: STUDIO, clientId: "c", isOwner: true })).toBe(true);
    expect(g.asked).toEqual([["appt-1499"]]);
  });
});

describe("notice wording", () => {
  it("never says the client gets email, in any state", () => {
    for (const kind of ["us_carrier_blocked", "not_delivered", "us_number_canadian_sender"] as const)
      for (const emailFailing of [true, false])
        expect(smsDeliveryNoticeText(kind, { emailFailing })).not.toMatch(/gets email|receives email|still (gets|receives)/i);
    expect(EMAIL_FAILING_WARNING.text).not.toMatch(/gets email|receives email/i);
  });

  it("email not failing (delivered, pending or unknown): the text line alone", () => {
    expect(smsDeliveryNoticeText("us_carrier_blocked", { emailFailing: false })).toBe("Text not delivered: US carrier blocked.");
    expect(smsDeliveryNoticeText("not_delivered", { emailFailing: false })).toBe("Text not delivered.");
  });

  it("the client's latest email failed: adds the actionable warning (on by default)", () => {
    expect(EMAIL_FAILING_WARNING.enabled).toBe(true);
    expect(smsDeliveryNoticeText("us_carrier_blocked", { emailFailing: true })).toBe(
      "Text not delivered: US carrier blocked. Email to this client has also failed recently. Check their email address, or contact them another way.",
    );
    expect(smsDeliveryNoticeText("not_delivered", { emailFailing: true })).toBe(`Text not delivered. ${EMAIL_FAILING_WARNING.text}`);
  });

  it("renders as a status line, and renders nothing when there is no failure", () => {
    const html = renderToStaticMarkup(createElement(SmsDeliveryNotice, { failure: "us_carrier_blocked", emailFailing: false }));
    expect(html).toContain('role="status"');
    expect(html).toContain(">Text not delivered: US carrier blocked.</p>");
    expect(renderToStaticMarkup(createElement(SmsDeliveryNotice, { failure: "us_carrier_blocked", emailFailing: true }))).toContain("Email to this client has also failed recently.");
    expect(renderToStaticMarkup(createElement(SmsDeliveryNotice, { failure: null, emailFailing: true }))).toBe("");
  });
});

describe("which appointments an open email incident still holds", () => {
  it("collects only unresolved email incidents' retained appointments", () => {
    const ids = emailFailedAppointmentIds([
      { channel: "email", resolved_at: null, retained_failed_appointments: [{ appointment_id: "a1" }, { appointment_id: "a2" }] },
      { channel: "email", resolved_at: "2026-12-16T00:00:00Z", retained_failed_appointments: [{ appointment_id: "a3" }] },
      { channel: "sms", resolved_at: null, retained_failed_appointments: [{ appointment_id: "a4" }] },
      { channel: "email", resolved_at: null, retained_failed_appointments: "not-a-list" },
      { channel: "email", resolved_at: null, retained_failed_appointments: [{ appointment_id: 7 }] },
    ]);
    expect([...ids].sort()).toEqual(["a1", "a2"]);
    expect(emailFailedAppointmentIds(null).size).toBe(0);
    expect(emailFailedAppointmentIds({}).size).toBe(0);
  });
});

describe("readClientEmailFailing (owner session)", () => {
  const input = { studioId: STUDIO, clientId: "c", isOwner: true };
  const open = [{ channel: "email", resolved_at: null, retained_failed_appointments: [{ appointment_id: "appt-1" }] }];

  it("true only when an open email incident holds one of THIS client's appointments", async () => {
    server.client = fake({ data: open, error: null }, ["appt-1", "appt-9"]).client;
    expect(await readClientEmailFailing(input)).toBe(true);
    server.client = fake({ data: open, error: null }, ["appt-2"]).client;
    expect(await readClientEmailFailing(input)).toBe(false);
    server.client = fake({ data: [{ ...open[0], resolved_at: "2026-12-16T00:00:00Z" }], error: null }, ["appt-1"]).client;
    expect(await readClientEmailFailing(input)).toBe(false);
  });

  it("makes no call for a non-owner or with the warning off, and fails quiet on an error", async () => {
    server.created = 0;
    expect(await readClientEmailFailing({ ...input, isOwner: false })).toBe(false);
    expect(await readClientEmailFailing({ ...input, warningEnabled: false })).toBe(false);
    expect(server.created).toBe(0);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    server.client = fake({ data: null, error: { code: "42501" } }, ["appt-1"]).client;
    expect(await readClientEmailFailing(input)).toBe(false);
    server.client = fake("throw", ["appt-1"]).client;
    expect(await readClientEmailFailing(input)).toBe(false);
    vi.restoreAllMocks();
  });
});

describe("a US number while the sender is Canadian", () => {
  const consented = { phone: "(212) 555-0123", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null };
  const sender = (from: string) => ({ messagingServiceSid: null, senderE164: from });
  const CA_SENDER = sender("+14165550111");
  const texting = { send_confirmation_sms: false, send_24h_sms_reminders: true, send_2h_sms_reminders: false };
  const silent = { send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: false };

  it("an owner sees that texts do not go to a consented US number, before any text is tried", () => {
    expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: true, sender: CA_SENDER })).toBe("us_number_canadian_sender");
    expect(smsDeliveryNoticeText("us_number_canadian_sender", { emailFailing: false })).toBe(
      "Texts don't go to US numbers from this studio's Canadian number.",
    );
    expect(smsDeliveryNoticeText("us_number_canadian_sender", { emailFailing: true })).toBe(
      `Texts don't go to US numbers from this studio's Canadian number. ${EMAIL_FAILING_WARNING.text}`,
    );
  });

  it("no notice for a Canadian number, a US sender, a client without SMS consent, an opted-out client or a non-owner", () => {
    expect(usNumberSmsNotice({ studio: texting, client: { ...consented, phone: "+16045550199" }, isOwner: true, sender: CA_SENDER })).toBeNull();
    expect(
      usNumberSmsNotice({ studio: texting, client: consented, isOwner: true, sender: sender("+12025550111") }),
    ).toBeNull();
    expect(usNumberSmsNotice({ studio: texting, client: { ...consented, sms_consent_at: null }, isOwner: true, sender: CA_SENDER })).toBeNull();
    expect(
      usNumberSmsNotice({ studio: texting, client: { ...consented, sms_opted_out_at: "2026-10-01T00:00:00Z" }, isOwner: true, sender: CA_SENDER }),
    ).toBeNull();
    expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: false, sender: CA_SENDER })).toBeNull();
    expect(usNumberSmsNotice({ studio: texting, client: null, isOwner: true, sender: CA_SENDER })).toBeNull();
  });

  it("the notice follows the sender the studio texts from, not the platform sender in the environment", () => {
    const previous = process.env.TWILIO_FROM_NUMBER;
    process.env.TWILIO_FROM_NUMBER = "+14165550111";
    try {
      expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: true, sender: sender("+18445550111") })).toBeNull();
      process.env.TWILIO_FROM_NUMBER = "+18445550111";
      expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: true, sender: CA_SENDER })).toBe(
        "us_number_canadian_sender",
      );
      expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: true, sender: null })).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.TWILIO_FROM_NUMBER;
      else process.env.TWILIO_FROM_NUMBER = previous;
    }
  });

  it("no notice when the studio sends no texts at all", () => {
    expect(usNumberSmsNotice({ studio: silent, client: consented, isOwner: true, sender: CA_SENDER })).toBeNull();
    for (const toggle of ["send_confirmation_sms", "send_24h_sms_reminders", "send_2h_sms_reminders"] as const) {
      expect(usNumberSmsNotice({ studio: { ...silent, [toggle]: true }, client: consented, isOwner: true, sender: CA_SENDER })).toBe(
        "us_number_canadian_sender",
      );
    }
  });

  it("both pages fall back to the US-number notice when no delivery failure is recorded", async () => {
    const { readFileSync } = await import("node:fs");
    for (const page of ["app/(app)/calendar/[id]/page.tsx", "app/(app)/clients/[id]/page.tsx"]) {
      expect(readFileSync(page, "utf8")).toMatch(/\?\? usNumberSmsNotice\(\{ studio, client(: [^,}]+)?, isOwner, sender: (noticeSender|isOwner \? await loadStudioNoticeSender\(studio\.id\) : null) \}\)/);
    }
  });
});

describe("the US-number notice never reads the platform sender itself", () => {
  it("owner-delivery-notice.ts takes the sender from its caller", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("lib/sms/owner-delivery-notice.ts", "utf8")).not.toMatch(/platformSmsSender/);
  });
});

describe("the pages ask only as the owner", () => {
  it("both pages pass the owner flag derived from the owner role", async () => {
    const { readFileSync } = await import("node:fs");
    const appt = readFileSync("app/(app)/calendar/[id]/page.tsx", "utf8");
    expect(appt).toMatch(/const isOwner = practitioner\.role === "owner";/);
    expect(appt).toMatch(/readOwnerSmsDeliveryFailures\(supabase, \{ studioId: studio\.id, isOwner, scope: /);
    const client = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
    expect(client).toMatch(/const isOwner = canViewClientBilling\(practitioner\.role\);/);
    expect(client).toMatch(/isOverview && isOwner\s*\?/);
  });
});

describe("HON-299: the notices read failures scoped to the client before any limit (0551)", () => {
  type Row = { appointment_id: string; channel: string; last_reason: string | null; claimed_at: string };
  function scoped(rows: Row[] | "missing", projection: unknown = []) {
    const rpc = vi.fn(async (name: string) => {
      if (name === "owner_client_delivery_failures") {
        return rows === "missing" ? { data: null, error: { code: "PGRST202" } } : { data: rows, error: null };
      }
      return { data: projection, error: null };
    });
    const from = vi.fn(() => {
      const query = { select: () => query, eq: () => query, in: () => query, then: (r: (v: unknown) => unknown) => r({ data: [], error: null }) };
      return query;
    });
    return { client: { rpc, from } as unknown as SupabaseClient, rpc, from };
  }
  const at = "2026-12-01T00:00:00Z";

  it("the client page finds a failure the studio-wide projection no longer carries, with no appointments read", async () => {
    const f = scoped([
      { appointment_id: OTHER, channel: "sms", last_reason: "twilio_30003", claimed_at: at },
      { appointment_id: BLOCKED, channel: "sms", last_reason: "twilio_30034", claimed_at: at },
      { appointment_id: OTHER, channel: "email", last_reason: "bounce", claimed_at: at },
    ]);
    server.client = f.client;
    expect(await readClientDeliveryNotice({ studioId: STUDIO, clientId: "c", isOwner: true })).toEqual({ sms: "us_carrier_blocked", emailFailing: true });
    expect(f.rpc).toHaveBeenCalledWith("owner_client_delivery_failures", { p_studio_id: STUDIO, p_client_id: "c" });
    expect(f.rpc).not.toHaveBeenCalledWith("owner_delivery_incidents", expect.anything());
    expect(f.from).not.toHaveBeenCalled();
  });

  it("the appointment page's email warning reads the same scoped source", async () => {
    const f = scoped([{ appointment_id: OTHER, channel: "email", last_reason: "bounce", claimed_at: at }]);
    server.client = f.client;
    expect(await readClientEmailFailing({ studioId: STUDIO, clientId: "c", isOwner: true })).toBe(true);
    expect(f.rpc).toHaveBeenCalledWith("owner_client_delivery_failures", { p_studio_id: STUDIO, p_client_id: "c" });
    expect(f.from).not.toHaveBeenCalled();
  });

  it("the appointment page's text notice reads that appointment only", async () => {
    const f = scoped([{ appointment_id: BLOCKED, channel: "sms", last_reason: "twilio_30034", claimed_at: at }]);
    const failures = await readOwnerSmsDeliveryFailures(f.client, { studioId: STUDIO, isOwner: true, scope: { clientId: "c", appointmentId: BLOCKED } });
    expect(Object.fromEntries(failures)).toEqual({ [BLOCKED]: "us_carrier_blocked" });
    expect(f.rpc).toHaveBeenCalledWith("owner_client_delivery_failures", { p_studio_id: STUDIO, p_client_id: "c", p_appointment_id: BLOCKED });
  });

  it("before 0551 is applied, both pages fall back to the studio projection", async () => {
    const f = scoped("missing", incidents);
    server.client = f.client;
    const failures = await readOwnerSmsDeliveryFailures(f.client, { studioId: STUDIO, isOwner: true, scope: { clientId: "c", appointmentId: BLOCKED } });
    expect(failures.get(BLOCKED)).toBe("us_carrier_blocked");
    expect(f.rpc).toHaveBeenCalledWith("owner_delivery_incidents", { p_studio_id: STUDIO });
  });

  it("the appointment page passes its client and appointment to the read", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("app/(app)/calendar/[id]/page.tsx", "utf8")).toMatch(
      /readOwnerSmsDeliveryFailures\(supabase, \{ studioId: studio\.id, isOwner, scope: data\.client \? \{ clientId: data\.client\.id, appointmentId: id \} : undefined \}\)/,
    );
  });
});
