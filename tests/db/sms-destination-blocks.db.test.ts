// 0449 — SMS destination blocks (HON-214), against a real database.
//
// What these cases pin:
//   * a block is written only for a ledger row that already records Twilio 30034 as undelivered or failed;
//   * it blocks exactly the sender and destination noted on that row at send time, not the subject's current number;
//   * deleting a client, or deleting or removing a waitlist entry, erases the blocks and notes for its number unless another
//     client or live entry of the studio still holds it;
//   * a block is scoped to studio, sender and destination, and any spelling of the same number is the same destination;
//   * no phone number is stored, and no consent or opt-out field changes;
//   * only service_role may run the commands, and no API role can touch the table.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { adminQuery, adminTx, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
  (await adminQuery(text, params)).rows as T[];

const sid = () => `SM${randomUUID().replace(/-/g, "")}`;
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

const SENDER = "+15550001111";
const OTHER_SENDER = `MG${"b".repeat(32)}`;
const US = "+15555550123";
const CA = "+16045550199";

let A: SeededStudio;
let B: SeededStudio;

beforeAll(async () => {
  A = await seedStudio("sms-block-a");
  B = await seedStudio("sms-block-b");
});
afterAll(async () => {
  await closePool();
});

let slot = 0;
async function seedAppointment(s: SeededStudio, phone: string): Promise<string> {
  await q(`update public.clients set phone = $2 where id = $1`, [s.clientId, phone]);
  const hoursOut = 30 + slot++ * 2;
  const r = await q<{ id: string }>(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, starts_at, ends_at,
        duration_minutes, status, cancellation_token_hash)
     values (gen_random_uuid(), $1, $2, $3,
             now() + ($4::text || ' hours')::interval,
             now() + ($4::text || ' hours')::interval + interval '45 minutes',
             45, 'confirmed', $5)
     returning id`,
    [s.studioId, s.practitionerId, s.clientId, String(hoursOut), hash64()],
  );
  return r[0]!.id;
}

const note = async (messageId: string, phone: string, sender = SENDER) =>
  (await q<{ n: boolean }>(`select public.note_sms_send_destination($1,$2,$3) as n`, [messageId, sender, phone]))[0]!.n;

async function sentAppointmentText(
  s: SeededStudio,
  phone: string,
  sender = SENDER,
): Promise<{ messageId: string; sid: string }> {
  const appt = await seedAppointment(s, phone);
  const [row] = await q<{ id: string }>(`select public.begin_appointment_sms_message($1,$2,'appointment_reminder_24h') as id`, [
    s.studioId,
    appt,
  ]);
  expect(await note(row!.id, phone, sender)).toBe(true);
  const messageSid = sid();
  await q(`select public.settle_sms_message($1,'accepted',$2,null,null)`, [row!.id, messageSid]);
  return { messageId: row!.id, sid: messageSid };
}

async function report(messageId: string, messageSid: string, status: string, code: number | null) {
  await q(`select * from public.record_sms_delivery_status($1,$2,$3,$4)`, [messageId, messageSid, status, code]);
}

const block = async (messageId: string | null) =>
  (await q<{ r: string }>(`select public.record_sms_destination_block($1) as r`, [messageId]))[0]!.r;

const blocked = async (s: SeededStudio, destination: string, sender = SENDER) =>
  (await q<{ b: boolean }>(`select public.sms_destination_blocked($1,$2,$3) as b`, [s.studioId, sender, destination]))[0]!.b;

describe("a 30034 blocks that destination for that studio and sender", () => {
  it("blocks after 30034 undelivered; every spelling of the number reads as blocked", async () => {
    const t = await sentAppointmentText(A, US);
    await report(t.messageId, t.sid, "undelivered", 30034);
    expect(await block(t.messageId)).toBe("blocked");
    expect(await blocked(A, US)).toBe(true);
    expect(await blocked(A, "(555) 555-0123")).toBe(true);
    expect(await blocked(A, "1 555 555 0123")).toBe(true);
  });

  it("is scoped: a Canadian destination, another sender and another studio are not blocked", async () => {
    expect(await blocked(A, CA)).toBe(false);
    expect(await blocked(A, US, OTHER_SENDER)).toBe(false);
    expect(await blocked(B, US)).toBe(false);
  });

  it("is idempotent: a retried callback adds no occurrence; a second 30034 adds one", async () => {
    const t = await sentAppointmentText(A, US);
    await report(t.messageId, t.sid, "undelivered", 30034);
    const before = await q<{ occurrences: number }>(
      `select occurrences from public.sms_destination_blocks where studio_id = $1 and sender_key = $2`,
      [A.studioId, SENDER],
    );
    expect(await block(t.messageId)).toBe("blocked");
    expect(await block(t.messageId)).toBe("blocked");
    const after = await q<{ occurrences: number; n: number }>(
      `select occurrences, count(*) over () as n from public.sms_destination_blocks where studio_id = $1 and sender_key = $2`,
      [A.studioId, SENDER],
    );
    expect(after).toHaveLength(1);
    expect(after[0]!.occurrences).toBe(before[0]!.occurrences + 1);
  });

  it("refuses rows that are not a 30034 failure", async () => {
    const other = await sentAppointmentText(B, US);
    await report(other.messageId, other.sid, "undelivered", 30003);
    expect(await block(other.messageId)).toBe("not_blocking");
    const ok = await sentAppointmentText(B, US);
    await report(ok.messageId, ok.sid, "delivered", null);
    expect(await block(ok.messageId)).toBe("not_blocking");
    const pending = await sentAppointmentText(B, US);
    expect(await block(pending.messageId)).toBe("not_blocking");
    expect(await blocked(B, US)).toBe(false);
    expect(await block(randomUUID())).toBe("unknown_message");
    expect(await block(null)).toBe("invalid_input");
  });

  it("blocks the number and sender noted at send time, even when the client's phone changed before the callback", async () => {
    const OLD = "+15555550144";
    const NEW = "+15555550155";
    const t = await sentAppointmentText(B, OLD, OTHER_SENDER);
    await q(`update public.clients set phone = $2 where id = $1`, [B.clientId, NEW]);
    await report(t.messageId, t.sid, "undelivered", 30034);
    expect(await block(t.messageId)).toBe("blocked");
    expect(await blocked(B, OLD, OTHER_SENDER)).toBe(true);
    expect(await blocked(B, NEW, OTHER_SENDER)).toBe(false);
    expect(await blocked(B, OLD, SENDER)).toBe(false);
  });

  it("a client who changes number after a block: the new number is not blocked, and the old block stays (no clearing)", async () => {
    const OLD = "+15555550177";
    const NEW = "+15555550188";
    const t = await sentAppointmentText(A, OLD);
    await report(t.messageId, t.sid, "undelivered", 30034);
    expect(await block(t.messageId)).toBe("blocked");
    await q(`update public.clients set phone = $2 where id = $1`, [A.clientId, NEW]);
    expect(await blocked(A, NEW)).toBe(false);
    expect(await blocked(A, OLD)).toBe(true);
    const next = await sentAppointmentText(A, NEW);
    await report(next.messageId, next.sid, "delivered", null);
    expect(await block(next.messageId)).toBe("not_blocking");
    expect(await blocked(A, NEW)).toBe(false);
  });

  it("a row with no send note writes no block, and the first note wins", async () => {
    const appt = await seedAppointment(B, "+15555550166");
    const [row] = await q<{ id: string }>(`select public.begin_appointment_sms_message($1,$2,'appointment_reminder_2h') as id`, [
      B.studioId,
      appt,
    ]);
    const messageSid = sid();
    await q(`select public.settle_sms_message($1,'accepted',$2,null,null)`, [row!.id, messageSid]);
    await report(row!.id, messageSid, "undelivered", 30034);
    expect(await block(row!.id)).toBe("no_destination");
    expect(await note(row!.id, "+15555550166")).toBe(true);
    expect(await note(row!.id, "+15555550177")).toBe(true);
    expect(await block(row!.id)).toBe("blocked");
    expect(await blocked(B, "+15555550166")).toBe(true);
    expect(await blocked(B, "+15555550177")).toBe(false);
    expect(await note(randomUUID(), "+15555550166")).toBe(false);
    expect(await note(row!.id, "not a number")).toBe(false);
  });

  it("a waitlist join acknowledgement blocks the entry's own number", async () => {
    const entryId = randomUUID();
    await q(
      `insert into public.new_client_waitlist_entries
         (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance)
       values ($1, $2, 'Prospect', $3, $4, 'waiting', 'public_booking', now(), 'form')`,
      [entryId, B.studioId, `p-${entryId.slice(0, 8)}@harness.local`, "+15555550188"],
    );
    const messageSid = sid();
    const [row] = await q<{ id: string }>(
      `insert into public.sms_outbound_messages
         (studio_id, purpose, waitlist_entry_id, status, provider_message_sid, provider_error_code, settled_at)
       values ($1, 'waitlist_join_acknowledgement', $2, 'undelivered', $3, 30034, now())
       returning id`,
      [B.studioId, entryId, messageSid],
    );
    expect(await note(row!.id, "+15555550188")).toBe(true);
    expect(await block(row!.id)).toBe("blocked");
    expect(await blocked(B, "+15555550188")).toBe(true);
  });
});

describe("retention: a deleted or removed person takes their blocks and notes with them", () => {
  let C: SeededStudio;
  beforeAll(async () => {
    C = await seedStudio("sms-block-c");
  });
  const rowsFor = async (s: SeededStudio) =>
    (
      await q<{ blocks: number; notes: number }>(
        `select (select count(*)::int from public.sms_destination_blocks where studio_id = $1) as blocks,
                (select count(*)::int from public.sms_send_destinations where studio_id = $1) as notes`,
        [s.studioId],
      )
    )[0]!;

  it("deleting a client erases the block only once no other client of the studio holds the number", async () => {
    const P = "+15555550211";
    const t = await sentAppointmentText(C, P);
    await report(t.messageId, t.sid, "undelivered", 30034);
    expect(await block(t.messageId)).toBe("blocked");
    await q(`update public.clients set phone = '+15555550299' where id = $1`, [C.clientId]);
    const x = randomUUID();
    const y = randomUUID();
    await q(`insert into public.clients (id, studio_id, name, phone) values ($1, $3, 'X', $4), ($2, $3, 'Y', $4)`, [x, y, C.studioId, "(555) 555-0211"]);
    await q(`delete from public.clients where id = $1`, [x]);
    expect(await blocked(C, P)).toBe(true);
    await q(`delete from public.clients where id = $1`, [y]);
    expect(await blocked(C, P)).toBe(false);
    expect(await rowsFor(C)).toEqual({ blocks: 0, notes: 0 });
  });

  it("removing a waitlist entry erases the block and note for its number", async () => {
    const Q = "+15555550222";
    const entryId = randomUUID();
    await q(
      `insert into public.new_client_waitlist_entries
         (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance)
       values ($1, $2, 'Prospect', $3, $4, 'waiting', 'public_booking', now(), 'form')`,
      [entryId, C.studioId, `p-${entryId.slice(0, 8)}@harness.local`, Q],
    );
    const [row] = await q<{ id: string }>(
      `insert into public.sms_outbound_messages
         (studio_id, purpose, waitlist_entry_id, status, provider_message_sid, provider_error_code, settled_at)
       values ($1, 'waitlist_join_acknowledgement', $2, 'undelivered', $3, 30034, now())
       returning id`,
      [C.studioId, entryId, sid()],
    );
    expect(await note(row!.id, Q)).toBe(true);
    expect(await block(row!.id)).toBe("blocked");
    await q(
      `update public.new_client_waitlist_entries
          set status = 'removed', removed_at = now(), removed_by_practitioner_id = $2
        where id = $1`,
      [entryId, C.practitionerId],
    );
    expect(await blocked(C, Q)).toBe(false);
    expect(await rowsFor(C)).toEqual({ blocks: 0, notes: 0 });
  });

  it("two people with one number in different spellings: the note stays with the first and goes with the second", async () => {
    const person = {
      client: async (phone: string) => {
        const id = randomUUID();
        await q("insert into public.clients (id, studio_id, name, phone) values ($1, $2, 'One of two', $3)", [id, C.studioId, phone]);
        return () => q("delete from public.clients where id = $1", [id]);
      },
      entry: async (phone: string) => {
        const id = randomUUID();
        await q(
          `insert into public.new_client_waitlist_entries (id, studio_id, name, email, phone, status, source, joined_at, joined_at_provenance)
           values ($1, $2, 'One of two', $3, $4, 'waiting', 'public_booking', now(), 'form')`,
          [id, C.studioId, `two-${id.slice(0, 8)}@harness.local`, phone],
        );
        return () =>
          q("update public.new_client_waitlist_entries set status = 'removed', removed_at = now(), removed_by_practitioner_id = $2 where id = $1", [id, C.practitionerId]);
      },
    };
    const orders = [["client", "client"], ["client", "entry"], ["entry", "client"], ["entry", "entry"]] as const;
    for (const [n, [first, second]] of orders.entries()) {
      for (const swapped of [false, true]) {
        const tail = `02${n}${swapped ? 1 : 0}`;
        const spellings = [`+1555556${tail}`, `(555) 556-${tail}`];
        if (swapped) spellings.reverse();
        const leaveFirst = await person[first](spellings[0]!);
        const leaveSecond = await person[second](spellings[1]!);
        await adminTx(async (query) => {
          await query("set local session_replication_role = replica");
          await query(
            "insert into public.sms_send_destinations (message_id, studio_id, sender_key, destination_digest) values (gen_random_uuid(), $1, $2, public.sms_destination_digest($3))",
            [C.studioId, SENDER, `1 555 556 ${tail}`],
          );
        });
        const label = `${first} then ${second}, ${spellings[0]}`;
        await leaveFirst();
        expect((await rowsFor(C)).notes, label).toBe(1);
        await leaveSecond();
        expect((await rowsFor(C)).notes, label).toBe(0);
      }
    }
  });

  it("stays quick in a large studio, for a deleted client and for a person removed from the waitlist", () =>
    adminTx(async (query) => {
      const phones = "'+1555556' || lpad(n::text, 4, '0')";
      await query("set local session_replication_role = replica");
      await query(`insert into public.clients (studio_id, name, phone) select $1, 'Large ' || n, ${phones} from generate_series(1, 3000) n`, [C.studioId]);
      await query(
        `insert into public.new_client_waitlist_entries (studio_id, name, email, phone, status, source, joined_at, joined_at_provenance)
         select $1, 'Large ' || n, 'large-' || n || '@harness.local', '+1555557' || lpad(n::text, 4, '0'), 'waiting', 'public_booking', now(), 'form' from generate_series(1, 3000) n`,
        [C.studioId],
      );
      for (const phone of ["+15555560001", "+15555570001"]) {
        await query(
          "insert into public.sms_send_destinations (message_id, studio_id, sender_key, destination_digest) values (gen_random_uuid(), $1, $2, public.sms_destination_digest($3))",
          [C.studioId, SENDER, phone],
        );
      }
      await query("set local session_replication_role = origin");
      await query("set local statement_timeout = '2s'");
      const left = async () => (await query("select count(*)::int as n from public.sms_send_destinations where studio_id = $1", [C.studioId])).rows[0].n as number;
      expect(await left()).toBe(2);
      await query("delete from public.clients where studio_id = $1 and phone = '+15555560001'", [C.studioId]);
      expect(await left()).toBe(1);
      await query(
        `update public.new_client_waitlist_entries set status = 'removed', removed_at = now(), removed_by_practitioner_id = $2
          where studio_id = $1 and phone = '+15555570001'`,
        [C.studioId, C.practitionerId],
      );
      expect(await left()).toBe(0);
      throw new Error("undo");
    }).catch((error: Error) => {
      if (error.message !== "undo") throw error;
    }), 60_000);

  it("another studio's block for the same number is untouched", async () => {
    expect(await blocked(A, US)).toBe(true);
  });
});

describe("a block is not consent and holds no number", () => {
  it("stores only a digest, and leaves the client's consent and opt-out unchanged", async () => {
    const [client] = await q<{ sms_consent_at: string | null; sms_opted_out_at: string | null }>(
      `select sms_consent_at, sms_opted_out_at from public.clients where id = $1`,
      [A.clientId],
    );
    const t = await sentAppointmentText(A, US);
    await report(t.messageId, t.sid, "failed", 30034);
    expect(await block(t.messageId)).toBe("blocked");
    const rows = await q<Record<string, unknown>>(`select * from public.sms_destination_blocks where studio_id = $1`, [A.studioId]);
    const text = JSON.stringify(rows);
    expect(text).not.toContain("5555550123");
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(String(r.destination_digest)))).toBe(true);
    const [after] = await q(`select sms_consent_at, sms_opted_out_at from public.clients where id = $1`, [A.clientId]);
    expect(after).toEqual(client);
  });
});

describe("privileges", () => {
  it.each(["anon", "authenticated"] as const)("%s can run no command and read neither table", async (role) => {
    for (const sql of [
      `select public.sms_destination_blocked('${A.studioId}', '${SENDER}', '${US}')`,
      `select public.note_sms_send_destination('${randomUUID()}', '${SENDER}', '${US}')`,
      `select public.record_sms_destination_block('${randomUUID()}')`,
      `select public.sms_destination_digest('${US}')`,
      `select public.sms_destination_erase_for_number('${A.studioId}', '${US}')`,
      `select 1 from public.sms_destination_blocks limit 1`,
      `select 1 from public.sms_send_destinations limit 1`,
    ]) {
      await expect(asRole(role, (query) => query(sql))).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("service_role runs the three commands but cannot read the tables or call the helpers directly", async () => {
    const r = await asRole("service_role", (query) =>
      query(
        `select public.sms_destination_blocked($1, $2, $3) as b,
                public.note_sms_send_destination($4, $2, $3) as n,
                public.record_sms_destination_block($4) as r`,
        [A.studioId, SENDER, US, randomUUID()],
      ),
    );
    expect(r.rows[0]).toEqual({ b: true, n: false, r: "unknown_message" });
    for (const sql of [
      `select 1 from public.sms_destination_blocks limit 1`,
      `select 1 from public.sms_send_destinations limit 1`,
      `select public.sms_destination_digest('${US}')`,
      `select public.sms_destination_erase_for_number('${A.studioId}', '${US}')`,
    ]) {
      await expect(asRole("service_role", (query) => query(sql))).rejects.toMatchObject({ code: "42501" });
    }
  });
});

describe("the erase path's index", () => {
  it("indexes blocks by studio then digest, the columns the erase path matches without a sender", async () => {
    const r = await q<{ cols: string }>(
      `select pg_catalog.string_agg(a.attname, ',' order by k.ord) as cols
         from pg_catalog.pg_index i
         join pg_catalog.pg_class c on c.oid = i.indexrelid
         cross join lateral unnest(i.indkey) with ordinality as k(attnum, ord)
         join pg_catalog.pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
        where c.relname = 'sms_destination_blocks_studio_digest_idx'
        group by c.oid`,
    );
    expect(r[0]?.cols).toBe("studio_id,destination_digest");
  });
});

describe("the rollback reports the block counts and refuses until they are confirmed", () => {
  const body = readFileSync(join(process.cwd(), "supabase/rollbacks/0449_sms_destination_blocks.down.sql"), "utf8")
    .replace(/^begin;\s*$/m, "")
    .replace(/^commit;\s*$/m, "");
  const ROLLED_BACK = new Error("rolled back on purpose");
  const runDown = (confirm: string | null) =>
    adminTx(async (tx) => {
      if (confirm !== null) await tx("select pg_catalog.set_config('hone.confirm_0449_block_count', $1, true)", [confirm]);
      await tx(body);
      const left = (await tx("select pg_catalog.to_regclass('public.sms_destination_blocks') is null as gone")).rows[0] as { gone: boolean };
      expect(left.gone).toBe(true);
      throw ROLLED_BACK;
    });
  const total = async () => (await q<{ n: string }>(`select count(*)::text as n from public.sms_destination_blocks`))[0]!.n;

  it("refuses with 55000 while blocks exist and no count is confirmed, or the wrong count is", async () => {
    await q(
      `insert into public.sms_destination_blocks (studio_id, sender_key, destination_digest) values ($1, $2, $3)`,
      [A.studioId, SENDER, hash64()],
    );
    await expect(runDown(null)).rejects.toMatchObject({ code: "55000" });
    await expect(runDown(String(Number(await total()) + 1))).rejects.toMatchObject({ code: "55000" });
    expect(await total()).not.toBe("0");
  });

  it("drops the tables once the exact count is confirmed (run in a transaction that is then rolled back)", async () => {
    await expect(runDown(await total())).rejects.toBe(ROLLED_BACK);
    const still = await q<{ there: boolean }>(`select pg_catalog.to_regclass('public.sms_destination_blocks') is not null as there`);
    expect(still[0]!.there).toBe(true);
  });
});
