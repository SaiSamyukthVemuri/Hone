// HON-311 email 1: a client who cancels through their own link gets a confirmation. It ships off.
// Synthetic data only; the transport is a recording fake, nothing reaches a provider.
import { beforeEach, describe, expect, it } from "vitest";
import {
  clientCancelConfirmationEmailEnabled,
  clientCancelConfirmationEventScope,
  sendClientSelfCancelConfirmation,
} from "@/lib/email/client-cancel-confirmation";
import type { Studio } from "@/lib/types/database";

process.env.NEXT_PUBLIC_APP_ORIGIN = "https://app.example.invalid";

const APPT = "11111111-1111-4111-8111-111111111111";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const CANCELLED_AT = "2026-11-08T15:00:00.123+00:00";
const ON = { HONE_CLIENT_CANCEL_CONFIRMATION_EMAIL_ENABLED: "true" } as unknown as NodeJS.ProcessEnv;

type Sent = { to: string; subject: string; html: string; text: string; replyTo?: string; key?: string };
let sent: Sent[] = [];
const transport = {
  emails: {
    send: async (p: Omit<Sent, "key">, o?: { idempotencyKey?: string }) => {
      sent.push({ ...p, key: o?.idempotencyKey });
      return { data: { id: `msg-${sent.length}` }, error: null };
    },
  },
};

let clientRow: { email: string | null; pending_email?: string | null; archived_at: string | null } | null;
let clientReadError: { code: string } | null = null;
const filters: Array<[string, unknown]> = [];
const admin = {
  from(table: string) {
    const chain = {
      select: () => chain,
      eq: (col: string, v: unknown) => { filters.push([col, v]); return chain; },
      maybeSingle: async () => clientReadError ? { data: null, error: clientReadError } : { data: table === "clients" ? clientRow : null, error: null },
    };
    return chain;
  },
};

function studio(over: Partial<Studio> = {}): Studio {
  return {
    id: STUDIO, name: "Synthetic Studio", slug: "synthetic-studio", timezone: "America/New_York",
    owner_email: "owner@example.invalid", client_portal_enabled: true, ...over,
  } as unknown as Studio;
}

function run(env: NodeJS.ProcessEnv | undefined, over: Partial<Studio> = {}) {
  return sendClientSelfCancelConfirmation({
    admin: admin as never,
    appointmentId: APPT,
    clientId: CLIENT,
    cancelledAt: CANCELLED_AT,
    studio: studio(over),
    serviceName: "Full Face",
    durationMinutes: 45,
    startsAt: new Date("2026-11-09T19:30:00.000Z"),
    env,
    transport,
  });
}

beforeEach(() => {
  sent = [];
  filters.length = 0;
  clientReadError = null;
  clientRow = { email: "client@example.invalid", archived_at: null };
});

describe("client self-cancel confirmation: ships disabled", () => {
  it("is off when the activation variable is unset, empty or anything but \"true\"", async () => {
    for (const env of [{}, { HONE_CLIENT_CANCEL_CONFIRMATION_EMAIL_ENABLED: "" }, { HONE_CLIENT_CANCEL_CONFIRMATION_EMAIL_ENABLED: "1" }]) {
      expect(clientCancelConfirmationEmailEnabled(env as unknown as NodeJS.ProcessEnv)).toBe(false);
      expect(await run(env as unknown as NodeJS.ProcessEnv)).toBe("disabled");
    }
    expect(sent).toEqual([]);
  });

  it("the default environment (no override) sends nothing", async () => {
    delete process.env.HONE_CLIENT_CANCEL_CONFIRMATION_EMAIL_ENABLED;
    expect(await run(undefined)).toBe("disabled");
    expect(sent).toEqual([]);
  });
});

describe("client self-cancel confirmation: when activated", () => {
  it("sends one email to the client, scoped to this studio's client row", async () => {
    expect(await run(ON)).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("client@example.invalid");
    expect(filters).toEqual(expect.arrayContaining([["id", CLIENT], ["studio_id", STUDIO]]));
  });

  it("is idempotent per cancellation: the provider key is the same on a repeat and names no payload", async () => {
    await run(ON);
    await run(ON);
    expect(sent).toHaveLength(2);
    expect(sent[0].key).toBe(sent[1].key);
    expect(sent[0].key).toBe(`hone-waitlist-client-v2/${STUDIO}/${clientCancelConfirmationEventScope(APPT, CANCELLED_AT)}/no-payload-digest`);
  });

  it("a later cancellation of the same appointment (after a restore) is a new event", () => {
    expect(clientCancelConfirmationEventScope(APPT, CANCELLED_AT)).not.toBe(
      clientCancelConfirmationEventScope(APPT, "2026-11-10T09:00:00.000Z"),
    );
  });

  it("archived clients get nothing", async () => {
    clientRow = { email: "client@example.invalid", archived_at: "2026-10-01T00:00:00Z" };
    expect(await run(ON)).toBe("archived_client");
    expect(sent).toEqual([]);
  });

  it("no email on file, or an unusable one, sends nothing", async () => {
    for (const email of [null, "", "   ", "not-an-address"]) {
      clientRow = { email, archived_at: null };
      expect(await run(ON)).toBe("no_email");
    }
    clientRow = null;
    expect(await run(ON)).toBe("no_client");
    expect(sent).toEqual([]);
  });

  it("a client whose address is still pending is emailed there, and a confirmed address wins", async () => {
    clientRow = { email: null, pending_email: "pending@example.invalid", archived_at: null };
    expect(await run(ON)).toBe("sent");
    clientRow = { email: "client@example.invalid", pending_email: "pending@example.invalid", archived_at: null };
    expect(await run(ON)).toBe("sent");
    expect(sent.map((m) => m.to)).toEqual(["pending@example.invalid", "client@example.invalid"]);
  });

  it("an unreadable client row is reported as unconfirmed, not as no client", async () => {
    clientReadError = { code: "57014" };
    expect(await run(ON)).toBe("unconfirmed");
    expect(sent).toEqual([]);
  });

  it("the copy confirms the client's own cancellation, not one by the studio, with the booking reference", async () => {
    await run(ON);
    const { subject, text, html, replyTo } = sent[0];
    expect(subject).toContain("Appointment cancelled · Synthetic Studio");
    expect(text).toContain("has been cancelled.");
    expect(text).not.toContain("by the studio");
    expect(text).toMatch(/Booking reference: \S+/);
    expect(html).not.toContain("by the studio");
    expect(replyTo).toBe("owner@example.invalid");
  });

  it("offers a booking link only when the studio's client self-service allows it", async () => {
    await run(ON);
    expect(sent[0].text).toContain("https://app.example.invalid/book/synthetic-studio");
    sent = [];
    await run(ON, { client_portal_enabled: false } as Partial<Studio>);
    expect(sent[0].text).not.toContain("/book/");
  });

  it("a provider refusal is reported, not thrown", async () => {
    const refusing = { emails: { send: async () => ({ data: null, error: { name: "validation_error", message: "x" } }) } };
    const r = await sendClientSelfCancelConfirmation({
      admin: admin as never, appointmentId: APPT, clientId: CLIENT, cancelledAt: null, studio: studio(),
      serviceName: "Full Face", durationMinutes: 45, startsAt: new Date(), env: ON, transport: refusing,
    });
    expect(r).toBe("refused");
  });
});
