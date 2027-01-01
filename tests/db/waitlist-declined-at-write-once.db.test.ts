import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedStudio, type UserQuery } from "./helpers/harness";


afterAll(async () => {
  await closePool();
});

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
  (await adminQuery(text, params)).rows as T[];

const REFUSED = {
  code: "23514",
  message: "new_client_waitlist_invitations: a decline is recorded once and cannot be changed or cleared",
};

async function seed(label: string) {
  const s = await seedStudio(`dwo-${label}`);
  const svc = await q<{ id: string }>(
    `insert into public.services (studio_id,name,default_duration_minutes,active,modality)
     values ($1,'Consultation',30,true,'consultation') returning id`,
    [s.studioId],
  );
  await q(`update auth.users set email_confirmed_at = now() where id = $1`, [s.userId]);
  await q(`select * from public.open_new_client_waitlist_admission_round($1,$2,20)`, [s.studioId, s.userId]);
  return { studioId: s.studioId, userId: s.userId, serviceId: svc[0].id };
}
type F = Awaited<ReturnType<typeof seed>>;

/** A live, proved invitation: its entry id, invitation id, raw token and raw capability. */
async function invited(f: F, label: string) {
  const e = await q(`select * from public.create_practitioner_waitlist_entry($1,$2,$3,$4,null,null)`, [
    f.studioId, f.userId, `Prospect ${label}`, `dwo-${label}-${f.studioId.slice(0, 8)}@example.com`,
  ]);
  expect(e[0].result).toBe("created");
  const from = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const to = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const a = await q(`select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,null,72,5)`, [
    f.studioId, f.userId, e[0].entry_id, f.serviceId, from, to,
  ]);
  expect(a[0].result).toBe("admitted");
  const b = await q(`select * from public.begin_waitlist_invitation_proof($1,20)`, [a[0].raw_token]);
  const c = await q(`select * from public.complete_waitlist_invitation_proof($1,$2)`, [a[0].raw_token, b[0].raw_challenge]);
  const inv = await q<{ id: string }>(`select id from public.new_client_waitlist_invitations where entry_id = $1`, [e[0].entry_id]);
  expect(inv).toHaveLength(1);
  return { entryId: e[0].entry_id as string, invId: inv[0].id, token: a[0].raw_token as string, cap: c[0].raw_capability as string };
}
type Inv = Awaited<ReturnType<typeof invited>>;

const decline = (t: Inv) =>
  q(`select * from public.decline_waitlist_invitation_with_answers($1,$2,$3,$4)`, [
    t.token, t.cap, "The offered times do not suit", "Weekday mornings",
  ]);

/** declined_at at full microsecond precision, as text, so a sub-millisecond rewrite cannot hide. */
const declinedAt = async (invId: string): Promise<string | null> =>
  (await q<{ d: string | null }>(`select declined_at::text as d from public.new_client_waitlist_invitations where id = $1`, [invId]))[0].d;

/** A declined invitation, declined by the real command, with its recorded instant. */
async function declinedInvitation(label: string) {
  const f = await seed(label);
  const t = await invited(f, label);
  expect((await decline(t))[0].result).toBe("declined");
  const at = await declinedAt(t.invId);
  expect(at).not.toBeNull();
  return { f, t, at: at as string };
}

/**
 * Run `fn` as service_role WITH table-level SELECT and UPDATE granted, inside one
 * transaction that is always rolled back (asRole). service_role holds no
 * privilege on this table as deployed (0188), so without the grant every write
 * would fail at the privilege layer before and after 0750 and prove nothing.
 * The grant is rolled back with the transaction; DB files run serially.
 */
const asGrantedServiceRole = (fn: (sql: UserQuery) => Promise<unknown>) =>
  asRole("service_role", async (sql) => {
    await sql("reset role");
    await sql("grant select, update on public.new_client_waitlist_invitations to service_role");
    await sql("set local role service_role");
    expect((await sql("select current_user as u")).rows[0].u).toBe("service_role");
    return fn(sql);
  });

describe("0750 declined_at is write-once", () => {
  it("ALLOWED: setting declined_at from NULL succeeds", async () => {
    const f = await seed("null");
    const t = await invited(f, "null");
    expect(await declinedAt(t.invId)).toBeNull();
    const r = await adminQuery(`update public.new_client_waitlist_invitations set declined_at = clock_timestamp() where id = $1`, [t.invId]);
    expect(r.rowCount).toBe(1);
    expect(await declinedAt(t.invId)).not.toBeNull();
  });

  it("ALLOWED: an UPDATE that leaves a set declined_at unchanged succeeds", async () => {
    const { t, at } = await declinedInvitation("same");
    const r = await adminQuery(`update public.new_client_waitlist_invitations set declined_at = declined_at where id = $1`, [t.invId]);
    expect(r.rowCount).toBe(1);
    expect(await declinedAt(t.invId)).toBe(at);
  });

  it("ALLOWED: the decline command works end to end, and a repeat writes nothing", async () => {
    const { t, at } = await declinedInvitation("cmd");
    const entry = await q(`select status from public.new_client_waitlist_entries where id = $1`, [t.entryId]);
    expect(entry[0].status).toBe("waiting");
    const again = await decline(t);
    expect(again[0]).toMatchObject({ result: "already_declined", invitation_id: null });
    expect(await declinedAt(t.invId)).toBe(at);
  });

  it("REFUSED (owner): changing a set declined_at", async () => {
    const { t, at } = await declinedInvitation("chg");
    await expect(
      adminQuery(`update public.new_client_waitlist_invitations set declined_at = declined_at + interval '1 day' where id = $1`, [t.invId]),
    ).rejects.toMatchObject(REFUSED);
    expect(await declinedAt(t.invId)).toBe(at);
  });

  it("REFUSED (owner): clearing a set declined_at to NULL", async () => {
    const { t, at } = await declinedInvitation("clr");
    await expect(
      adminQuery(`update public.new_client_waitlist_invitations set declined_at = null where id = $1`, [t.invId]),
    ).rejects.toMatchObject(REFUSED);
    expect(await declinedAt(t.invId)).toBe(at);
  });

  it("service_role holds no UPDATE on the invitation table as deployed", async () => {
    const r = await q<{ ok: boolean }>(
      `select has_table_privilege('service_role','public.new_client_waitlist_invitations','UPDATE') as ok`,
    );
    expect(r[0].ok).toBe(false);
  });

  it("CONTROL: the granted service_role CAN set declined_at from NULL, so its refusals below are the guard, not privilege", async () => {
    const f = await seed("svc-ctl");
    const t = await invited(f, "svc-ctl");
    const rows = await asGrantedServiceRole(async (sql) =>
      (await sql(`update public.new_client_waitlist_invitations set declined_at = clock_timestamp() where id = $1`, [t.invId])).rowCount,
    );
    expect(rows).toBe(1);
    expect(await declinedAt(t.invId), "rolled back").toBeNull();
  });

  it("REFUSED (service_role): changing a set declined_at", async () => {
    const { t, at } = await declinedInvitation("svc-chg");
    await expect(
      asGrantedServiceRole((sql) =>
        sql(`update public.new_client_waitlist_invitations set declined_at = declined_at - interval '1 hour' where id = $1`, [t.invId]),
      ),
    ).rejects.toMatchObject(REFUSED);
    expect(await declinedAt(t.invId)).toBe(at);
  });

  it("REFUSED (service_role): clearing a set declined_at to NULL", async () => {
    const { t, at } = await declinedInvitation("svc-clr");
    await expect(
      asGrantedServiceRole((sql) =>
        sql(`update public.new_client_waitlist_invitations set declined_at = null where id = $1`, [t.invId]),
      ),
    ).rejects.toMatchObject(REFUSED);
    expect(await declinedAt(t.invId)).toBe(at);
  });

  it.each([
    ["decline_new_client_waitlist_invitation", (t: Inv) => q(`select result as r from public.decline_new_client_waitlist_invitation($1,$2)`, [t.token, t.cap]), "declined", "not_live"],
    ["decline_waitlist_invitation_times_unsuitable", (t: Inv) => q(`select public.decline_waitlist_invitation_times_unsuitable($1,$2,$3) as r`, [t.token, t.cap, "Evenings only"]), "returned_to_waiting", "not_live"],
    ["decline_waitlist_invitation_with_answers", (t: Inv) => decline(t).then((r) => [{ r: r[0].result }]), "declined", "already_declined"],
  ] as const)("the real command %s records a decline once, and a repeat leaves its time alone", async (_name, run, first, repeat) => {
    const f = await seed("real");
    const t = await invited(f, "real");
    expect((await run(t))[0].r).toBe(first);
    const at = await declinedAt(t.invId);
    expect(at).not.toBeNull();
    expect((await run(t))[0].r).toBe(repeat);
    expect(await declinedAt(t.invId)).toBe(at);
  });

  it("the declined person can be invited again, ask to leave and be removed, and the first decline time never moves", async () => {
    const { f, t, at } = await declinedInvitation("after");
    const fu = await q<{ id: string }>(`select id from public.waitlist_followups where entry_id = $1`, [t.entryId]);
    expect((await q(`select * from public.mark_waitlist_decline_handled($1,$2,$3)`, [f.studioId, f.userId, fu[0].id]))[0].result).toBe("handled");
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const again = await q(`select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,null,72,5)`, [f.studioId, f.userId, t.entryId, f.serviceId, day(1), day(29)]);
    expect(again[0].result).toBe("admitted");
    const replaced = await q(`select * from public.replace_waitlist_invitation($1,$2,$3,$4)`, [f.studioId, f.userId, t.entryId, again[0].invitation_id]);
    expect(replaced[0].result).toBe("replaced");
    const b = await q(`select * from public.begin_waitlist_invitation_proof($1,20)`, [replaced[0].raw_token]);
    const c = await q(`select * from public.complete_waitlist_invitation_proof($1,$2)`, [replaced[0].raw_token, b[0].raw_challenge]);
    expect((await q(`select * from public.request_waitlist_withdrawal($1,$2)`, [replaced[0].raw_token, c[0].raw_capability]))[0].result).toBe("recorded");
    expect((await q(`select public.remove_new_client_waitlist_entry($1,$2,$3) as r`, [f.studioId, t.entryId, f.userId]))[0].r).toBe("removed");
    expect(await declinedAt(t.invId)).toBe(at);
  });
});

describe("0750 down and up", () => {
  const sql = (dir: string, file: string) => readFileSync(join(__dirname, "..", "..", "supabase", dir, file), "utf8");
  const UP = sql("migrations", "0750_waitlist_declined_at_write_once.sql");
  const DOWN = sql("rollbacks", "0750_waitlist_declined_at_write_once.down.sql");
  const apply = (file: string) => adminTx((run) => run(file));
  const live = async () =>
    (await q<{ body: string; acl: string }>(
      `select md5(prosrc) as body, proacl::text as acl from pg_proc where oid = 'public.new_client_waitlist_invitations_append_only()'::regprocedure`,
    ))[0];

  it("each file refuses a body it does not expect, and up restores exactly what down took away", async () => {
    const { t, at } = await declinedInvitation("trip");
    const before = await live();
    await expect(apply(UP)).rejects.toMatchObject({ code: "23514", message: expect.stringContaining("is not the 0200 body") });
    expect(await live()).toEqual(before);
    try {
      await apply(DOWN);
      expect((await live()).body).not.toBe(before.body);
      const moved = await adminQuery(`update public.new_client_waitlist_invitations set declined_at = declined_at + interval '1 day' where id = $1`, [t.invId]);
      expect(moved.rowCount, "without 0750 the time can be rewritten").toBe(1);
      await expect(apply(DOWN)).rejects.toMatchObject({ code: "23514", message: expect.stringContaining("is not the 0750 body") });
    } finally {
      if ((await live()).body !== before.body) await apply(UP);
    }
    expect(await live()).toEqual(before);
    const now = await declinedAt(t.invId);
    expect(now).not.toBe(at);
    await expect(
      adminQuery(`update public.new_client_waitlist_invitations set declined_at = null where id = $1`, [t.invId]),
    ).rejects.toMatchObject(REFUSED);
  });
});
