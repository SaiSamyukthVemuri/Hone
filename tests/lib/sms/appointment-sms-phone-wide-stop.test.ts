import { claimRowV2 } from "../../fixtures/reminder-claim-v2";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { permissionRpc, withRowStampFacts } from "@/tests/lib/sms/helpers/permission-facts";
import { withNoProviderStop } from "@/tests/lib/sms/helpers/twilio-stop-read";
import {
  send24hReminderSmsToClient,
  send2hReminderSmsToClient,
  sendBookingConfirmationSmsToClient,
} from "@/lib/sms/send-appointment";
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
const SENDER_A = "+16475550111";
const SENDER_B = "+15550002222";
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
      if (fn === "appointment_reminder_claim_is_current" || fn === "begin_appointment_reminder_handoff") return Promise.resolve({ data: true, error: null });
      if (fn === "record_appointment_reminder_v2") return Promise.resolve({ data: "recorded", error: null });
      if (fn === "claim_appointment_reminder_v2") {
        return Promise.resolve({ data: [claimRowV2({ result: "claimed", starts_at: "2026-12-10T15:00:00Z" })], error: null });
      }
      const facts = permissionRpc(fn, args);
      if (facts && fn === "sms_send_permission_facts") {
        return Promise.resolve({ data: { ...(facts.data as object), keywords: withRowStampFacts(opts.keywords ?? [], args?.p_row_stop_at) }, error: null });
      }
      return Promise.resolve(facts ?? { data: fn !== "sms_destination_blocked", error: null });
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
const newClient = { phone: PHONE, sms_consent_at: "2026-12-07T10:00:00Z", sms_opted_out_at: null };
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
    clientId: "00000000-0000-4000-8000-000000000003",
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
  process.env.SMS_PHONE_HASH_KEYS = JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") });
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = SENDER_A;
  fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: SID }), { status: 201 })));
  vi.stubGlobal("fetch", withNoProviderStop(fetchMock as never));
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
describe("STOP with the keyword ledger is per number (owner decision, 11 Dec 2026), and only an explicit START restores", () => {
  it.each([["shared", SENDER_A], ["dedicated", SENDER_B]] as const)(
    "an independent STOP still holds after START to the %s sender during the transition", async (_label, shared) => {
      vi.stubEnv("HONE_SMS_SHARED_NUMBER_HOLD_UNTIL", "");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-09T15:00:00Z"));
      vi.stubEnv("TWILIO_FROM_NUMBER", shared);
      try {
        const first = { sender: SENDER_A, last_stop_at: "2026-12-01T11:00:00Z", last_start_at: "2026-12-01T12:00:00Z" };
        const second = { sender: SENDER_B, last_stop_at: "2026-12-01T10:00:00Z", last_start_at: null };
        const blocked = admin({ clients: [], keywords: [first, second] });
        expect(await sends(blocked.client)).toEqual(allSkipped("stopped"));
        expect(await lookupPhoneWideSuppression(blocked.client, PHONE, { scope: "waitlist_send", sender: SENDER_A }))
          .toEqual({ ok: true, suppressed: true });
        expect(claims(blocked.rpcs)).toEqual([]);
        expect(fetchMock).not.toHaveBeenCalled();
        const restored = admin({ clients: [], keywords: [first, { ...second, last_start_at: "2026-12-01T13:00:00Z" }] });
        const sent = await sends(restored.client);
        expect(sent.confirmation).toEqual({ ok: true, messageSid: SID });
        expect(sent.reminder24.ok).toBe(true);
        expect(sent.reminder2.ok).toBe(true);
        expect(claims(restored.rpcs)).toEqual(["claim_sms_send", "claim_appointment_reminder_v2", "claim_appointment_reminder_v2"]);
        expect(fetchMock).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
        vi.unstubAllEnvs();
      }
    });
  it("a STOP sent to ANOTHER number does not block texts from this one; a STOP to THIS number does, before any claim", async () => {
    const other = admin({ clients: [], keywords: [{ sender: SENDER_B, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: null }] });
    expect((await sends(other.client)).confirmation).toEqual({ ok: true, messageSid: SID });
    fetchMock.mockClear();
    const own = admin({ clients: [], keywords: [{ sender: SENDER_A, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: null }] });
    expect(await sends(own.client)).toEqual(allSkipped("stopped"));
    expect(claims(own.rpcs)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("another number's STOP stamps every studio's rows, but the stamp it wrote does not block this number", async () => {
    const { client, rpcs } = admin({
      clients: [stopped],
      keywords: [{ sender: SENDER_B, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: null }],
    });
    expect((await sends(client)).confirmation).toEqual({ ok: true, messageSid: SID });
    expect(claims(rpcs)).toContain("claim_sms_send");
  });
  it("a START to THIS number after its STOP restores every appointment text from it, even with the old row stamps still in place", async () => {
    const { client, rpcs } = admin({
      clients: [{ ...stopped, sms_opted_out_at: "2026-12-01T00:00:00Z" }],
      prospects: [{ id: "p-1", studio_id: "studio-a", phone: PHONE, sms_opted_out_at: "2026-12-01T00:00:00Z" }],
      keywords: [{ sender: SENDER_A, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: "2026-12-03T00:00:00Z" }],
    });
    const r = await sends(client);
    expect(r.confirmation).toEqual({ ok: true, messageSid: SID });
    expect(claims(rpcs)).toContain("claim_sms_send");
    expect(fetchMock).toHaveBeenCalled();
  });
  it("a START to ANOTHER number restores nothing here: this number's own STOP still blocks it", async () => {
    const { client } = admin({
      clients: [stopped],
      keywords: [
        { sender: SENDER_A, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: null },
        { sender: SENDER_B, last_stop_at: null, last_start_at: "2026-12-02T00:00:00Z" },
      ],
    });
    expect(await sends(client)).toEqual(allSkipped("stopped"));
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("a START to THIS number before its STOP does not lift it", async () => {
    const { client } = admin({
      clients: [stopped],
      keywords: [{ sender: SENDER_A, last_stop_at: "2026-12-01T00:00:00Z", last_start_at: "2026-11-30T00:00:00Z" }],
    });
    expect(await sends(client)).toEqual(allSkipped("stopped"));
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
    const changeDispatcher = join(process.cwd(), "lib/sms/appointment-change-dispatch.ts");
    expect(senders).toContain(changeDispatcher);
    for (const f of senders) {
      const source = readFileSync(f, "utf8");
      if (f === changeDispatcher) {
        expect(source).toMatch(/import \{ [^}]*changePhoneClear[^}]* \} from "\.\/appointment-change-route"/);
        const helper = readFileSync(join(process.cwd(), "lib/sms/appointment-change-route.ts"), "utf8");
        expect(helper).toMatch(/function changePhoneClear\([^{]*\{ sender \}[^]*?await lookupPhoneWideSuppression\(admin, phone, \{\s*scope: "appointment", sender: sender.senderE164, account: sender.account,/);
        expect(helper).toContain("return read.ok && read.suppressed === false;");
        const gate = "!await changePhoneClear(admin, row.phone, route)";
        const check = source.indexOf("const beforeDispatch = async () =>");
        const send = source.indexOf("await sendSmsSafely(");
        expect(source.indexOf(gate)).toBeGreaterThan(-1);
        expect(source.indexOf(gate)).toBeLessThan(check);
        expect(source.lastIndexOf(gate)).toBeGreaterThan(check);
        expect(source.lastIndexOf(gate)).toBeLessThan(send);
        expect(source.slice(send, source.indexOf("});", send))).toContain("beforeDispatch,");
      } else {
        expect([f, source.includes("lookupPhoneWideSuppression(")]).toEqual([f, true]);
      }
    }
  });
  it("appointment texts: every ledgered send checks first and reminders check again at handoff", () => {
    const src = readFileSync(join(process.cwd(), "lib/sms/send-appointment.ts"), "utf8");
    expect(src).toMatch(/lookupPhoneWideSuppression\(admin, p, \{ scope: "appointment", sender(: [^}]+)? \}\)/);
    const sendsAt = [...src.matchAll(/await sendWithLedgerRow\(\{/g)].map((m) => m.index ?? 0);
    const checksAt = [...src.matchAll(/const stopSkip = await phoneWideStopSkip\(/g)].map((m) => m.index ?? 0);
    expect(sendsAt.length).toBeGreaterThan(0);
    expect(checksAt.length).toBe(sendsAt.length);
    const late = src.indexOf("const stopped = await phoneWideStopSkip(");
    expect(late).toBeGreaterThan(sendsAt[0]);
    expect(late).toBeLessThan(sendsAt[1]);
    const guard = src.indexOf("const beforeDispatch = reminder ?");
    const recheck = src.indexOf("const denied = await reminder.recheck()");
    const handoff = src.indexOf("await beginReminderHandoff(args.admin, reminder.claim, {");
    expect(guard).toBeGreaterThan(late);
    expect(recheck).toBeGreaterThan(guard);
    expect(handoff).toBeGreaterThan(recheck);
    expect(src.indexOf("await sendSmsSafely(")).toBeGreaterThan(handoff);
    expect(src).toContain("...(beforeDispatch ? { beforeDispatch } : {})");
    sendsAt.forEach((at, i) => {
      expect(checksAt[i]).toBeLessThan(at);
      if (i > 0) expect(checksAt[i]).toBeGreaterThan(sendsAt[i - 1]);
    });
  });
});
