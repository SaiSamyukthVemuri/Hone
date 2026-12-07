import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  send24hReminderSmsToClient,
  send2hReminderSmsToClient,
  sendBookingConfirmationSmsToClient,
} from "@/lib/sms/send-appointment";

// STOP IS PHONE-WIDE FOR APPOINTMENT TEXTS TOO.
//
// An inbound STOP stamps every client row that has the number when the STOP arrives. A client row created AFTER it
// (the person books at another studio, or an owner adds them) carries no stamp, and if that booking records fresh SMS
// consent, the appointment gate used to see an un-opted-out, consented row and text the number. The waitlist sends
// already read the phone-wide STOP list at send time. Confirmations and both reminders now read the same list, through
// the same lookup, before they claim anything. Only an explicit START (which clears the stamp) lifts it.

vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));

const SID = `SM${"0f".repeat(16)}`;
const PHONE = "+16475550123";

type Candidate = { id: string; studio_id: string; phone: string | null; sms_opted_out_at: string | null };

function admin(opts: { clients: Candidate[]; clientsReadFails?: boolean }) {
  const rpcs: string[] = [];
  const page = (rows: Candidate[], fails = false) => {
    let after: string | null = null;
    const q = {
      not: () => q,
      gt: (_c: string, v: string) => {
        after = v;
        return q;
      },
      order: () => q,
      limit: () =>
        Promise.resolve(
          fails
            ? { data: null, error: { message: "read failed" } }
            : { data: rows.filter((r) => r.sms_opted_out_at && (after === null || r.id > after)), error: null },
        ),
    };
    return q;
  };
  const client = {
    from(table: string) {
      if (table !== "clients") throw new Error(`unexpected table ${table}`);
      return { select: () => page(opts.clients, opts.clientsReadFails) };
    },
    rpc(fn: string) {
      rpcs.push(fn);
      if (fn === "waitlist_prospect_suppression_candidates") return page([]);
      return Promise.resolve({ data: true, error: null });
    },
  } as unknown as SupabaseClient;
  return { client, rpcs };
}

const studio = {
  id: "studio-b",
  name: "Studio B",
  send_confirmation_sms: true,
  send_24h_sms_reminders: true,
  send_2h_sms_reminders: true,
};
// The NEW row at studio B: consented today, never stamped, because it did not exist when the number said STOP.
const newClient = { phone: PHONE, sms_consent_at: "2026-12-07T10:00:00Z", sms_opted_out_at: null };
// The row the STOP reached, at another studio, in another spelling of the same number.
const stopped: Candidate = { id: "c-1", studio_id: "studio-a", phone: "(647) 555-0123", sms_opted_out_at: "2026-12-01T00:00:00Z" };

const confirmation = (client: SupabaseClient) =>
  sendBookingConfirmationSmsToClient({
    admin: client,
    appointmentId: "appt-1",
    startsAt: new Date("2026-12-10T15:00:00Z"),
    timezone: "America/Toronto",
    studio,
    client: newClient,
    intakeUrl: null,
    manageUrl: null,
  });
const reminder = (send: typeof send24hReminderSmsToClient, client: SupabaseClient) =>
  send({
    admin: client,
    appointmentId: "appt-1",
    window: { startIso: "2026-12-10T00:00:00Z", endIso: "2026-12-11T00:00:00Z" },
    timezone: "America/Toronto",
    studio,
    client: newClient,
    manageUrlFor: () => null,
  });

let fetchMock: ReturnType<typeof vi.fn>;
const ENV_KEYS = ["VERCEL_ENV", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.VERCEL_ENV = "production";
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = "+15550001111";
  fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: SID }), { status: 201 })));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const claims = (rpcs: string[]) => rpcs.filter((r) => r.startsWith("claim_"));

describe("a number that said STOP is not texted from a client row created after the STOP", () => {
  it("booking confirmation: skipped before any claim or provider request", async () => {
    const { client, rpcs } = admin({ clients: [stopped] });
    expect(await confirmation(client)).toEqual({ ok: false, skipped: true, reason: "phone_opted_out" });
    expect(claims(rpcs)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["24-hour", send24hReminderSmsToClient],
    ["2-hour", send2hReminderSmsToClient],
  ])("%s reminder: skipped before any claim or provider request", async (_label, send) => {
    const { client, rpcs } = admin({ clients: [stopped] });
    expect(await reminder(send, client)).toEqual({ ok: false, skipped: true, reason: "phone_opted_out" });
    expect(claims(rpcs)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a STOP list that cannot be read completely sends nothing", async () => {
    const { client, rpcs } = admin({ clients: [stopped], clientsReadFails: true });
    expect(await confirmation(client)).toEqual({ ok: false, skipped: true, reason: "suppression_check_failed" });
    expect(await reminder(send24hReminderSmsToClient, client)).toEqual({ ok: false, skipped: true, reason: "suppression_check_failed" });
    expect(claims(rpcs)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("control: a different number's STOP, or a START that cleared the stamp, still lets the confirmation send", async () => {
    const other: Candidate = { ...stopped, phone: "+16475559999" };
    const started: Candidate = { ...stopped, sms_opted_out_at: null };
    for (const rows of [[other], [started]]) {
      fetchMock.mockClear();
      const { client, rpcs } = admin({ clients: rows });
      expect(await confirmation(client)).toEqual({ ok: true, messageSid: SID });
      expect(claims(rpcs)).toEqual(["claim_sms_send"]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
});
