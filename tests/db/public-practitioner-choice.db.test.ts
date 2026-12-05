import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool } from "./helpers/harness";

// ===========================================================================
// 0416 (HON-48) — a client may choose a practitioner when the studio's owner
// switches it on, in a studio that has NOT enabled practitioner capacity.
// ===========================================================================
//
// 0222 / 0225 refused every named practitioner unless capacity booking was on,
// and CHECK studios_capacity_booking_valid makes that impossible while capacity
// is off. 0416 adds an owner switch and a gate shared by both v2 commands and
// the options function:
//   choice_on = switch AND (capacity off OR capacity booking on)
// Capacity-off conflict logic (studio-wide windows, studio-keyed conflicts,
// full-day blockouts) is the engine's own and is exercised here, not re-implemented.

const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

type Studio = {
  studioId: string;
  ownerId: string;
  p1: string;
  p2: string;
  blank: string;
  emailNamed: string;
  serviceId: string;
  clientId: string;
};

function at(days: number, hh: number, mm = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hh, mm, 0, 0);
  return d.toISOString();
}

async function practitioner(studioId: string, role: string, name: string | null, active = true) {
  const id = randomUUID();
  const userId = randomUUID();
  const email = `${id.slice(0, 8)}@harness.local`;
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [userId, email]);
  await adminQuery(
    `insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active)
     values ($1,$2,$3,$4,$5,$6,$7)`,
    [id, studioId, userId, name, email, role, active],
  );
  return id;
}

async function seed(label: string): Promise<Studio> {
  const studioId = randomUUID();
  const ownerUser = randomUUID();
  const email = `${label}-${studioId.slice(0, 8)}@harness.local`;
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [ownerUser, email]);
  await adminQuery(
    `insert into public.studios (id, name, owner_email, timezone, buffer_minutes, slug, public_booking_horizon_months)
     values ($1,$2,$3,'UTC',0,$4,3)`,
    [studioId, `Harness ${label}`, email, `${label}-${studioId.slice(0, 8)}`],
  );
  const ownerId = randomUUID();
  await adminQuery(
    `insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active)
     values ($1,$2,$3,'Owner Olive',$4,'owner',true)`,
    [ownerId, studioId, ownerUser, email],
  );
  const p1 = await practitioner(studioId, "practitioner", "Pat One");
  const p2 = await practitioner(studioId, "practitioner", "Pat Two");
  const blank = await practitioner(studioId, "practitioner", "   ");
  // 0081/0141/0218 seed display_name from the sign-in email when an invite has no name.
  const emailNamed = await practitioner(studioId, "practitioner", "pending");
  await adminQuery(`update public.practitioners set display_name = ' ' || upper(email) || ' ' where id=$1`, [emailNamed]);
  const clientId = randomUUID();
  await adminQuery(`insert into public.clients (id, studio_id, name, email) values ($1,$2,'Client',$3)`, [
    clientId, studioId, `c-${studioId.slice(0, 8)}@harness.local`,
  ]);
  const serviceId = randomUUID();
  await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, active) values ($1,$2,'Visit',60,true)`,
    [serviceId, studioId],
  );
  await adminQuery(
    `insert into public.studio_availability_default (studio_id, day_of_week, is_open, open_time, close_time, practitioner_id)
     select $1, g, true, '00:00', '23:59', null from generate_series(0,6) g`,
    [studioId],
  );
  return { studioId, ownerId, p1, p2, blank, emailNamed, serviceId, clientId };
}

const setSwitch = (s: Studio, on: boolean) =>
  adminQuery(`update public.studios set public_practitioner_choice_enabled=$2 where id=$1`, [s.studioId, on]);
const setCapacity = (s: Studio, capacity: boolean, booking: boolean) =>
  adminQuery(
    `update public.studios set practitioner_capacity_enabled=$2, practitioner_capacity_booking_enabled=$3 where id=$1`,
    [s.studioId, capacity, booking],
  );
const pin = (s: Studio, ...ids: string[]) =>
  adminQuery(`insert into public.service_practitioners (studio_id, service_id, practitioner_id)
              select $1,$2,x from unnest($3::uuid[]) x`, [s.studioId, s.serviceId, ids]);
const unpin = (s: Studio) => adminQuery(`delete from public.service_practitioners where service_id=$1`, [s.serviceId]);
const wipe = async (s: Studio) => {
  await adminQuery(`delete from public.appointments where studio_id=$1`, [s.studioId]);
  await adminQuery(`delete from public.studio_blockouts where studio_id=$1`, [s.studioId]);
  await unpin(s);
};
const appts = async (s: Studio) =>
  (await adminQuery(`select practitioner_id, capacity_enabled from public.appointments where studio_id=$1`, [s.studioId])).rows;

const bookV2 = async (s: Studio, startsAt: string, practitionerId: string | null) =>
  (await adminQuery(
    `select * from public.create_public_appointment_v2($1,$2,$3,$4::timestamptz,$5,null,null,$6)`,
    [s.studioId, s.clientId, s.serviceId, startsAt, hash64(), practitionerId],
  )).rows[0];

const bookNew = async (s: Studio, startsAt: string, practitionerId: string | null, email: string) =>
  (await adminQuery(
    `select * from public.create_public_appointment_for_new_client_v2($1,null,'New Client',$2,null,null,$3,$4::timestamptz,$5,false,null,null,null,$6)`,
    [s.studioId, email, s.serviceId, startsAt, hash64(), practitionerId],
  )).rows[0];

const options = async (s: Studio) =>
  adminQuery(`select * from public.public_booking_practitioner_options_for_service($1,$2)`, [s.studioId, s.serviceId]);

let S: Studio;
beforeAll(async () => {
  S = await seed("choice");
});
afterAll(closePool);

describe("the gate", () => {
  it("is closed by default: a named practitioner is refused and nothing is written", async () => {
    const r = await bookV2(S, at(10, 10), S.p1);
    expect(r.result).toBe("practitioner_assignment_disabled");
    expect(await appts(S)).toEqual([]);
    expect((await options(S)).rowCount).toBe(0);
  });

  it("stays closed with the switch on while capacity is on and booking is paused", async () => {
    await setSwitch(S, true);
    await setCapacity(S, true, false);
    try {
      expect((await bookV2(S, at(10, 10), S.p1)).result).toBe("practitioner_assignment_disabled");
      expect((await options(S)).rowCount).toBe(0);
      expect(await appts(S)).toEqual([]);
    } finally {
      await setCapacity(S, false, false);
      await setSwitch(S, false);
    }
  });

  it("is closed again when the switch is turned back off", async () => {
    await setSwitch(S, true);
    expect((await bookV2(S, at(11, 10), S.p1)).result).toBe("created");
    await setSwitch(S, false);
    expect((await bookV2(S, at(11, 12), S.p2)).result).toBe("practitioner_assignment_disabled");
    await wipe(S);
  });
});

describe("capacity OFF, switch ON", () => {
  beforeAll(() => setSwitch(S, true));
  afterAll(() => setSwitch(S, false));

  it("books the chosen practitioner on a studio-keyed row", async () => {
    const r = await bookV2(S, at(12, 10), S.p1);
    expect(r.result).toBe("created");
    expect(r.practitioner_id).toBe(S.p1);
    expect(await appts(S)).toEqual([{ practitioner_id: S.p1, capacity_enabled: false }]);
    const shadow = await adminQuery(
      `select count(*)::int n from public.studio_calendar_reservations where studio_id=$1 and resource_key=$1`,
      [S.studioId],
    );
    expect(shadow.rows[0].n).toBeGreaterThan(0);
    await wipe(S);
  });

  it("refuses a second, different practitioner at the same instant (one shared studio)", async () => {
    expect((await bookV2(S, at(13, 10), S.p1)).result).toBe("created");
    expect((await bookV2(S, at(13, 10), S.p2)).result).toBe("time_unavailable");
    expect(await appts(S)).toHaveLength(1);
    await wipe(S);
  });

  it("refuses a named booking on a full-day blockout", async () => {
    const day = at(14, 0).slice(0, 10);
    await adminQuery(`insert into public.studio_blockouts (studio_id, starts_on, ends_on) values ($1,$2,$2)`, [S.studioId, day]);
    expect((await bookV2(S, at(14, 10), S.p1)).result).not.toBe("created");
    expect(await appts(S)).toEqual([]);
    await wipe(S);
  });

  it("refuses a practitioner who is not on the service's list, and a stranger's id", async () => {
    await pin(S, S.p2);
    expect((await bookV2(S, at(15, 10), S.p1)).result).toBe("not_eligible");
    expect((await bookV2(S, at(15, 10), randomUUID())).result).toBe("invalid_practitioner");
    expect(await appts(S)).toEqual([]);
    expect((await bookV2(S, at(15, 10), S.p2)).result).toBe("created");
    await wipe(S);
  });

  it("No preference is assigned the any-available resolver's pick (HON-146, 0421), never the owner by default", async () => {
    const when = at(16, 10);
    const ends = new Date(Date.parse(when) + 60 * 60_000).toISOString();
    const pick = await adminQuery(
      `select public.resolve_public_any_available_practitioner($1,$2,$3::timestamptz,$4::timestamptz) r`,
      [S.studioId, S.serviceId, when, ends],
    );
    expect(pick.rows[0].r).not.toBeNull();
    const r = await bookV2(S, when, null);
    expect(r.result).toBe("created");
    expect(r.practitioner_id).toBe(pick.rows[0].r);
    await wipe(S);
  });

  it("No preference is only ever assigned a practitioner the service allows", async () => {
    await pin(S, S.p1);
    const r = await bookV2(S, at(17, 10), null);
    expect(r.result).toBe("created");
    expect(r.practitioner_id).toBe(S.p1);
    expect(await appts(S)).toEqual([{ practitioner_id: S.p1, capacity_enabled: false }]);
    await wipe(S);
  });

  it("refuses a practitioner whose only name is their email, on both commands, writing nothing", async () => {
    expect((await bookV2(S, at(19, 10), S.emailNamed)).result).toBe("invalid_practitioner");
    expect(await appts(S)).toEqual([]);
    const refused = await bookNew(S, at(19, 10), S.emailNamed, "email-named@harness.local");
    expect(refused.result).toBe("invalid_practitioner");
    expect((await adminQuery(`select 1 from public.clients where studio_id=$1 and email='email-named@harness.local'`, [S.studioId])).rowCount).toBe(0);
    expect(await appts(S)).toEqual([]);
  });

  it("new-client command: refusal leaves no client row; success attributes the choice", async () => {
    await setSwitch(S, false);
    const refused = await bookNew(S, at(18, 10), S.p1, "refused@harness.local");
    expect(refused.result).toBe("practitioner_assignment_disabled");
    expect((await adminQuery(`select 1 from public.clients where studio_id=$1 and email='refused@harness.local'`, [S.studioId])).rowCount).toBe(0);
    await setSwitch(S, true);
    const ok = await bookNew(S, at(18, 10), S.p1, "ok@harness.local");
    expect(ok.result).toBe("created");
    expect((await appts(S))[0].practitioner_id).toBe(S.p1);
    await wipe(S);
  });
});

describe("options for a service", () => {
  beforeAll(() => setSwitch(S, true));
  afterAll(async () => {
    await setSwitch(S, false);
    await unpin(S);
  });

  it("returns eligible practitioners with a public name, never blank names, and no email", async () => {
    const r = await options(S);
    expect(r.fields.map((f) => f.name).sort()).toEqual(["practitioner_id", "public_name"]);
    expect(r.rows.map((x) => x.practitioner_id).sort()).toEqual([S.ownerId, S.p1, S.p2].sort());
    expect(r.rows.map((x) => x.public_name).sort()).toEqual(["Owner Olive", "Pat One", "Pat Two"]);
    expect(JSON.stringify(r.rows)).not.toContain("harness.local");
  });

  it("never returns a practitioner whose display name is an email address", async () => {
    const r = await options(S);
    expect(r.rows.map((x) => x.practitioner_id)).not.toContain(S.emailNamed);
    expect(r.rows.some((x) => /[^\s@]+@[^\s@]+\.[^\s@]+/.test(String(x.public_name)))).toBe(false);
    // Even when the service list names them explicitly.
    await pin(S, S.p1, S.emailNamed);
    expect((await options(S)).rows.map((x) => x.practitioner_id)).toEqual([S.p1]);
    await unpin(S);
  });

  it("follows the service list and drops inactive practitioners", async () => {
    await pin(S, S.p1, S.blank);
    expect((await options(S)).rows.map((x) => x.practitioner_id)).toEqual([S.p1]);
    await unpin(S);
    await adminQuery(`update public.practitioners set active=false where id=$1`, [S.p2]);
    expect((await options(S)).rows.map((x) => x.practitioner_id).sort()).toEqual([S.ownerId, S.p1].sort());
    await adminQuery(`update public.practitioners set active=true where id=$1`, [S.p2]);
    // 0134 pins a service to a practitioner on (re)activation; restore "everyone eligible".
    await unpin(S);
  });

  it("is executable by service_role only", async () => {
    const args = [S.studioId, S.serviceId];
    const sql = `select * from public.public_booking_practitioner_options_for_service($1,$2)`;
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(sql, args))).rejects.toMatchObject({ code: "42501" });
    }
    expect((await asRole("service_role", (q) => q(sql, args))).rowCount).toBe(3);
  });
});
