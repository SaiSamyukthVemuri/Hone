import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";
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
// the same lookup, before they claim anything.
//
// MERGED WITH THE 0410 LEDGER (#1941): STOP stays phone-wide across every sender, and only an explicit START lifts it, on the number that
// received the STOP. The row stamps are not cleared by START (the waitlist keeps them terminal), so for appointment texts a stamp counts as
// lifted when the ledger holds a START LATER than it. A practitioner's withdrawal is never lifted by START.

vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));

const SID = `SM${"0f".repeat(16)}`;
const PHONE = "+16475550123";

type Candidate = {
  id: string;
  studio_id: string;
  phone: string | null;
  sms_opted_out_at: string | null;
  sms_opt_out_source?: "twilio_stop" | "practitioner" | null;
};
type Keyword = { sender: string | null; last_stop_at: string | null; last_start_at: string | null };

const SENDER_A = "+15550001111"; // TWILIO_FROM_NUMBER below: the number these texts are sent from
const SENDER_B = "+15550002222"; // another number in Hone

function admin(opts: { clients: Candidate[]; clientsReadFails?: boolean; prospects?: Candidate[]; keywords?: Keyword[] }) {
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
    rpc(fn: string, args?: Record<string, unknown>) {
      rpcs.push(fn);
      if (fn === "waitlist_prospect_suppression_candidates") return page(opts.prospects ?? []);
      const facts = permissionRpc(fn, args);
      if (facts && fn === "sms_send_permission_facts") {
        // The studio's worded consent (the helper's default), plus this phone's keyword ledger, at every sender.
        return Promise.resolve({ data: { ...(facts.data as object), keywords: opts.keywords ?? [] }, error: null });
      }
      return Promise.resolve(facts ?? { data: true, error: null });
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
const stopped: Candidate = {
  id: "c-1",
  studio_id: "studio-a",
  phone: "(647) 555-0123",
  sms_opted_out_at: "2026-12-01T00:00:00Z",
  sms_opt_out_source: "twilio_stop",
};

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
const ENV_KEYS = ["VERCEL_ENV", "SMS_PHONE_HASH_KEYS", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.VERCEL_ENV = "production";
  // HON-93: production refuses the published test hash key; a synthetic key no one publishes (as send-appointment-permission does).
  process.env.SMS_PHONE_HASH_KEYS = JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") });
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = SENDER_A;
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

  it("control: a different number's STOP, or a stamp no longer on the row, still lets the confirmation send", async () => {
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

const sends = async (client: SupabaseClient) => ({
  confirmation: await confirmation(client),
  reminder24: await reminder(send24hReminderSmsToClient, client),
  reminder2: await reminder(send2hReminderSmsToClient, client),
});
const allSkipped = (reason: string) => ({
  confirmation: { ok: false, skipped: true, reason },
  reminder24: { ok: false, skipped: true, reason },
  reminder2: { ok: false, skipped: true, reason },
});

describe("phone-wide STOP with the keyword ledger: every sender blocked, and only an explicit START restores", () => {
  it("a STOP sent to ANOTHER number blocks texts from this one, before any claim (STOP is phone-wide, not per sender)", async () => {
    const { client, rpcs } = admin({ clients: [], keywords: [{ sender: SENDER_B, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: null }] });
    // The number-scoped verdict itself now refuses (Sam, 7 Dec 2026), before the phone-wide list is even read.
    expect(await sends(client)).toEqual(allSkipped("stopped"));
    expect(claims(rpcs)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Sam 7 Dec: START on the number that received the STOP restores ONLY that number; this number stays blocked", async () => {
    const { client, rpcs } = admin({
      clients: [stopped],
      prospects: [{ id: "p-1", studio_id: "studio-a", phone: PHONE, sms_opted_out_at: "2026-12-01T00:00:00Z" }],
      keywords: [{ sender: SENDER_B, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: "2026-12-02T00:00:00Z" }],
    });
    expect(await sends(client)).toEqual(allSkipped("stopped"));
    expect(claims(rpcs)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a START to THIS number after the STOP restores every appointment text from it, even with the old row stamps still in place", async () => {
    const { client, rpcs } = admin({
      clients: [stopped],
      prospects: [{ id: "p-1", studio_id: "studio-a", phone: PHONE, sms_opted_out_at: "2026-12-01T00:00:00Z" }],
      keywords: [
        { sender: SENDER_B, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: "2026-12-02T00:00:00Z" },
        { sender: SENDER_A, last_stop_at: null, last_start_at: "2026-12-03T00:00:00Z" },
      ],
    });
    const r = await sends(client);
    expect(r.confirmation).toEqual({ ok: true, messageSid: SID });
    expect(claims(rpcs)).toContain("claim_sms_send");
    expect(fetchMock).toHaveBeenCalled();
  });

  it("START to ANOTHER number restores nothing here: the STOP to the first number still blocks this one", async () => {
    const { client } = admin({
      clients: [stopped],
      keywords: [
        { sender: SENDER_B, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: null },
        { sender: "+15550003333", last_stop_at: null, last_start_at: "2026-12-02T00:00:00Z" },
      ],
    });
    expect(await sends(client)).toEqual(allSkipped("stopped"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a START to THIS number restores it even though the STOP went to another number; a START before that STOP does not", async () => {
    const later = admin({
      clients: [stopped],
      keywords: [
        { sender: SENDER_B, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: null },
        { sender: SENDER_A, last_stop_at: null, last_start_at: "2026-12-02T00:00:00Z" },
      ],
    });
    expect((await sends(later.client)).confirmation).toEqual({ ok: true, messageSid: SID });
    fetchMock.mockClear();
    const earlier = admin({
      clients: [stopped],
      keywords: [
        { sender: SENDER_B, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: null },
        { sender: SENDER_A, last_stop_at: null, last_start_at: "2026-11-30T00:00:00Z" },
      ],
    });
    expect(await sends(earlier.client)).toEqual(allSkipped("stopped"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a START EARLIER than the stamp lifts nothing (no implicit restore of a later STOP)", async () => {
    const { client } = admin({ clients: [stopped], keywords: [{ sender: SENDER_B, last_stop_at: null, last_start_at: "2026-11-30T00:00:00Z" }] });
    expect(await sends(client)).toEqual(allSkipped("phone_opted_out"));
  });

  it("a stamp with no ledger event (a STOP handled before 0410) blocks until a START", async () => {
    expect(await sends(admin({ clients: [stopped] }).client)).toEqual(allSkipped("phone_opted_out"));
    const prospectOnly = admin({ clients: [], prospects: [{ id: "p-1", studio_id: "studio-a", phone: PHONE, sms_opted_out_at: "2026-12-01T00:00:00Z" }] });
    expect(await sends(prospectOnly.client)).toEqual(allSkipped("phone_opted_out"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a practitioner's withdrawal at another studio is never lifted by START", async () => {
    const withdrawn: Candidate = { ...stopped, sms_opt_out_source: "practitioner" };
    const { client } = admin({ clients: [withdrawn], keywords: [{ sender: SENDER_A, last_stop_at: null, last_start_at: "2026-12-02T00:00:00Z" }] });
    expect(await sends(client)).toEqual(allSkipped("phone_opted_out"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("waitlist texts stay terminal: after START the waitlist lookup still reports the number suppressed", async () => {
    const { client } = admin({
      clients: [stopped],
      keywords: [{ sender: SENDER_B, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: "2026-12-02T00:00:00Z" }],
    });
    expect(await lookupPhoneWideSuppression(client, PHONE)).toEqual({ ok: true, suppressed: true });
  });

  it("a keyword ledger that cannot be read sends nothing", async () => {
    const { client, rpcs } = admin({ clients: [] });
    const failing = {
      from: client.from.bind(client),
      rpc: (fn: string, args?: Record<string, unknown>) =>
        fn === "sms_send_permission_facts" && !args?.p_studio_id
          ? Promise.resolve({ data: null, error: { message: "down" } })
          : client.rpc(fn, args),
    } as unknown as SupabaseClient;
    expect(await sends(failing)).toEqual(allSkipped("suppression_check_failed"));
    expect(claims(rpcs)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("EVERY SMS send path asks the phone-wide STOP list first", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) return walk(p);
      return /\.tsx?$/.test(name) ? [p] : [];
    });
  const senders = ["app", "lib"]
    .flatMap((d) => walk(join(process.cwd(), d)))
    .filter((f) => readFileSync(f, "utf8").includes("sendSmsSafely("))
    .filter((f) => !/export (async )?function sendSmsSafely/.test(readFileSync(f, "utf8")));

  it("each file that sends through the provider reads lookupPhoneWideSuppression", () => {
    expect(senders.length).toBeGreaterThan(0);
    for (const f of senders) expect([f, readFileSync(f, "utf8").includes("lookupPhoneWideSuppression(")]).toEqual([f, true]);
  });

  it("appointment texts: every ledgered send is preceded by the appointment-scoped check, once per send function", () => {
    const src = readFileSync(join(process.cwd(), "lib/sms/send-appointment.ts"), "utf8");
    // Scoped to the number the text goes from: START restores only the number that received it (Sam, 7 Dec 2026).
    expect(src).toMatch(/lookupPhoneWideSuppression\(admin, p, \{ scope: "appointment", sender(: [^}]+)? \}\)/);
    const sendsAt = [...src.matchAll(/await sendWithLedgerRow\(\{/g)].map((m) => m.index ?? 0);
    const checksAt = [...src.matchAll(/await phoneWideStopSkip\(/g)].map((m) => m.index ?? 0);
    expect(sendsAt.length).toBeGreaterThan(0);
    expect(checksAt.length).toBe(sendsAt.length);
    // Each send has its own check before it, after the previous send.
    sendsAt.forEach((at, i) => {
      expect(checksAt[i]).toBeLessThan(at);
      if (i > 0) expect(checksAt[i]).toBeGreaterThan(sendsAt[i - 1]);
    });
  });
});
