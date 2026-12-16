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
  readClientSmsDeliveryFailure,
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

describe("notice wording", () => {
  it("says the text was not delivered, why, and that email still goes", () => {
    expect(smsDeliveryNoticeText("us_carrier_blocked", true)).toBe(
      "Text not delivered: US carrier blocked. This client gets email.",
    );
    expect(smsDeliveryNoticeText("not_delivered", true)).toBe("Text not delivered. This client gets email.");
    expect(smsDeliveryNoticeText("us_carrier_blocked", false)).toBe(
      "Text not delivered: US carrier blocked. Add an email so this client gets reminders.",
    );
  });

  it("renders as a status line, and renders nothing when there is no failure", () => {
    const html = renderToStaticMarkup(createElement(SmsDeliveryNotice, { failure: "us_carrier_blocked", clientHasEmail: true }));
    expect(html).toContain('role="status"');
    expect(html).toContain("Text not delivered: US carrier blocked. This client gets email.");
    expect(html).not.toMatch(/\bsent\b/i);
    expect(renderToStaticMarkup(createElement(SmsDeliveryNotice, { failure: null, clientHasEmail: true }))).toBe("");
  });
});

describe("a US number while the sender is Canadian", () => {
  const consented = { phone: "(212) 555-0123", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null };
  const sender = (from: string) => ({ TWILIO_FROM_NUMBER: from }) as unknown as NodeJS.ProcessEnv;
  const CA_SENDER = sender("+14165550111");
  const texting = { send_confirmation_sms: false, send_24h_sms_reminders: true, send_2h_sms_reminders: false };
  const silent = { send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: false };

  it("an owner sees that texts do not go to a consented US number, before any text is tried", () => {
    expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: true }, CA_SENDER)).toBe("us_number_canadian_sender");
    expect(smsDeliveryNoticeText("us_number_canadian_sender", true)).toBe(
      "Texts don't go to US numbers from this studio's Canadian number. This client gets email.",
    );
  });

  it("no notice for a Canadian number, a US sender, a client without SMS consent, an opted-out client or a non-owner", () => {
    expect(usNumberSmsNotice({ studio: texting, client: { ...consented, phone: "+16045550199" }, isOwner: true }, CA_SENDER)).toBeNull();
    expect(
      usNumberSmsNotice({ studio: texting, client: consented, isOwner: true }, sender("+12025550111")),
    ).toBeNull();
    expect(usNumberSmsNotice({ studio: texting, client: { ...consented, sms_consent_at: null }, isOwner: true }, CA_SENDER)).toBeNull();
    expect(
      usNumberSmsNotice({ studio: texting, client: { ...consented, sms_opted_out_at: "2026-10-01T00:00:00Z" }, isOwner: true }, CA_SENDER),
    ).toBeNull();
    expect(usNumberSmsNotice({ studio: texting, client: consented, isOwner: false }, CA_SENDER)).toBeNull();
    expect(usNumberSmsNotice({ studio: texting, client: null, isOwner: true }, CA_SENDER)).toBeNull();
  });

  it("no notice when the studio sends no texts at all", () => {
    expect(usNumberSmsNotice({ studio: silent, client: consented, isOwner: true }, CA_SENDER)).toBeNull();
    for (const toggle of ["send_confirmation_sms", "send_24h_sms_reminders", "send_2h_sms_reminders"] as const) {
      expect(usNumberSmsNotice({ studio: { ...silent, [toggle]: true }, client: consented, isOwner: true }, CA_SENDER)).toBe(
        "us_number_canadian_sender",
      );
    }
  });

  it("both pages fall back to the US-number notice when no delivery failure is recorded", async () => {
    const { readFileSync } = await import("node:fs");
    for (const page of ["app/(app)/calendar/[id]/page.tsx", "app/(app)/clients/[id]/page.tsx"]) {
      expect(readFileSync(page, "utf8")).toMatch(/\?\? usNumberSmsNotice\(\{ studio, client(: [^,}]+)?, isOwner \}\)/);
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
