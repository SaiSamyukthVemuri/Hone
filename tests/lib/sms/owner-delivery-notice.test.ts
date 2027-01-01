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

const admin = vi.hoisted(() => ({ create: (() => ({})) as () => unknown }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin.create() }));

import {
  EMAIL_FAILING_WARNING,
  FAILURE_SHOWN_DAYS,
  emailFailedAppointmentIds,
  mayNeedNoticeSender,
  readClientEmailFailing,
  readClientDeliveryNotice,
  readLandlineNotice,
  readOwnerNoticeSender,
  readOwnerSmsDeliveryFailures,
  smsDeliveryNoticeText,
  usNumberSmsNotice,
} from "@/lib/sms/owner-delivery-notice";
import { PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { SmsDeliveryNotice } from "@/components/sms/SmsDeliveryNotice";

const landline = { asked: [] as unknown[], answer: { data: true as unknown, error: null as unknown } };
const landlineDatabase = () => ({
  rpc: async (...call: unknown[]) => {
    landline.asked.push(call);
    return landline.answer;
  },
});
admin.create = landlineDatabase;

const STUDIO = "4f0a1b2c-3d4e-4f50-8a6b-7c8d9e0f1a2b";
const BLOCKED = "9e8d7c6b-5a49-4382-a716-152433221100";
const OTHER = "11111111-2222-4333-8444-555555555555";
const RESOLVED = "22222222-3333-4444-8555-666666666666";

const JUST_NOW = new Date(Date.now() - 60_000).toISOString();

const incidents = [
  {
    channel: "sms",
    failure_class: "undelivered",
    resolved_at: null,
    retained_failed_appointments: [{ appointment_id: BLOCKED, last_reason: "twilio_30034", claimed_at: JUST_NOW }],
  },
  {
    channel: "sms",
    failure_class: "failed",
    resolved_at: null,
    retained_failed_appointments: [{ appointment_id: OTHER, last_reason: "twilio_30003", claimed_at: JUST_NOW }],
  },
  {
    channel: "sms",
    failure_class: "undelivered",
    resolved_at: "2026-12-01T00:00:00Z",
    retained_failed_appointments: [{ appointment_id: RESOLVED, last_reason: "twilio_30034", claimed_at: JUST_NOW }],
  },
  {
    channel: "email",
    failure_class: "bounced",
    resolved_at: null,
    retained_failed_appointments: [{ appointment_id: OTHER, last_reason: "bounce", claimed_at: JUST_NOW }],
  },
];

function fake(answer: { data: unknown; error: unknown } | "throw", clientAppointments: string[] = []) {
  const rpc = vi.fn(async () => {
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
    expect(both.rpc).toHaveBeenCalledTimes(1);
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
    const email = [{ channel: "email", resolved_at: null, retained_failed_appointments: [{ appointment_id: "appt-1499", claimed_at: JUST_NOW }] }];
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
  const open = [{ channel: "email", resolved_at: null, retained_failed_appointments: [{ appointment_id: "appt-1", claimed_at: JUST_NOW }] }];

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

  it("no notice when the studio sends no texts at all", () => {
    expect(usNumberSmsNotice({ studio: silent, client: consented, isOwner: true, sender: CA_SENDER })).toBeNull();
    for (const toggle of ["send_confirmation_sms", "send_24h_sms_reminders", "send_2h_sms_reminders"] as const) {
      expect(usNumberSmsNotice({ studio: { ...silent, [toggle]: true }, client: consented, isOwner: true, sender: CA_SENDER })).toBe(
        "us_number_canadian_sender",
      );
    }
  });

  it("the notice judges the studio's resolved sender: its own toll-free or US number texts US clients, the shared CA number does not", () => {
    const resolved = (senderE164: string, messagingServiceSid: string | null = "MG" + "a".repeat(32)) => ({ messagingServiceSid, senderE164 });
    expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: true, sender: resolved("+18335550111") })).toBeNull();
    expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: true, sender: resolved("+12025550111") })).toBeNull();
    expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: true, sender: resolved("+14165550111", null) })).toBe(
      "us_number_canadian_sender",
    );
    expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: true, sender: resolved("+14165550111") })).toBe(
      "us_number_canadian_sender",
    );
    expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: true, sender: null })).toBeNull();
  });

  it("both pages fall back to the US-number notice, judged on the studio's resolved sender, when no delivery failure is recorded", async () => {
    const { readFileSync } = await import("node:fs");
    for (const page of ["app/(app)/calendar/[id]/page.tsx", "app/(app)/clients/[id]/page.tsx"]) {
      const source = readFileSync(page, "utf8");
      expect(source).toMatch(/\?\? usNumberSmsNotice\(\{ studio, client(: [^,}]+)?, isOwner, sender: (await noticeSenderRead|deliveryNotice\.sender) \}\)/);
      expect(source).toMatch(/const noticeSenderRead = .*readOwnerNoticeSender\(studio\.id, isOwner\)/);
    }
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

describe("the line goes away", () => {
  const DAY = 86_400_000;
  const RELEASED = Date.parse(`${PRIVACY_PUBLISHED_ON}T05:00:00Z`);
  const LATER = RELEASED + 60 * DAY;
  const failedAt = (at: number, channel = "sms") => [
    { channel, failure_class: "undelivered", resolved_at: null, retained_failed_appointments: [{ appointment_id: OTHER, last_reason: "twilio_30003", claimed_at: new Date(at).toISOString() }] },
  ];
  const overview = (data: unknown, now: number, isOwner = true) => {
    vi.useFakeTimers({ toFake: ["Date"], now });
    server.client = fake({ data, error: null }, [OTHER]).client;
    return readClientDeliveryNotice({ studioId: STUDIO, clientId: "c", isOwner }).finally(() => vi.useRealTimers());
  };
  const visit = async (data: unknown, now: number) => {
    vi.useFakeTimers({ toFake: ["Date"], now });
    return (await readOwnerSmsDeliveryFailures(fake({ data, error: null }).client, { studioId: STUDIO, isOwner: true }).finally(() => vi.useRealTimers())).get(OTHER);
  };

  it("the client's overview shows a new failure for 14 days and no longer, for texts and email", async () => {
    expect(FAILURE_SHOWN_DAYS).toBe(14);
    expect((await overview(failedAt(LATER), LATER + 1000)).sms).toBe("not_delivered");
    expect((await overview(failedAt(LATER), LATER + 14 * DAY)).sms).toBe("not_delivered");
    expect((await overview(failedAt(LATER), LATER + 14 * DAY + 1000)).sms).toBeNull();
    expect((await overview(failedAt(LATER, "email"), LATER + 1000)).emailFailing).toBe(true);
    expect((await overview(failedAt(LATER, "email"), LATER + 14 * DAY + 1000)).emailFailing).toBe(false);
    expect((await overview(failedAt(LATER), LATER + 1000, false)).sms, "only the owner").toBeNull();
  });
  it("the visit's own page keeps the line, because it is about that visit", async () => {
    expect(await visit(failedAt(LATER), LATER + 40 * DAY)).toBe("not_delivered");
  });
  it("a failure from before the texting release appears nowhere", async () => {
    expect((await overview(failedAt(RELEASED - 1000), RELEASED + DAY)).sms).toBeNull();
    expect(await visit(failedAt(RELEASED - 1000), RELEASED + DAY)).toBeUndefined();
    expect(await visit(failedAt(RELEASED + 1000), RELEASED + DAY)).toBe("not_delivered");
  });
  it("a failure without a time is not shown on the overview", async () => {
    const [incident] = failedAt(LATER);
    expect((await overview([{ ...incident, retained_failed_appointments: [{ appointment_id: OTHER }] }], LATER)).sms).toBeNull();
  });
});

describe("the studio's sender is asked only when it matters", () => {
  const client = { phone: "(212) 555-0123", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null };
  it("only for a US number with consent and no STOP", () => {
    expect(mayNeedNoticeSender(client)).toBe(true);
    for (const other of [{ ...client, phone: "+16045550199" }, { ...client, phone: null }, { ...client, sms_consent_at: null }, { ...client, sms_opted_out_at: "2026-10-01T00:00:00Z" }, null]) {
      expect(mayNeedNoticeSender(other)).toBe(false);
    }
  });
  it("a read that throws hides the line instead of breaking the page", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    admin.create = () => {
      throw new Error("no key");
    };
    expect(await readOwnerNoticeSender(STUDIO, true)).toBeNull();
    vi.restoreAllMocks();
    admin.create = landlineDatabase;
  });
});

describe("a client whose number is a landline", () => {
  const phone = "+16045550199";
  it("the owner reads it for the number the client has now", async () => {
    landline.asked = [];
    expect(await readLandlineNotice({ studioId: STUDIO, phone, isOwner: true })).toBe("landline");
    expect(landline.asked).toEqual([["sms_destination_is_landline", { p_studio_id: STUDIO, p_destination: phone }]]);
    expect(smsDeliveryNoticeText("landline", { emailFailing: false })).toBe("Texts can't reach this client's number. It may be a landline. Add a mobile number to text them.");
  });
  it("a member and a client without a phone ask nothing", async () => {
    landline.asked = [];
    expect(await readLandlineNotice({ studioId: STUDIO, phone, isOwner: false })).toBeNull();
    expect(await readLandlineNotice({ studioId: STUDIO, phone: null, isOwner: true })).toBeNull();
    expect(landline.asked).toEqual([]);
  });
  it.each([
    ["not a landline", { data: false, error: null }],
    ["a database without 0721", { data: null, error: { code: "PGRST202" } }],
    ["a failed read", { data: null, error: { code: "57014" } }],
  ])("%s: no line", async (_name, answer) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    landline.answer = answer;
    expect(await readLandlineNotice({ studioId: STUDIO, phone, isOwner: true })).toBeNull();
  });
});
