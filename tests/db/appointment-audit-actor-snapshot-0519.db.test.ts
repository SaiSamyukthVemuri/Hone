import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { adminQuery, adminTx, asUser, closePool, enableFrontDesk } from "./helpers/harness";

// 0519 (HON-306): the staff name and role at the time on each new appointment
// audit row. Synthetic studio, staff and client only.

const ROLLBACK = readFileSync(
  path.resolve(__dirname, "../../supabase/rollbacks/0519_appointment_audit_actor_snapshot.down.sql"),
  "utf8",
);

type Fixture = {
  studioId: string;
  ownerUserId: string;
  ownerId: string;
  memberUserId: string;
  memberId: string;
  deskId: string;
  appointmentId: string;
};

async function seed(label: string): Promise<Fixture> {
  const studioId = randomUUID();
  const ownerUserId = randomUUID();
  const memberUserId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const deskId = randomUUID();
  const clientId = randomUUID();
  const tag = `s0519-${label}-${studioId.slice(0, 8)}`;
  await adminQuery("insert into auth.users (id, email) values ($1,$2), ($3,$4)",
    [ownerUserId, `${tag}-owner@harness.local`, memberUserId, `${tag}-member@harness.local`]);
  await adminQuery(
    `insert into public.studios (id, name, owner_email, timezone, buffer_minutes, slug, public_booking_horizon_months)
     values ($1,$2,$3,'UTC',0,$4,3)`,
    [studioId, `S0519 ${label}`, `${tag}-owner@harness.local`, tag]);
  await enableFrontDesk(studioId);
  await adminQuery(
    `insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active)
     values ($1,$2,$3,'Owner Then',$4,'owner',true), ($5,$2,$6,'Member Then',$7,'practitioner',true)`,
    [ownerId, studioId, ownerUserId, `${tag}-owner@harness.local`, memberId, memberUserId, `${tag}-member@harness.local`]);
  await adminQuery(
    "insert into public.studio_receptionists (id, studio_id, display_name, active) values ($1,$2,'Desk Then',true)",
    [deskId, studioId]);
  await adminQuery("insert into public.clients (id, studio_id, name, email) values ($1,$2,'Synthetic Client',$3)",
    [clientId, studioId, `${tag}-client@harness.local`]);
  const appt = await adminQuery(
    `insert into public.appointments (studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status)
     values ($1,$2,$3, now() + interval '30 days', now() + interval '30 days 1 hour', 60, 'confirmed') returning id`,
    [studioId, ownerId, clientId]);
  return { studioId, ownerUserId, ownerId, memberUserId, memberId, deskId, appointmentId: appt.rows[0].id as string };
}

async function writeAudit(appointmentId: string, actorType: string, actorId: string | null, extra: Record<string, unknown> = {}) {
  const r = await adminQuery(
    `insert into public.appointment_audit (appointment_id, actor_type, actor_id, action, details, actor_display_name, actor_role)
     values ($1,$2,$3,'moved','{}'::jsonb,$4,$5)
     returning id, actor_display_name, actor_role`,
    [appointmentId, actorType, actorId, extra.name ?? null, extra.role ?? null]);
  return r.rows[0] as { id: string; actor_display_name: string | null; actor_role: string | null };
}

afterAll(async () => {
  await closePool();
});

describe("0519 trigger fills the snapshot", () => {
  it("stores name and role for practitioner, owner and receptionist actors", async () => {
    const f = await seed("fill");
    expect(await writeAudit(f.appointmentId, "practitioner", f.memberId))
      .toMatchObject({ actor_display_name: "Member Then", actor_role: "practitioner" });
    expect(await writeAudit(f.appointmentId, "practitioner", f.ownerId))
      .toMatchObject({ actor_display_name: "Owner Then", actor_role: "owner" });
    expect(await writeAudit(f.appointmentId, "receptionist", f.deskId))
      .toMatchObject({ actor_display_name: "Desk Then", actor_role: "receptionist" });
  });

  it("leaves client and system rows null and ignores caller-supplied values", async () => {
    const f = await seed("null");
    expect(await writeAudit(f.appointmentId, "client", null, { name: "Forged", role: "owner" }))
      .toMatchObject({ actor_display_name: null, actor_role: null });
    expect(await writeAudit(f.appointmentId, "system", null, { name: "Forged", role: "owner" }))
      .toMatchObject({ actor_display_name: null, actor_role: null });
    expect(await writeAudit(f.appointmentId, "practitioner", f.memberId, { name: "Forged", role: "owner" }))
      .toMatchObject({ actor_display_name: "Member Then", actor_role: "practitioner" });
  });

  it("fills the snapshot through the real booking command", async () => {
    const f = await seed("command");
    const serviceId = randomUUID();
    await adminQuery(
      "insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active) values ($1,$2,'Consult',60,0,true)",
      [serviceId, f.studioId]);
    await adminQuery(
      `insert into public.studio_availability_default (studio_id, day_of_week, is_open, open_time, close_time, practitioner_id)
       select $1, g, true, '00:00', '23:59', null from generate_series(0,6) g`, [f.studioId]);
    const clientId = (await adminQuery("select client_id from public.appointments where id = $1", [f.appointmentId])).rows[0].client_id;
    const created = await adminQuery(
      `select * from public.create_internal_appointment_v2($1,$2,$3,$4,$5, date_trunc('day', now()) + interval '40 days 10 hours', $6, null, null, false)`,
      [f.studioId, f.ownerId, f.ownerId, clientId, serviceId, randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "")]);
    expect(created.rows[0].result).toBe("created");
    const row = await adminQuery(
      "select actor_display_name, actor_role from public.appointment_audit where appointment_id = $1 and action = 'created'",
      [created.rows[0].appointment_id]);
    expect(row.rows).toEqual([{ actor_display_name: "Owner Then", actor_role: "owner" }]);
  });

  it("a later rename or role change does not rewrite a stored row", async () => {
    const f = await seed("rename");
    const written = await writeAudit(f.appointmentId, "practitioner", f.memberId);
    await adminQuery("update public.practitioners set display_name = 'Member Now', role = 'owner' where id = $1", [f.memberId]);
    await adminQuery("update public.studio_receptionists set display_name = 'Desk Now' where id = $1", [f.deskId]);
    const after = await adminQuery("select actor_display_name, actor_role from public.appointment_audit where id = $1", [written.id]);
    expect(after.rows[0]).toEqual({ actor_display_name: "Member Then", actor_role: "practitioner" });
  });
});

describe("0519 privacy: stored names follow the existing permissions", () => {
  it("authenticated cannot select actor_display_name directly but still reads the old columns and the role", async () => {
    const f = await seed("cols");
    await writeAudit(f.appointmentId, "receptionist", f.deskId);
    await expect(asUser(f.memberUserId, (q) => q("select actor_display_name from public.appointment_audit where appointment_id = $1", [f.appointmentId])))
      .rejects.toThrow(/permission denied/i);
    await expect(asUser(f.ownerUserId, (q) => q("select * from public.appointment_audit where appointment_id = $1", [f.appointmentId])))
      .rejects.toThrow(/permission denied/i);
    const visible = await asUser(f.memberUserId, (q) => q(
      `select id, appointment_id, actor_type, actor_id, action, details, created_at, studio_id,
              actor_practitioner_id, actor_receptionist_id, actor_role
         from public.appointment_audit where appointment_id = $1`, [f.appointmentId]));
    expect(visible.rows).toHaveLength(1);
    expect(visible.rows[0].actor_role).toBe("receptionist");
  });

  it("a non-owner gets practitioner names but never a receptionist's; the owner gets both", async () => {
    const f = await seed("names");
    const desk = await writeAudit(f.appointmentId, "receptionist", f.deskId);
    const member = await writeAudit(f.appointmentId, "practitioner", f.memberId);
    const read = (userId: string) => asUser(userId, (q) => q(
      "select audit_id, actor_display_name from public.appointment_audit_actor_names($1, $2::uuid[]) order by actor_display_name",
      [f.studioId, [f.appointmentId]]));
    const asMember = await read(f.memberUserId);
    expect(asMember.rows).toEqual([{ audit_id: member.id, actor_display_name: "Member Then" }]);
    const deskUserId = randomUUID();
    await adminQuery("insert into auth.users (id, email) values ($1, $2)", [deskUserId, `s0519-desk-${deskUserId.slice(0, 8)}@harness.local`]);
    await adminQuery("update public.studio_receptionists set user_id = $2 where id = $1", [f.deskId, deskUserId]);
    expect((await read(deskUserId)).rows, "a signed-in receptionist is not a studio member and gets nothing").toEqual([]);
    const asOwner = await read(f.ownerUserId);
    expect(asOwner.rows).toEqual([
      { audit_id: desk.id, actor_display_name: "Desk Then" },
      { audit_id: member.id, actor_display_name: "Member Then" },
    ]);
  });

  it("another studio's member gets nothing", async () => {
    const f = await seed("tenant");
    const other = await seed("tenant-other");
    await writeAudit(f.appointmentId, "practitioner", f.memberId);
    const r = await asUser(other.ownerUserId, (q) => q(
      "select * from public.appointment_audit_actor_names($1, $2::uuid[])", [f.studioId, [f.appointmentId]]));
    expect(r.rows).toEqual([]);
  });

  it("the reader is callable by authenticated only", async () => {
    const r = await adminQuery(
      `select r.rolname, has_function_privilege(r.rolname, 'public.appointment_audit_actor_names(uuid, uuid[])', 'execute') as can
         from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role') order by r.rolname`);
    expect(r.rows).toEqual([
      { rolname: "anon", can: false },
      { rolname: "authenticated", can: true },
      { rolname: "service_role", can: false },
    ]);
  });
});

describe("0519 rollback", () => {
  it("the down file restores the earlier state", async () => {
    const body = ROLLBACK.replace(/^\s*(begin|commit);\s*$/gim, "");
    const sentinel = new Error("roll back the rollback probe");
    const seen: Record<string, unknown> = {};
    await expect(adminTx(async (q) => {
      await q(body);
      const cols = await q(
        `select column_name from information_schema.columns
          where table_schema = 'public' and table_name = 'appointment_audit' and column_name in ('actor_display_name', 'actor_role')`);
      seen.columns = cols.rows.length;
      seen.reader = (await q("select to_regprocedure('public.appointment_audit_actor_names(uuid, uuid[])') as p")).rows[0].p;
      seen.tableSelect = (await q("select has_table_privilege('authenticated', 'public.appointment_audit', 'select') as ok")).rows[0].ok;
      const fn = (await q("select prosrc from pg_proc where proname = 'appointment_audit_derive_trusted_fields'")).rows[0].prosrc as string;
      seen.fnMentionsSnapshot = /actor_display_name|actor_role/.test(fn);
      throw sentinel;
    })).rejects.toBe(sentinel);
    expect(seen).toEqual({ columns: 0, reader: null, tableSelect: true, fnMentionsSnapshot: false });
    const still = await adminQuery(
      "select count(*)::int as n from information_schema.columns where table_schema = 'public' and table_name = 'appointment_audit' and column_name = 'actor_role'");
    expect(still.rows[0].n).toBe(1);
  });
});
