import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { buildReminderCandidateQuery, type SmsDueScope } from "@/lib/cron/reminder-candidate-query";
import { decideReminderSend, dueStartRanges, smsReminderScanWindowIso } from "@/lib/sms/reminder-quiet-hours";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const DAY = `2031-0${1 + (Math.floor(Math.random() * 8))}-1${Math.floor(Math.random() * 9)}`;
const at = (h: number) => `${DAY}T${String(h).padStart(2, "0")}:00:00.000Z`;
const WINDOW = { startIso: `${DAY}T00:00:00.000Z`, endIso: `${DAY}T23:59:59.000Z` };
const hash64 = () => randomUUID().replaceAll("-", "").padEnd(64, "0");
let A: SeededStudio;
let B: SeededStudio;
let archivedClientId: string;
let appt: { active: string; archived: string; other: string; sent: string };
async function insertAppt(s: SeededStudio, clientId: string, hour: number, sentAt?: string) {
  const r = await adminQuery(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
        duration_minutes, status, cancellation_token_hash, reminder_24h_sent_at)
     values (gen_random_uuid(), $1, $2, $3, null, $4::timestamptz, $5::timestamptz,
             60, 'confirmed', $6, $7::timestamptz)
     returning id`,
    [s.studioId, s.practitionerId, clientId, at(hour), at(hour + 1), hash64(), sentAt ?? null],
  );
  return r.rows[0].id as string;
}
beforeAll(async () => {
  A = await seedStudio("rem-arch-a");
  B = await seedStudio("rem-arch-b");
  archivedClientId = randomUUID();
  await adminQuery(
    `insert into public.clients (id, studio_id, name, archived_at) values ($1, $2, 'Archived', now())`,
    [archivedClientId, A.studioId],
  );
  appt = {
    active: await insertAppt(A, A.clientId, 10),
    archived: await insertAppt(A, archivedClientId, 12),
    other: await insertAppt(B, B.clientId, 14),
    sent: await insertAppt(A, A.clientId, 16, at(1)),
  };
});
afterAll(async () => {
  await closePool();
});
const ours = (rows: Array<{ id: string }> | null) =>
  (rows ?? []).filter((r) => [appt.active, appt.archived, appt.other, appt.sent].includes(r.id)).map((r) => r.id);
function run(opts: Partial<Parameters<typeof buildReminderCandidateQuery>[1]> = {}) {
  return buildReminderCandidateQuery(admin, {
    ...WINDOW,
    notSentColumn: "reminder_24h_sent_at",
    attemptsColumn: "reminder_24h_send_attempts",
    after: null,
    limit: 50,
    signal: new AbortController().signal,
    ...opts,
  });
}
describe("the route's exact candidate query, on the real chain", () => {
  it("does not error, and returns the non-archived client's appointment", async () => {
    const { data, error } = await run();
    expect(error).toBeNull();
    expect(ours(data)).toContain(appt.active);
  });
  it("excludes the archived client's appointment", async () => {
    const { data, error } = await run();
    expect(error).toBeNull();
    expect(ours(data)).not.toContain(appt.archived);
  });
  it("another studio's non-archived rows behave as before (returned)", async () => {
    const { data } = await run();
    expect(ours(data)).toContain(appt.other);
  });
  it("the window filters still apply (an already-reminded row stays out)", async () => {
    const { data } = await run();
    expect(ours(data)).not.toContain(appt.sent);
    expect(ours(data).sort()).toEqual([appt.active, appt.other].sort());
  });
  it("the embed still carries the columns the passes read, and archived_at is null", async () => {
    const { data } = await run();
    const row = (data ?? []).find((r) => r.id === appt.active) as unknown as { client: Record<string, unknown> };
    const client = Array.isArray(row.client) ? row.client[0] : row.client;
    expect(client).toMatchObject({ archived_at: null });
    for (const col of ["name", "email", "phone", "sms_consent_at", "sms_opted_out_at"]) expect(client).toHaveProperty(col);
  });
  it("the keyset cursor works with the filter (second page after the first row)", async () => {
    const first = await run({ limit: 1 });
    expect(first.error).toBeNull();
    const firstRow = (first.data ?? [])[0] as { id: string; starts_at: string } | undefined;
    expect(firstRow).toBeDefined();
    const next = await run({ after: { startsAt: firstRow!.starts_at, id: firstRow!.id }, limit: 50 });
    expect(next.error).toBeNull();
    expect((next.data ?? []).map((r) => r.id)).not.toContain(firstRow!.id);
  });
  it("the SMS column variant of the same query also runs without error", async () => {
    const { error } = await run({
      notSentColumn: "sms_reminder_24h_sent_at",
      attemptsColumn: "sms_reminder_24h_send_attempts",
    });
    expect(error).toBeNull();
  });
  it("control: without the archived filter the archived row IS selectable (the seed is real)", async () => {
    const { data, error } = await admin
      .from("appointments")
      .select("id, client:clients!inner(archived_at)")
      .eq("studio_id", A.studioId)
      .gte("starts_at", WINDOW.startIso)
      .lte("starts_at", WINDOW.endIso);
    expect(error).toBeNull();
    expect((data ?? []).map((r) => r.id)).toContain(appt.archived);
  });
  it("an unarchived client is selected again (nothing permanent)", async () => {
    await adminQuery(`update public.clients set archived_at = null where id = $1`, [archivedClientId]);
    const { data, error } = await run();
    expect(error).toBeNull();
    expect(ours(data)).toContain(appt.archived);
  });
});

describe("HON-233: the SMS due-start filter, through PostgREST on the real chain", () => {
  const NOW = Date.parse(`${DAY}T15:00:00.000Z`);
  const iso = (ms: number) => new Date(ms).toISOString();
  const HOUR = 60 * 60_000;
  let T: SeededStudio;
  let K: SeededStudio;
  let O: SeededStudio;
  let N: SeededStudio;
  let P: SeededStudio;
  let badPhone: string;
  let outOfScope: string;
  let noConsent: string;
  let rows: { torontoDue: string; kolkataDue: string; torontoWaiting: string; kolkataWaiting: string };
  let scopes: SmsDueScope[];
  const window = smsReminderScanWindowIso("2h", NOW);
  async function insertAt(s: SeededStudio, startMs: number, clientId = s.clientId) {
    const r = await adminQuery(
      `insert into public.appointments
         (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
          duration_minutes, status, cancellation_token_hash)
       values (gen_random_uuid(), $1, $2, $3, null, $4::timestamptz, $5::timestamptz, 60, 'confirmed', $6)
       returning id`,
      [s.studioId, s.practitionerId, clientId, iso(startMs), iso(startMs + HOUR), hash64()],
    );
    return r.rows[0].id as string;
  }
  beforeAll(async () => {
    T = await seedStudio("rem-due-tor");
    K = await seedStudio("rem-due-kol");
    O = await seedStudio("rem-due-off");
    N = await seedStudio("rem-due-noc");
    P = await seedStudio("rem-due-bad");
    await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [T.studioId]);
    await adminQuery(`update public.studios set timezone = 'Asia/Kolkata' where id = $1`, [K.studioId]);
    await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [O.studioId]);
    await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = any($1::uuid[])`, [[N.studioId, P.studioId]]);
    outOfScope = await insertAt(O, NOW + 2 * HOUR + 5 * 60_000);
    await adminQuery(
      `update public.clients set phone = '+1 (416) 555-0199', sms_consent_at = now(), sms_consent_source = 'practitioner' where id = any($1::uuid[])`,
      [[T.clientId, K.clientId, O.clientId]],
    );
    const unconsented = randomUUID();
    await adminQuery(`insert into public.clients (id, studio_id, name, phone) values ($1, $2, 'No consent', '+14165550198')`, [unconsented, N.studioId]);
    noConsent = await insertAt(N, NOW + 2 * HOUR + 6 * 60_000, unconsented);
    const shortPhone = randomUUID();
    await adminQuery(
      `insert into public.clients (id, studio_id, name, phone, sms_consent_at, sms_consent_source) values ($1, $2, 'Short phone', '12', now(), 'practitioner')`,
      [shortPhone, P.studioId],
    );
    badPhone = await insertAt(P, NOW + 2 * HOUR + 7 * 60_000, shortPhone);
    rows = {
      torontoDue: await insertAt(T, NOW + 2 * HOUR + 60_000),
      kolkataDue: await insertAt(K, NOW + 2 * HOUR + 2 * 60_000),
      torontoWaiting: await insertAt(T, NOW + 4 * HOUR + 3 * 60_000),
      kolkataWaiting: await insertAt(K, NOW + 4 * HOUR + 4 * 60_000),
    };
    const due = (tz: string) => dueStartRanges("2h", tz, NOW, Date.parse(window.startIso), Date.parse(window.endIso))!;
    scopes = [{ studioIds: [T.studioId, N.studioId, P.studioId], ranges: due("America/Toronto") }, { studioIds: [K.studioId], ranges: due("Asia/Kolkata") }];
  });
  const mine = (data: Array<{ id: string }> | null) => (data ?? []).map((r) => r.id).filter((id) => Object.values(rows).includes(id));
  const sms = (opts: Partial<Parameters<typeof buildReminderCandidateQuery>[1]> = {}) => run({
    ...window, notSentColumn: "sms_reminder_2h_sent_at", attemptsColumn: "sms_reminder_2h_send_attempts", dueScopes: scopes, ...opts,
  });
  it("the seed is what the test claims: two rows due now in their own zones, two waiting", async () => {
    const decide = (tz: string, off: number) => decideReminderSend("2h", NOW + off, tz, NOW).action;
    expect([decide("America/Toronto", 2 * HOUR + 60_000), decide("Asia/Kolkata", 2 * HOUR + 2 * 60_000)]).toEqual(["send", "send"]);
    expect([decide("America/Toronto", 4 * HOUR + 3 * 60_000), decide("Asia/Kolkata", 4 * HOUR + 4 * 60_000)]).not.toContain("send");
    const { data, error } = await sms({ dueScopes: undefined });
    expect(error).toBeNull();
    expect(mine(data).sort()).toEqual(Object.values(rows).sort());
    expect((data ?? []).map((r) => r.id)).toContain(outOfScope);
  });
  it("returns the due rows from both zones and excludes the waiting rows", async () => {
    const { data, error } = await sms();
    expect(error).toBeNull();
    expect(mine(data).sort()).toEqual([rows.torontoDue, rows.kolkataDue].sort());
  });
  it("Codex P2: a studio outside every scope is excluded even when its row starts inside another studio's due range", async () => {
    expect(decideReminderSend("2h", NOW + 2 * HOUR + 5 * 60_000, "America/Toronto", NOW).action).toBe("send");
    const { data, error } = await sms();
    expect(error).toBeNull();
    expect((data ?? []).map((r) => r.id)).not.toContain(outOfScope);
  });
  it("the SMS pre-filter excludes, on the real chain, an in-scope due row whose client never agreed to texts", async () => {
    const { data, error } = await sms();
    expect(error).toBeNull();
    expect((data ?? []).map((r) => r.id)).not.toContain(noConsent);
    const unfiltered = await sms({ dueScopes: undefined });
    expect((unfiltered.data ?? []).map((r) => r.id)).toContain(noConsent);
  });
  it("Codex 4899611941: the SMS pre-filter's phone pattern runs on the real chain: an in-scope due row whose phone is \"12\" is excluded, a formatted valid phone is kept", async () => {
    const { data, error } = await sms();
    expect(error).toBeNull();
    const ids = (data ?? []).map((r) => r.id);
    expect(ids).not.toContain(badPhone);
    expect(ids).toContain(rows.torontoDue);
    const unfiltered = await sms({ dueScopes: undefined });
    expect((unfiltered.data ?? []).map((r) => r.id)).toContain(badPhone);
  });
  it("pages with the cursor inside a range, and returns nothing once the cursor is past the last range", async () => {
    const first = await sms({ limit: 1 });
    expect(first.error).toBeNull();
    const ordered = (await sms()).data!.map((r) => r as { id: string; starts_at: string });
    const firstRow = first.data![0] as { id: string; starts_at: string };
    expect(firstRow.id).toBe(ordered[0].id);
    const next = await sms({ after: { startsAt: firstRow.starts_at, id: firstRow.id } });
    expect(next.error).toBeNull();
    expect((next.data ?? []).map((r) => r.id)).toEqual(ordered.slice(1).map((r) => r.id));
    const last = ordered.at(-1)!;
    const done = await sms({ after: { startsAt: last.starts_at, id: last.id } });
    expect(done.error).toBeNull();
    expect(mine(done.data)).toEqual([]);
  });
});

it("HON-252 excludes 200 malformed destinations before the page limit and rereads a corrected number without touching email", async () => {
  const group = await seedStudio("rem-malformed");
  await adminQuery("update public.studios set buffer_minutes=0 where id=$1", [group.studioId]);
  const block = await adminQuery(
    `with entries as (
       insert into public.clients(id,studio_id,name,phone,sms_consent_at,sms_consent_source)
       select gen_random_uuid(), $1, 'Synthetic reminder '||n, case when n=200 then '+1 (604) 555-0199'
          when n%2=0 then '12345678' else '+16041550199' end, now(), 'practitioner'
       from generate_series(0,200) n returning id, name
     ), slots as (
       select id, $3::timestamptz+interval '5 minutes'*split_part(name,' ',3)::int as t from entries
     )
     insert into public.appointments
       (id, studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status)
     select gen_random_uuid(),$1,$2,id,t,t+interval '5 minutes',5,0,t+interval '5 minutes','confirmed' from slots
     returning id,client_id,starts_at`,
    [group.studioId,group.practitionerId,WINDOW.startIso],
  );
  expect(block.rows).toHaveLength(201);
  const ordered = block.rows.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  const read = () => run({
    notSentColumn: "sms_reminder_2h_sent_at", attemptsColumn: "sms_reminder_2h_send_attempts", limit: 1,
    dueScopes: [{ studioIds: [group.studioId], ranges: [{ fromMs: Date.parse(WINDOW.startIso), untilMs: Date.parse(WINDOW.endIso) }] }],
  });
  const first = await read();
  expect(first.error).toBeNull();
  expect(first.data?.map((row) => row.id)).toEqual([ordered[200].id]);
  const email = await run({ limit: 1 }).eq("studio_id", group.studioId);
  expect(email.error).toBeNull();
  expect(email.data?.map((row) => row.id)).toEqual([ordered[0].id]);
  const before = await adminQuery(
    "select sms_consent_at::text, sms_consent_source from public.clients where id=$1",
    [ordered[0].client_id],
  );
  const corrected = await adminQuery(
    `update public.clients set phone='+1 (416) 555-0198' where id=$1 returning sms_consent_at::text, sms_consent_source`,
    [ordered[0].client_id],
  );
  expect(corrected.rows).toHaveLength(1);
  expect(corrected.rows).toEqual(before.rows);
  const retry = await read();
  expect(retry.error).toBeNull();
  expect(retry.data?.map((row) => row.id)).toEqual([ordered[0].id]);
  const untouched = await adminQuery(
    "select count(*)::int n from public.appointments where studio_id=$1 and sms_reminder_2h_send_attempts=0 and sms_reminder_2h_sent_at is null and reminder_24h_send_attempts=0",
    [group.studioId],
  );
  expect(untouched.rows[0].n).toBe(201);
});
