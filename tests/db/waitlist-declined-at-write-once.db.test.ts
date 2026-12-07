import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type UserQuery } from "./helpers/harness";

// ===========================================================================
// 0439 (HON-170) -- an invitation's declined_at is WRITE-ONCE, for every role.
//
// Set from NULL once (by a decline command); never changed or cleared after,
// whether by the table owner (adminQuery) or by service_role.
//
// WITHOUT 0439 the four "refused" cases are RED: 0200's guard leaves declined_at
// out of its write-once arm, so each rewrite succeeds. The other cases are green
// either way; they pin what the guard must still allow.
// ===========================================================================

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
 * would fail at the privilege layer before and after 0439 and prove nothing.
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

describe("0439 declined_at is write-once", () => {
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
});
