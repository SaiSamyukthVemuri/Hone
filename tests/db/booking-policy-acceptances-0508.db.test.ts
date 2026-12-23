import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { adminQuery, adminTx, asRole, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";
import { assertMayMutateFrontDeskRollout } from "./helpers/rollout-mutation-guard";
import { dropSynthStudio, seedSynthStudioB, type SynthStudio } from "./helpers/synth-fleet";
import { readFileSync } from "node:fs";
import { countVersion, fileForVersion } from "../migrations/helpers/migration-state";

// 0508: the booking policy a client accepted is stored with the booking, in the same transaction, and nobody can change it.
const CANCEL = "Synthetic cancellation wording: 48 hours' notice, please.";
const NO_SHOW = "Synthetic no-show wording: a missed visit is charged.";
const policyHash = (cancel: string | null, noShow: string | null) =>
  createHash("sha256").update(`${cancel ?? ""}\n---\n${noShow ?? ""}`, "utf8").digest("hex");
const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");
const IP_HASH = "1".repeat(64);
const UA_HASH = "2".repeat(64);
const FN = "public.confirm_public_booking_hold_with_policy(uuid,uuid,text,text,text,text,boolean,text,text,text,text)";

let B: SynthStudio;
let other: SeededStudio | null = null;
let serviceId: string;

function startsAt(daysAhead: number, hour: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
}
const hold = async (start: string) =>
  (await adminQuery(`select * from public.create_public_booking_hold($1,$2,$3,$4::timestamptz,null)`, [B.studioId, B.clientId, serviceId, start]))
    .rows[0] as { result: string; hold_id: string };
type Booked = { result: string; appointment_id: string | null };
const confirm = async (holdId: string, shownHash: string | null, typedName: string | null = "Synthetic Signer") =>
  (await adminQuery(`select * from public.confirm_public_booking_hold_with_policy($1,$2,$3,null,null,null,null,$4,$5,$6,$7)`,
    [holdId, B.clientId, hash64(), shownHash, typedName, IP_HASH, UA_HASH])).rows[0] as Booked;
const setPolicy = (cancel: string | null, noShow: string | null, version: string) =>
  adminQuery(`update public.studios set cancellation_policy_text = $2, no_show_policy_text = $3, policy_version = $4 where id = $1`,
    [B.studioId, cancel, noShow, version]);
const records = async () =>
  (await adminQuery(`select * from public.booking_policy_acceptances where studio_id = $1 order by accepted_at, id`, [B.studioId])).rows;

beforeEach(async () => {
  B = await seedSynthStudioB();
  await adminQuery(
    `update public.studios set timezone='UTC', buffer_minutes=0, public_booking_horizon_months=3, booking_steps_v6_enabled=true,
            no_show_fee_enabled = true, no_show_fee_mode = 'fixed', no_show_fee_cents = 5000
      where id=$1`,
    [B.studioId],
  );
  await adminTx(async (q) => {
    await q("select set_config('hone.admission_mode_studio_id', $1, true)", [B.studioId]);
    await q(`update public.studios set new_client_admission_mode = 'open', new_client_admission_mode_set_at = now() where id = $1`, [B.studioId]);
  });
  serviceId = (await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active) values ($1,$2,'Consult',60,0,true) returning id`,
    [randomUUID(), B.studioId],
  )).rows[0].id as string;
  await adminQuery(
    `insert into public.studio_availability_default (id, studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
     select gen_random_uuid(), $1, null, g, true, '09:00', '17:00' from generate_series(0,6) g`,
    [B.studioId],
  );
  await adminQuery(`insert into public.client_intake_forms (studio_id, client_id, status, submitted_at, responses) values ($1,$2,'submitted', now(), '{}')`,
    [B.studioId, B.clientId]);
  await setPolicy(CANCEL, NO_SHOW, "v1");
});
afterEach(async () => {
  if (B) await dropSynthStudio(B);
  if (other) {
    await adminQuery(`delete from public.studios where id = $1`, [other.studioId]);
    other = null;
  }
});
afterAll(closePool);

describe("recording an acceptance with the booking", () => {
  it("stores the exact wording, its version and hash, the fee terms, the time and hashed evidence with the appointment", async () => {
    const held = await hold(startsAt(2, 10));
    const booked = await confirm(held.hold_id, policyHash(CANCEL, NO_SHOW), "  Synthetic Signer ");
    expect(booked.result).toBe("created");
    const [row, ...rest] = await records();
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      client_id: B.clientId, appointment_id: booked.appointment_id, policy_version: "v1",
      cancellation_policy_text: CANCEL, no_show_policy_text: NO_SHOW, policy_sha256: policyHash(CANCEL, NO_SHOW),
      typed_name: "Synthetic Signer", ip_hash: IP_HASH, user_agent_hash: UA_HASH,
    });
    expect(row.fee_terms).toMatchObject({
      no_show: { source: "studio_setting", enabled: true, mode: "fixed", cents: 5000 },
      late_cancel: { source: expect.any(String) },
    });
    expect(Math.abs(new Date(row.accepted_at).getTime() - Date.now())).toBeLessThan(60_000);
  });

  it("keeps a legacy late-cancellation setting without fee rules, marked as not in force", async () => {
    await adminQuery(
      `update public.studios set late_cancel_fee_enabled = true, late_cancel_fee_mode = 'fixed', late_cancel_fee_cents = 4000 where id = $1`,
      [B.studioId],
    );
    await adminQuery(`delete from public.studio_cancellation_fee_rules where studio_id = $1`, [B.studioId]);
    const held = await hold(startsAt(2, 11));
    expect((await confirm(held.hold_id, policyHash(CANCEL, NO_SHOW))).result).toBe("created");
    const [row] = await records();
    expect(row.fee_terms.late_cancel).toEqual({
      source: "studio_setting", enabled: true, in_force: false, mode: "fixed", cents: 4000, percent_bp: null,
    });
  });

  it("records no typed name when none was given, and never a raw address", async () => {
    const held = await hold(startsAt(2, 11));
    expect((await confirm(held.hold_id, policyHash(CANCEL, NO_SHOW), "   ")).result).toBe("created");
    expect((await records())[0]).toMatchObject({ typed_name: null });
    await expect(adminQuery(
      `insert into public.booking_policy_acceptances (studio_id, client_id, appointment_id, cancellation_policy_text, no_show_policy_text, policy_sha256, fee_terms, ip_hash)
       select studio_id, client_id, id, '', '', $2, '{}', '203.0.113.7' from public.appointments where studio_id = $1 limit 1`,
      [B.studioId, "3".repeat(64)],
    )).rejects.toMatchObject({ code: "23514" });
  });

  it.each([
    ["no hash (the client never ticked the box)", null],
    ["the hash of wording the studio has since changed", policyHash("Older synthetic wording.", NO_SHOW)],
  ])("refuses the booking itself for %s, and records nothing", async (_label, shown) => {
    const held = await hold(startsAt(2, 12));
    expect(await confirm(held.hold_id, shown)).toEqual(expect.objectContaining({ result: "policy_changed", appointment_id: null }));
    expect(await records()).toEqual([]);
    const { rows } = await adminQuery(`select consumed_at, released_at from public.public_booking_holds where id = $1`, [held.hold_id]);
    expect(rows).toEqual([{ consumed_at: null, released_at: null }]);
    expect((await confirm(held.hold_id, policyHash(CANCEL, NO_SHOW))).result).toBe("created");
  });

  it("books exactly as before, with no record, when the studio has no policy", async () => {
    await setPolicy(null, "   ", "v0");
    const held = await hold(startsAt(2, 13));
    expect((await confirm(held.hold_id, null)).result).toBe("created");
    expect(await records()).toEqual([]);
  });

  it("writes nothing when the booking itself is refused", async () => {
    const held = await hold(startsAt(2, 14));
    await adminQuery(`update public.public_booking_holds set expires_at = now() - interval '1 minute' where id = $1`, [held.hold_id]);
    expect((await confirm(held.hold_id, policyHash(CANCEL, NO_SHOW))).result).toBe("hold_expired");
    expect(await records()).toEqual([]);
  });
});

describe("history and immutability", () => {
  it("keeps each version when the owner edits the wording or only the fees", async () => {
    const first = await confirm((await hold(startsAt(3, 10))).hold_id, policyHash(CANCEL, NO_SHOW));
    const edited = "Synthetic cancellation wording, revised: 72 hours' notice.";
    await setPolicy(edited, NO_SHOW, "v2");
    const second = await confirm((await hold(startsAt(4, 10))).hold_id, policyHash(edited, NO_SHOW));
    await adminQuery(`update public.studios set no_show_fee_cents = 9000 where id = $1`, [B.studioId]);
    const third = await confirm((await hold(startsAt(5, 10))).hold_id, policyHash(edited, NO_SHOW));
    const rows = await records();
    expect(rows.map((r) => [r.appointment_id, r.policy_version, r.cancellation_policy_text, r.fee_terms.no_show.cents])).toEqual([
      [first.appointment_id, "v1", CANCEL, 5000],
      [second.appointment_id, "v2", edited, 5000],
      [third.appointment_id, "v2", edited, 9000],
    ]);
  });

  it("refuses every change to a record, including by the service role and the table owner", async () => {
    await confirm((await hold(startsAt(2, 10))).hold_id, policyHash(CANCEL, NO_SHOW));
    await expect(adminQuery(`update public.booking_policy_acceptances set typed_name = 'Forged' where studio_id = $1`, [B.studioId]))
      .rejects.toMatchObject({ code: "42501" });
    await expect(asRole("service_role", (q) => q(`update public.booking_policy_acceptances set typed_name = 'Forged'`)))
      .rejects.toMatchObject({ code: "42501" });
    await expect(asRole("service_role", (q) => q(`delete from public.booking_policy_acceptances`)))
      .rejects.toMatchObject({ code: "42501" });
    await expect(asRole("service_role", (q) => q(`insert into public.booking_policy_acceptances (studio_id) values ($1)`, [B.studioId])))
      .rejects.toMatchObject({ code: "42501" });
    expect((await records())[0]).toMatchObject({ typed_name: "Synthetic Signer" });
  });

  it("still lets a studio be deleted (cascade)", async () => {
    await confirm((await hold(startsAt(2, 10))).hold_id, policyHash(CANCEL, NO_SHOW));
    await dropSynthStudio(B);
    expect((await adminQuery(`select count(*)::int n from public.booking_policy_acceptances where studio_id = $1`, [B.studioId])).rows[0].n).toBe(0);
    B = null as unknown as SynthStudio;
  });
});

describe("who can read a record", () => {
  it("the studio owner reads it; a practitioner, a receptionist, another studio's owner and anon read nothing and write nothing", async () => {
    const booked = await confirm((await hold(startsAt(2, 10))).hold_id, policyHash(CANCEL, NO_SHOW));
    const read = (userId: string) =>
      asUser(userId, (q) => q(`select appointment_id from public.booking_policy_acceptances`)).then((r) => r.rows);
    const owner = B.practitioners.find((p) => p.role === "owner")!;
    expect(await read(owner.userId)).toEqual([{ appointment_id: booked.appointment_id }]);

    const member = await seedMember(B, "policy-member");
    expect(await read(member.userId)).toEqual([]);

    const deskUser = randomUUID();
    await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [deskUser, `desk-${deskUser.slice(0, 8)}@harness.local`]);
    const operator = [randomUUID(), "fixture@harness.local"];
    const off = (await adminQuery(`select 1 from public.platform_rollouts where key = 'front_desk' and mode = 'off'`)).rows.length === 1;
    if (off) await assertMayMutateFrontDeskRollout();
    try {
      if (off) await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'front_desk'`);
      await adminQuery(`select public.add_platform_rollout_studio('front_desk',$1,$2,$3)`, [B.studioId, ...operator]);
      await adminQuery(`select public.admin_grant_front_desk_seats($1,1,'pilot','fixture grant',null,$2,$3)`, [B.studioId, ...operator]);
      await adminQuery(`insert into public.studio_receptionists (studio_id, user_id, display_name, active) values ($1,$2,'Synthetic Front Desk',true)`,
        [B.studioId, deskUser]);
      const desk = await asUser(deskUser, (q) => q(`select * from public.front_desk_access()`));
      expect(desk.rows.map((row) => Object.values(row)[0]), "this person really works at studio B's front desk").toEqual([B.studioId]);
      expect(await read(deskUser)).toEqual([]);
    } finally {
      await adminQuery(`delete from public.platform_rollout_studios where rollout_key='front_desk' and studio_id = $1`, [B.studioId]);
      if (off) await adminQuery(`update public.platform_rollouts set mode = 'off' where key = 'front_desk'`);
    }

    other = await seedStudio("policy-other");
    expect(await read(other.userId)).toEqual([]);

    expect((await asRole("anon", (q) => q(`select 1 from public.booking_policy_acceptances`).catch((e) => ({ rows: [], code: e.code }))))).toMatchObject({ code: "42501" });
    for (const sql of [
      `update public.booking_policy_acceptances set typed_name = 'Forged'`,
      `delete from public.booking_policy_acceptances`,
      `insert into public.booking_policy_acceptances (studio_id) values ('${B.studioId}')`,
    ]) {
      await expect(asUser(owner.userId, (q) => q(sql)), sql).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("only the service role runs the booking command; nobody runs the trigger function; RLS is on", async () => {
    const { rows: [fn] } = await adminQuery(
      `select has_function_privilege('public', $1, 'execute') p, has_function_privilege('anon', $1, 'execute') a,
              has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s,
              (select prosecdef from pg_proc where oid = $1::regprocedure) definer,
              (select proconfig from pg_proc where oid = $1::regprocedure) config`, [FN]);
    expect(fn).toEqual({ p: false, a: false, u: false, s: true, definer: true, config: ["search_path=\"\""] });
    const trig = "public.booking_policy_acceptances_immutable()";
    const { rows: [t] } = await adminQuery(
      `select has_function_privilege('public', $1, 'execute') p, has_function_privilege('anon', $1, 'execute') a,
              has_function_privilege('authenticated', $1, 'execute') u, has_function_privilege('service_role', $1, 'execute') s`, [trig]);
    expect(t).toEqual({ p: false, a: false, u: false, s: false });
    const { rows: [rls] } = await adminQuery(`select relrowsecurity from pg_class where oid = 'public.booking_policy_acceptances'::regclass`);
    expect(rls).toEqual({ relrowsecurity: true });
    const acl = (await adminQuery(
      `select r || ':' || string_agg(p, ',' order by p) as g from (select r, p from unnest(array['anon','authenticated','service_role']) r,
         unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
        where has_table_privilege(r, 'public.booking_policy_acceptances', p)) x group by r order by r`)).rows.map((r) => r.g);
    expect(acl).toEqual(["authenticated:SELECT", "service_role:SELECT"]);
  });
});

describe("0508 booking policy migration and recovery", () => {
  function transactionBody(path: string) {
    const sql = readFileSync(path, "utf8");
    expect(sql.match(/^(?:begin|commit);$/gmi)).toEqual(["begin;", "commit;"]);
    return sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
  }
  const up = () => transactionBody("supabase/migrations/0508_booking_policy_acceptances.sql");
  const down = () => transactionBody("supabase/rollbacks/0508_booking_policy_acceptances.down.sql");

  it("keeps a single 0508 after the booking hold prerequisite", () => {
    expect(countVersion("0508")).toBe(1);
    expect(fileForVersion("0508")).toBe("0508_booking_policy_acceptances.sql");
    expect(fileForVersion("0470")).toBe("0470_booking_steps_and_holds.sql");
  });

  it("refuses reversal with an acceptance and leaves the evidence intact", async () => {
    const booked = await confirm((await hold(startsAt(2, 10))).hold_id, policyHash(CANCEL, NO_SHOW));
    expect(booked.result).toBe("created");
    const before = await records();
    expect(before).toHaveLength(1);
    await expect(adminTx(async q => {
      await q(down());
      throw new Error("unguarded reversal");
    })).rejects.toMatchObject({ code: "55000" });
    expect(await records()).toEqual(before);
  });

  it("reverses on an empty database and restores the wrapper, policy and grants", async () => {
    const discard = new Error("discard local policy rehearsal");
    await expect(adminTx(async q => {
      const snapshot = async () => (await q(`
        select pg_get_functiondef(p.oid) as body, p.proacl::text as grants,
               c.relrowsecurity, c.relacl::text as table_grants,
               pg_get_expr(pol.polqual, pol.polrelid) as owner_policy,
               pg_get_functiondef(t.tgfoid) as immutable_guard
        from pg_proc p cross join pg_class c
        join pg_policy pol on pol.polrelid = c.oid
        join pg_trigger t on t.tgrelid = c.oid and not t.tgisinternal
        where p.oid = $1::regprocedure and c.oid = 'public.booking_policy_acceptances'::regclass
      `, [FN])).rows;
      const before = await snapshot();
      expect(before).toHaveLength(1);
      expect(before[0].relrowsecurity).toBe(true);
      await q(down());
      expect((await q("select to_regprocedure($1) as fn, to_regclass('public.booking_policy_acceptances') as tbl", [FN])).rows)
        .toEqual([{ fn: null, tbl: null }]);
      await q(up());
      expect(await snapshot()).toEqual(before);
      throw discard;
    })).rejects.toBe(discard);
  });
});
