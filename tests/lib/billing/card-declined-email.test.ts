import { beforeEach, describe, expect, it, vi } from "vitest";

const alerts = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: Record<string, unknown>) => { alerts.push(a); } }));

import { emailBookingReference } from "@/lib/email/booking-reference";
import {
  CARD_DECLINED_SUPPRESS_SECONDS,
  CARD_DECLINED_TEMPLATE_KEY,
  notifyClientOfCardDecline,
  notifyClientOfCardDeclineSafely,
  type CardDeclineDeps,
  type CardDeclineSignal,
} from "@/lib/billing/card-declined-email";

type Row = Record<string, unknown> | null;

function makeState() {
  return {
    attempt: {
      id: "att_1", studio_id: "stud_1", client_id: "cli_1", appointment_id: "appt_1",
      charge_reason: "late_cancellation_fee", status: "failed", amount_cents: 2500, currency: "cad",
    } as Row,
    studio: {
      id: "stud_1", name: "Fern & Field", slug: "fern-field", timezone: "America/Toronto",
      owner_email: "owner@fern.example", postcare_contact_email: null,
      client_portal_enabled: true, studio_managed_appointments: false,
      send_card_declined_email: true,
    } as Row,
    client: { id: "cli_1", name: "Robin Example", preferred_name: null, email: "robin@client.example", archived_at: null } as Row,
    appointment: { id: "appt_1", starts_at: "2026-12-18T17:30:00Z" } as Row,
    readError: null as unknown,
    readErrorTable: null as string | null,
    ledger: null as Row,
    claim: "claimed" as unknown,
    claimError: null as unknown,
    rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
    reads: [] as Array<{ table: string; filters: Array<[string, unknown]> }>,
    sends: [] as Array<Record<string, unknown>>,
    sendResult: { ok: true } as Record<string, unknown>,
    sendThrows: false,
    recordResult: { data: true, error: null } as { data: unknown; error: unknown },
  };
}
let s = makeState();
let missingStudioColumn: string | null = null;

function fakeAdmin() {
  return {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let cols = "";
      const q = {
        select: (c: string) => { cols = c; return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        maybeSingle: async () => {
          s.reads.push({ table, filters });
          if (s.readError && (!s.readErrorTable || s.readErrorTable === table)) return { data: null, error: s.readError };
          if (table === "studios" && missingStudioColumn && cols.includes(missingStudioColumn)) {
            return { data: null, error: { code: "42703", message: `column studios.${missingStudioColumn} does not exist` } };
          }
          const data = table === "payment_charge_attempts" ? s.attempt
            : table === "studios" && s.studio ? Object.fromEntries(Object.entries(s.studio).filter(([k]) => cols.split(",").map((c) => c.trim()).includes(k)))
            : table === "clients" ? s.client
            : table === "client_email_sends" ? s.ledger
            : table === "appointments" ? s.appointment : null;
          return { data, error: null };
        },
      };
      return q;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      s.rpcCalls.push({ name, args });
      if (name === "claim_client_email_send") return { data: s.claimError ? null : s.claim, error: s.claimError };
      return s.recordResult;
    },
  };
}

function deps(): CardDeclineDeps {
  return {
    admin: fakeAdmin(),
    appOrigin: "https://app.example.test",
    send: async (opts) => {
      if (s.sendThrows) throw new Error("boom");
      s.sends.push(opts as Record<string, unknown>);
      return s.sendResult as never;
    },
  };
}

const decline = (over: Record<string, unknown> = {}): CardDeclineSignal => ({
  attemptId: "att_1",
  studioId: "stud_1",
  paymentIntent: {
    status: "requires_payment_method",
    last_payment_error: { type: "card_error", payment_method: { id: "pm_1", card: { brand: "visa", last4: "4242" } } },
    ...over,
  },
});

beforeEach(() => { s = makeState(); missingStudioColumn = null; alerts.length = 0; });

describe("notifyClientOfCardDecline: when it sends", () => {
  it("claims, sends one email to the client and records it as sent", async () => {
    const out = await notifyClientOfCardDecline(decline(), deps());
    expect(out).toBe("sent");
    expect(s.sends).toHaveLength(1);
    expect(s.sends[0].to).toBe("robin@client.example");
    expect(String(s.sends[0].text)).toContain("Visa ending in 4242");
    expect(String(s.sends[0].html)).toContain("https://app.example.test/portal/login?studio=fern-field");
    expect(s.sends[0].subject).toBe(`Your payment didn't go through · Ref ${emailBookingReference("appt_1")}`);
    expect(s.rpcCalls.map((c) => c.name)).toEqual(["claim_client_email_send", "record_client_email_result"]);
    expect(s.rpcCalls[0].args).toEqual({
      p_studio_id: "stud_1",
      p_template_key: CARD_DECLINED_TEMPLATE_KEY,
      p_dedupe_key: "card_declined:att_1",
      p_suppress_key: "card:pm_1",
      p_suppress_seconds: CARD_DECLINED_SUPPRESS_SECONDS,
    });
    expect(s.rpcCalls[1].args).toMatchObject({ p_studio_id: "stud_1", p_dedupe_key: "card_declined:att_1", p_sent: true });
  });

  it("greets the client by their preferred name, never the stored legal-style name", async () => {
    s.client = { ...s.client, preferred_name: "Bo" } as Row;
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("sent");
    expect(String(s.sends[0].text)).toContain("Hi Bo,");
    expect(String(s.sends[0].text)).not.toContain("Robin Example");
  });

  it("still sends when a self-service switch column does not exist yet; the missing switch keeps its default (portal on)", async () => {
    missingStudioColumn = "client_portal_enabled";
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("sent");
    expect(String(s.sends[0].html)).toContain("/portal/login?studio=fern-field");
  });

  it("a studio read failure that is not a missing switch column stays silent", async () => {
    missingStudioColumn = "send_card_declined_email";
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("read_failed");
    expect(s.sends).toHaveLength(0);
  });

  it("sends for a no-show fee too", async () => {
    s.attempt = { ...s.attempt!, charge_reason: "no_show_fee" };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("sent");
  });

  it("uses the studio contact instead of a button when the portal is off", async () => {
    s.studio = { ...s.studio!, client_portal_enabled: false };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("sent");
    expect(String(s.sends[0].html)).not.toContain("/portal/login");
    expect(String(s.sends[0].text)).toContain("owner@fern.example");
  });

  it("suppresses per client when Stripe gives no payment method id", async () => {
    await notifyClientOfCardDecline(decline({ last_payment_error: { type: "card_error" } }), deps());
    expect(s.rpcCalls[0].args.p_suppress_key).toBe("client:cli_1");
  });

  it("scopes every read to the studio", async () => {
    await notifyClientOfCardDecline(decline(), deps());
    for (const r of s.reads) {
      const studioFilter = r.filters.find(([c]) => c === "studio_id" || (r.table === "studios" && c === "id"));
      expect(studioFilter?.[1], r.table).toBe("stud_1");
    }
  });
});

describe("notifyClientOfCardDecline: when it stays silent", () => {
  it.each([
    ["not a card decline", decline({ last_payment_error: { type: "api_error" } }), "not_a_card_decline"],
    ["intent not awaiting a new card", decline({ status: "processing" }), "not_a_card_decline"],
  ])("%s", async (_n, signal, reason) => {
    expect(await notifyClientOfCardDecline(signal, deps())).toBe(reason);
    expect(s.sends).toHaveLength(0);
    expect(s.rpcCalls).toHaveLength(0);
  });

  it("a visit charge (the client is usually present and staff see the decline)", async () => {
    s.attempt = { ...s.attempt!, charge_reason: "session_payment" };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("not_a_fee_charge");
    expect(s.sends).toHaveLength(0);
  });

  it("an attempt Hone has not recorded as failed", async () => {
    s.attempt = { ...s.attempt!, status: "pending_stripe" };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("not_recorded_failed");
  });

  it.each([[false], [null], [undefined]])("studio switch %s (off by default)", async (v) => {
    s.studio = { ...s.studio!, send_card_declined_email: v };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("studio_switch_off");
    expect(s.rpcCalls).toHaveLength(0);
  });

  it("an archived client", async () => {
    s.client = { ...s.client!, archived_at: "2026-12-01T00:00:00Z" };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("client_archived");
  });

  it("a client with no email", async () => {
    s.client = { ...s.client!, email: null };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("no_recipient");
  });

  it("an unknown currency", async () => {
    s.attempt = { ...s.attempt!, currency: "eur" };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("unknown_currency");
  });

  it.each([["duplicate"], ["suppressed"]])("the claim answers %s", async (answer) => {
    s.claim = answer;
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe(answer);
    expect(s.sends).toHaveLength(0);
    expect(s.rpcCalls.map((c) => c.name)).toEqual(["claim_client_email_send"]);
  });

  it("another delivery holds the claim: nothing sends here, and Stripe is asked to come back in case that one fails", async () => {
    s.claim = "in_flight";
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("send_retry");
    expect(s.sends).toHaveLength(0);
    expect(s.rpcCalls.map((c) => c.name)).toEqual(["claim_client_email_send"]);
  });

  it("the claim store is missing or fails (migration not applied): nothing sends", async () => {
    s.claimError = { code: "PGRST202", message: "function not found" };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("claim_failed");
    expect(s.sends).toHaveLength(0);
  });

  it("a read fails", async () => {
    s.readError = { code: "XX000", message: "down" };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("read_failed");
    expect(s.sends).toHaveLength(0);
  });
});

describe("notifyClientOfCardDecline: failures never escape", () => {
  it("records a provider failure as not sent", async () => {
    s.sendResult = { ok: false, error: "provider_rejected", retryable: false };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("send_failed");
    expect(s.rpcCalls[1]).toMatchObject({ name: "record_client_email_result", args: { p_sent: false } });
  });

  it("a temporary provider failure is recorded as not sent and reported as retryable, under one provider key for every attempt", async () => {
    s.sendResult = { ok: false, error: "timeout", retryable: true };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("send_retry");
    expect(s.rpcCalls[1]).toMatchObject({ name: "record_client_email_result", args: { p_sent: false } });
    s.sendResult = { ok: true };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("sent");
    expect(s.sends.map((m) => m.idempotencyKey)).toEqual(Array(2).fill("hone-client-email-v1/stud_1/card_declined/card_declined:att_1"));
  });

  it.each([
    ["the database errors", { data: null, error: { code: "57014" } }],
    ["the claim is no longer this worker's", { data: false, error: null }],
  ])("a send whose result is not recorded asks Stripe to come back instead of reporting sent: %s", async (_name, recordResult) => {
    s.recordResult = recordResult;
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("send_retry");
    s.sendResult = { ok: false };
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("send_retry");
  });

  it("a thrown send is caught and recorded as not sent", async () => {
    s.sendThrows = true;
    expect(await notifyClientOfCardDecline(decline(), deps())).toBe("send_failed");
    expect(s.rpcCalls[1]).toMatchObject({ name: "record_client_email_result", args: { p_sent: false } });
  });
});

describe("a decline email that a brief database error or a refusal stops", () => {
  const notify = () => notifyClientOfCardDeclineSafely(decline(), deps());

  it.each(["payment_charge_attempts", "studios", "clients"])("a temporary failure reading %s asks Stripe to come back, with no alert", async (table) => {
    s.readError = { code: "57014", message: "canceling statement due to statement timeout" };
    s.readErrorTable = table;
    expect(await notify()).toBe("send_retry");
    expect(s.sends).toHaveLength(0);
    expect(alerts).toEqual([]);
  });

  it.each([{ code: "57014", message: "timeout" }, { code: "", message: "TypeError: fetch failed" }])("a temporary claim failure %j asks Stripe to come back", async (error) => {
    s.claimError = error;
    expect(await notify()).toBe("send_retry");
    expect(s.sends).toHaveLength(0);
  });

  it("a refusal raises one alert that names the payment and no client", async () => {
    s.sendResult = { ok: false, error: "provider_rejected", retryable: false };
    expect(await notify()).toBe("send_failed");
    expect(alerts).toEqual([expect.objectContaining({
      severity: "warning", event: "client_payment_email_not_sent", studioId: "stud_1",
      safeDetails: { email_template: CARD_DECLINED_TEMPLATE_KEY, payment_reference: "att_1", outcome: "send_failed" },
    })]);
    expect(JSON.stringify(alerts)).not.toContain("robin");
  });

  it("an email 0514 no longer retries is reported as not sent; one already sent stays a quiet duplicate", async () => {
    s.claim = "duplicate";
    s.ledger = { status: "failed" };
    expect(await notify()).toBe("send_failed");
    expect(alerts).toHaveLength(1);
    s.ledger = { status: "sent" };
    expect(await notify()).toBe("duplicate");
    expect(alerts).toHaveLength(1);
  });

  it("a studio with the email off raises no alert", async () => {
    s.studio = { ...s.studio, send_card_declined_email: false } as Row;
    expect(await notify()).toBe("studio_switch_off");
    s.readError = { code: "42501", message: "denied" };
    expect(await notify()).toBe("read_failed");
    expect(alerts).toEqual([]);
  });
});
