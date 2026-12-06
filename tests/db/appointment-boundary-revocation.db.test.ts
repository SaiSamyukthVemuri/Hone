import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  adminQuery,
  asRole,
  asUser,
  closePool,
  purgeAppointmentAudit,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";

const INSUFFICIENT_PRIVILEGE = "42501";
const NO_SUCH_ROW = "00000000-0000-0000-0000-000000000000";

const TABLES = ["appointments", "appointment_audit"] as const;
const CLIENT_ROLES = ["anon", "authenticated"] as const;

const REVOKED_VERBS = [
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
  "REFERENCES",
  "TRIGGER",
  "MAINTAIN",
] as const;

const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

type Failure = { code: string | null; message: string };

async function attempt(
  role: (typeof CLIENT_ROLES)[number] | "service_role",
  sql: string,
  params: unknown[] = [],
): Promise<Failure | null> {
  try {
    await asRole(role, (q) => q(sql, params));
    return null;
  } catch (e) {
    const err = e as { code?: string; message?: string };
    return { code: err.code ?? null, message: err.message ?? "" };
  }
}

async function attemptAsUser(
  userId: string,
  sql: string,
  params: unknown[] = [],
): Promise<Failure | null> {
  try {
    await asUser(userId, (q) => q(sql, params));
    return null;
  } catch (e) {
    const err = e as { code?: string; message?: string };
    return { code: err.code ?? null, message: err.message ?? "" };
  }
}

function expectPrivilegeDenial(f: Failure | null, what: string): void {
  expect(f, `${what}: the statement SUCCEEDED — the privilege is still granted`).not.toBeNull();
  expect(f!.code, `${what} SQLSTATE`).toBe(INSUFFICIENT_PRIVILEGE);
  expect(f!.message, `${what} must be a PRIVILEGE denial`).toMatch(/permission denied/i);
  expect(
    f!.message,
    `${what} must NOT be an RLS refusal wearing the same SQLSTATE`,
  ).not.toMatch(/row-level security/i);
}

let A: SeededStudio;
let apptId: string;
let auditId: string;
let serviceId: string;

beforeAll(async () => {
  A = await seedStudio("appt-b3");
  await adminQuery(`update public.studios set buffer_minutes = 0 where id = $1`, [A.studioId]);

  const svc = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, active)
     values (gen_random_uuid(), $1, 'B3 boundary service', 60, true)
     returning id`,
    [A.studioId],
  );
  serviceId = svc.rows[0].id as string;

  const appt = await adminQuery(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
        duration_minutes, status, cancellation_token_hash)
     values (gen_random_uuid(), $1, $2, $3, null,
             '2033-06-01T10:00:00Z'::timestamptz, '2033-06-01T11:00:00Z'::timestamptz,
             60, 'confirmed', $4)
     returning id`,
    [A.studioId, A.practitionerId, A.clientId, hash64()],
  );
  apptId = appt.rows[0].id as string;

  const audit = await adminQuery(
    `insert into public.appointment_audit (id, appointment_id, actor_type, action)
     values (gen_random_uuid(), $1, 'system', 'created')
     returning id`,
    [apptId],
  );
  auditId = audit.rows[0].id as string;
});

afterAll(async () => {
  await purgeAppointmentAudit(A.studioId);
  await adminQuery(`delete from public.appointments where studio_id = $1`, [A.studioId]);
  await closePool();
});

describe("0172 — the privilege matrix: every revoked verb is gone from both browser roles", () => {
  for (const table of TABLES) {
    for (const role of CLIENT_ROLES) {
      it(`${table}: ${role} holds none of INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER/MAINTAIN`, async () => {
        const r = await adminQuery(
          `select ${REVOKED_VERBS.map(
            (v, i) => `has_table_privilege($1, $2, '${v}') p${i}`,
          ).join(", ")}`,
          [role, `public.${table}`],
        );
        expect(r.rowCount, "the probe itself must return a row").toBe(1);
        REVOKED_VERBS.forEach((verb, i) => {
          expect(r.rows[0][`p${i}`], `${role} must NOT hold ${verb} on ${table}`).toBe(false);
        });
      });
    }
  }
});

describe("0172 — MAINTAIN is genuinely supported here, so its absence means something", () => {
  it("the server is PostgreSQL 17+ and MAINTAIN is a recognised table privilege", async () => {
    const v = await adminQuery(`select current_setting('server_version_num')::int n`);
    expect(v.rows[0].n, "MAINTAIN requires PostgreSQL 17+").toBeGreaterThanOrEqual(170000);

    const control = await adminQuery(
      `select has_table_privilege('postgres','public.appointments','MAINTAIN') p`,
    );
    expect(control.rows[0].p, "postgres must still hold MAINTAIN").toBe(true);
  });
});

describe("0172 — SELECT is RETAINED on both tables for both browser roles", () => {
  for (const table of TABLES) {
    for (const role of CLIENT_ROLES) {
      it(`${table}: ${role} still holds the SELECT privilege`, async () => {
        const r = await adminQuery(`select has_table_privilege($1, $2, 'SELECT') p`, [
          role,
          `public.${table}`,
        ]);
        expect(r.rows[0].p).toBe(true);
      });

      it(`${table}: a ${role} SELECT statement is not refused at the privilege layer`, async () => {
        expect(await attempt(role, `select count(*) from public.${table}`)).toBeNull();
      });
    }
  }

  it("a real studio member can still READ their own appointment", async () => {
    const r = await asUser(A.userId, (q) =>
      q(`select id from public.appointments where id = $1`, [apptId]),
    );
    expect(r.rowCount, "the replacement SELECT policy must preserve member reads").toBe(1);
  });

  it("a real studio member can still READ the appointment's audit trail", async () => {
    const r = await asUser(A.userId, (q) =>
      q(`select id, action from public.appointment_audit where appointment_id = $1`, [apptId]),
    );
    expect(r.rowCount, "the audit read path is transitively coupled to GROUP 3").toBe(1);
    expect(r.rows[0].action).toBe("created");
  });
});

describe("0172 — UPDATE and DELETE are refused by PRIVILEGE, not by a zero-row result", () => {
  for (const table of TABLES) {
    for (const role of CLIENT_ROLES) {
      it(`${table}: a no-row UPDATE as ${role} raises 42501, not a silent rowCount 0`, async () => {
        expectPrivilegeDenial(
          await attempt(
            role,
            `update public.${table} set id = id where id = '${NO_SUCH_ROW}'`,
          ),
          `${role} UPDATE ${table}`,
        );
      });

      it(`${table}: a no-row DELETE as ${role} raises 42501`, async () => {
        expectPrivilegeDenial(
          await attempt(role, `delete from public.${table} where id = '${NO_SUCH_ROW}'`),
          `${role} DELETE ${table}`,
        );
      });
    }
  }
});

describe("0172 — INSERT is refused by PRIVILEGE, provably not merely by RLS", () => {
  for (const table of TABLES) {
    for (const role of CLIENT_ROLES) {
      it(`${table}: an INSERT as ${role} is a privilege denial, not an RLS denial`, async () => {
        expectPrivilegeDenial(
          await attempt(role, `insert into public.${table} default values`),
          `${role} INSERT ${table}`,
        );
      });
    }
  }

  it("T4.5 — a REAL studio member inserting into their OWN studio is refused at the privilege layer", async () => {
    expectPrivilegeDenial(
      await attemptAsUser(
        A.userId,
        `insert into public.appointments
           (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
            duration_minutes, status, cancellation_token_hash)
         values (gen_random_uuid(), $1, null, $2, null,
                 '2033-07-01T10:00:00Z'::timestamptz, '2033-07-01T11:00:00Z'::timestamptz,
                 60, 'confirmed', $3)`,
        [A.studioId, A.clientId, hash64()],
      ),
      "own-studio member INSERT",
    );
  });

  it("a member can no longer FORGE an audit row for their own studio", async () => {
    expectPrivilegeDenial(
      await attemptAsUser(
        A.userId,
        `insert into public.appointment_audit (id, appointment_id, actor_type, action)
         values (gen_random_uuid(), $1, 'practitioner', 'forged')`,
        [apptId],
      ),
      "own-studio audit forge",
    );
  });

  it("a member can no longer TAMPER WITH or ERASE an existing audit row", async () => {
    expectPrivilegeDenial(
      await attemptAsUser(
        A.userId,
        `update public.appointment_audit set action = 'tampered' where id = $1`,
        [auditId],
      ),
      "audit UPDATE",
    );
    expectPrivilegeDenial(
      await attemptAsUser(A.userId, `delete from public.appointment_audit where id = $1`, [
        auditId,
      ]),
      "audit DELETE",
    );

    const surviving = await adminQuery(
      `select action from public.appointment_audit where id = $1`,
      [auditId],
    );
    expect(surviving.rowCount, "the audit row must still exist").toBe(1);
    expect(surviving.rows[0].action).toBe("created");
  });

  it("the message discriminator is not vacuous — an RLS refusal really does read differently", async () => {
    const rls = await attempt(
      "authenticated",
      `insert into public.clients (id, studio_id, name)
       values (gen_random_uuid(), $1, 'rls-control')`,
      [A.studioId],
    );
    expect(rls, "the control statement must fail").not.toBeNull();
    expect(rls!.code, "same SQLSTATE as a privilege denial").toBe(INSUFFICIENT_PRIVILEGE);
    expect(rls!.message, "but a DIFFERENT message").toMatch(/row-level security/i);
    expect(rls!.message).not.toMatch(/permission denied/i);
  });
});

describe("0172 — the maintenance and definition verbs are behaviourally gone", () => {
  for (const table of TABLES) {
    for (const role of CLIENT_ROLES) {
      it(`${table}: ${role} cannot TRUNCATE`, async () => {
        expectPrivilegeDenial(
          await attempt(role, `truncate table public.${table}`),
          `${role} TRUNCATE ${table}`,
        );
      });
    }

    it(`${table}: authenticated cannot LOCK the table (the MAINTAIN capability)`, async () => {
      expectPrivilegeDenial(
        await attempt("authenticated", `lock table public.${table} in access exclusive mode`),
        `authenticated LOCK ${table}`,
      );
    });
  }
});

describe("B5/0174 — service_role is NARROWED to SELECT (+ the temporary B8 postcare exception)", () => {
  for (const table of TABLES) {
    it(`${table}: service_role RETAINS SELECT`, async () => {
      const r = await adminQuery(
        `select has_table_privilege('service_role', $1, 'SELECT') p`,
        [`public.${table}`],
      );
      expect(r.rows[0].p, `service_role must retain SELECT on ${table}`).toBe(true);
    });

    it(`${table}: service_role holds NONE of INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER/MAINTAIN at table level`, async () => {
      const r = await adminQuery(
        `select ${REVOKED_VERBS.map(
          (v, i) => `has_table_privilege('service_role', $1, '${v}') p${i}`,
        ).join(", ")}`,
        [`public.${table}`],
      );
      REVOKED_VERBS.forEach((verb, i) => {
        expect(
          r.rows[0][`p${i}`],
          `service_role must NOT hold ${verb} on ${table} after 0174`,
        ).toBe(false);
      });
    });
  }

  it("service_role can no longer INSERT an appointment directly", async () => {
    const failure = await asRole("service_role", async (q) => {
      try {
        await q(
          `insert into public.appointments
             (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
              duration_minutes, status, cancellation_token_hash)
           values (gen_random_uuid(), $1, null, $2, null,
                   '2033-08-01T10:00:00Z'::timestamptz, '2033-08-01T11:00:00Z'::timestamptz,
                   60, 'confirmed', $3)`,
          [A.studioId, A.clientId, hash64()],
        );
        return null;
      } catch (e) {
        return e as { code?: string };
      }
    });
    expect(failure, "the direct insert must be refused").not.toBeNull();
    expect(failure!.code).toBe(INSUFFICIENT_PRIVILEGE);
  });

  it("the governed command layer still works — it runs as its postgres OWNER, not as service_role", async () => {
    const observed = await asRole("service_role", async (q) => {
      const r = await q(
        `select * from public.create_internal_appointment_v2(
           $1, $2, $2, $3, $4, now() + interval '40 days', $5, null, null, false)`,
        [A.studioId, A.practitionerId, A.clientId, serviceId, hash64()],
      );
      const n = await q(
        `select count(*)::int n from public.appointment_audit
          where appointment_id = $1`,
        [r.rows[0].appointment_id],
      );
      return { result: r.rows[0].result as string, audit: n.rows[0].n as number };
    });
    expect(observed.result, "the governed create must succeed").toBe("created");
    expect(observed.audit, "and emit exactly one semantic audit row").toBe(1);
  });

  it("postgres (the migration channel and table owner) is unchanged", async () => {
    for (const table of TABLES) {
      const r = await adminQuery(
        `select has_table_privilege('postgres', $1, 'INSERT') i,
                has_table_privilege('postgres', $1, 'UPDATE') u,
                has_table_privilege('postgres', $1, 'DELETE') d,
                has_table_privilege('postgres', $1, 'TRUNCATE') t`,
        [`public.${table}`],
      );
      expect(r.rows[0].i, table).toBe(true);
      expect(r.rows[0].u, table).toBe(true);
      expect(r.rows[0].d, table).toBe(true);
      expect(r.rows[0].t, table).toBe(true);
    }
  });
});

describe("0172 — PUBLIC holds no grant, and the resulting ACL is exactly SELECT-only", () => {
  for (const table of TABLES) {
    it(`${table}: PUBLIC holds no grant of any kind`, async () => {
      const r = await adminQuery(
        `select coalesce((select count(*) from pg_class c
                            join pg_namespace n on n.oid = c.relnamespace
                            cross join lateral aclexplode(c.relacl) a
                           where n.nspname='public' and c.relname=$1
                             and a.grantee = 0), 0) n`,
        [table],
      );
      expect(Number(r.rows[0].n)).toBe(0);
    });

    it(`${table}: the browser roles' ACL entries are exactly the SELECT bit`, async () => {
      const r = await adminQuery(
        `select a.grantee::regrole::text role, string_agg(a.privilege_type, ',' order by a.privilege_type) privs
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
           cross join lateral aclexplode(c.relacl) a
          where n.nspname='public' and c.relname=$1
            and a.grantee::regrole::text in ('anon','authenticated')
          group by a.grantee`,
        [table],
      );
      expect(r.rowCount, `${table}: both browser roles must still appear in the ACL`).toBe(2);
      for (const row of r.rows) {
        expect(row.privs, `${table} ${row.role} must hold SELECT and nothing else`).toBe("SELECT");
      }
    });
  }
});

describe("0172 — the policy set is exactly the intended shape", () => {
  it("appointments carries exactly one policy: appointments_member_select, SELECT-only", async () => {
    const r = await adminQuery(
      `select p.polname, p.polcmd,
              pg_get_expr(p.polqual, p.polrelid) qual,
              pg_get_expr(p.polwithcheck, p.polrelid) wc,
              (select array_agg(rolname::text order by rolname)
                 from pg_roles where oid = any(p.polroles)) roles
         from pg_policy p
         join pg_class c on c.oid = p.polrelid
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relname='appointments'
        order by p.polname`,
    );
    expect(r.rows.map((x) => x.polname)).toEqual(["appointments_member_select"]);
    expect(r.rows[0].polcmd, "'r' is SELECT").toBe("r");
    expect(r.rows[0].qual, "the membership predicate must be reused verbatim").toBe(
      "is_studio_member(studio_id)",
    );
    expect(r.rows[0].wc, "a SELECT policy has no WITH CHECK").toBeNull();
    expect(r.rows[0].roles).toEqual(["authenticated"]);
  });

  it("appointments_member_all is GONE", async () => {
    const r = await adminQuery(
      `select count(*)::int n from pg_policy p
         join pg_class c on c.oid = p.polrelid
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and p.polname = 'appointments_member_all'`,
    );
    expect(r.rows[0].n).toBe(0);
  });

  it("appointment_audit carries exactly one policy: the PRESERVED read policy", async () => {
    const r = await adminQuery(
      `select p.polname, p.polcmd, pg_get_expr(p.polqual, p.polrelid) qual
         from pg_policy p
         join pg_class c on c.oid = p.polrelid
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relname='appointment_audit'
        order by p.polname`,
    );
    expect(r.rows.map((x) => x.polname)).toEqual(["appointment_audit_member_read"]);
    expect(r.rows[0].polcmd).toBe("r");
    expect(r.rows[0].qual.replace(/\s+/g, " ").trim()).toBe(
      "is_studio_member(studio_id)",
    );
  });

  it("appointment_audit_member_insert is GONE", async () => {
    const r = await adminQuery(
      `select count(*)::int n from pg_policy p
         where p.polname = 'appointment_audit_member_insert'`,
    );
    expect(r.rows[0].n).toBe(0);
  });

  it("appointments carries NO policy granted to PUBLIC or to anon", async () => {
    const r = await adminQuery(
      `select p.polname,
              (select array_agg(rolname::text order by rolname)
                 from pg_roles where oid = any(p.polroles)) roles
         from pg_policy p
         join pg_class c on c.oid = p.polrelid
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relname='appointments'`,
    );
    for (const row of r.rows) {
      expect(row.roles, `${row.polname} must name explicit roles, not PUBLIC`).not.toBeNull();
      expect(row.roles, `${row.polname} must not include anon`).not.toContain("anon");
    }
  });

  it("RLS is still ENABLED on both tables", async () => {
    const r = await adminQuery(
      `select c.relname, c.relrowsecurity
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname='public' and c.relname = any($1) order by c.relname`,
      [[...TABLES]],
    );
    expect(r.rowCount).toBe(2);
    for (const row of r.rows) expect(row.relrowsecurity, row.relname).toBe(true);
  });
});

describe("0172 — the boundary's known edge: FK referential actions still reach appointments", () => {

  it("the delete actions on appointments' FKs are exactly as measured", async () => {
    const r = await adminQuery(
      `select conname, confdeltype
         from pg_constraint
        where conrelid='public.appointments'::regclass and contype='f'
        order by conname`,
    );
    expect(Object.fromEntries(r.rows.map((x) => [x.conname, x.confdeltype]))).toEqual({
      appointments_client_same_studio_fk: "c",
      appointments_practitioner_same_studio_fk: "n",
      appointments_rescheduled_from_appointment_id_fkey: "n",
      appointments_rescheduled_to_appointment_id_fkey: "n",
      appointments_service_same_studio_fk: "n",
      appointments_studio_id_fkey: "c",
      appointments_created_by_practitioner_same_studio_fk: "r",
      appointments_cancelled_by_practitioner_same_studio_fk: "r",
      appointments_outside_availability_authorizer_same_studio_fk: "r",
      appointments_created_by_receptionist_same_studio_fk: "r",
      appointments_cancelled_by_receptionist_same_studio_fk: "r",
    });
  });

  it("the two CASCADE parents are NOT member-deletable, so no member can delete an appointment row", async () => {
    const r = await adminQuery(
      `select c.relname, count(*) filter (where p.polcmd in ('d','*'))::int del_policies
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         left join pg_policy p on p.polrelid = c.oid
        where n.nspname='public' and c.relname in ('clients','studios')
        group by c.relname order by c.relname`,
    );
    expect(r.rowCount).toBe(2);
    for (const row of r.rows) {
      expect(row.del_policies, `${row.relname} must have no DELETE-capable policy`).toBe(0);
    }
  });

  it("a member can NO LONGER null appointments.service_id by deleting the service (0173 GROUP 5)", async () => {
    const s = await adminQuery(
      `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
       values (gen_random_uuid(), $1, 'b3-fk-residue', 60, 0, true) returning id`,
      [A.studioId],
    );
    const serviceId = s.rows[0].id as string;
    const a = await adminQuery(
      `insert into public.appointments
         (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
          duration_minutes, status, cancellation_token_hash)
       values (gen_random_uuid(), $1, null, $2, $3,
               '2033-11-01T10:00:00Z'::timestamptz, '2033-11-01T11:00:00Z'::timestamptz,
               60, 'confirmed', $4)
       returning id`,
      [A.studioId, A.clientId, serviceId, hash64()],
    );
    const targetId = a.rows[0].id as string;

    const nulled = await asRole("authenticated", async (q) => {
      await q(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: A.userId, role: "authenticated" }),
      ]);
      let direct: string | null = null;
      try {
        await q(`update public.appointments set service_id = null where id = $1`, [targetId]);
      } catch (e) {
        direct = (e as { code?: string }).code ?? null;
      }
      return direct;
    });
    expect(nulled, "the DIRECT update must still be refused by privilege").toBe(
      INSUFFICIENT_PRIVILEGE,
    );

    const after = await asRole("authenticated", async (q) => {
      await q(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: A.userId, role: "authenticated" }),
      ]);
      let parent: string | null = null;
      try {
        await q(`delete from public.services where id = $1`, [serviceId]);
      } catch (e) {
        parent = (e as { code?: string }).code ?? null;
      }
      return parent;
    });
    expect(
      after,
      "0173 GROUP 5 revoked DELETE on services, so the parent delete is refused at the privilege layer",
    ).toBe(INSUFFICIENT_PRIVILEGE);

    const lineage = await adminQuery(
      `select service_id from public.appointments where id = $1`,
      [targetId],
    );
    expect(lineage.rows[0].service_id, "appointment lineage intact").toBe(
      serviceId,
    );

    await adminQuery(`delete from public.appointments where id = $1`, [targetId]);
    await adminQuery(`delete from public.services where id = $1`, [serviceId]);
  });
});

describe("0172 — no trigger or function drift", () => {
  it("snapshot_appointment_buffer still EXISTS (that it was not replaced is proven by the source test)", async () => {
    const r = await adminQuery(
      `select count(*)::int n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
        where ns.nspname='public' and p.proname='snapshot_appointment_buffer'`,
    );
    expect(r.rows[0].n).toBeGreaterThan(0);
  });

  it("both tables keep EXACTLY the non-internal triggers they had", async () => {
    const r = await adminQuery(
      `select c.relname t, count(*)::int n
         from pg_trigger g join pg_class c on c.oid = g.tgrelid
         join pg_namespace ns on ns.oid = c.relnamespace
        where ns.nspname='public' and not g.tgisinternal and c.relname = any($1)
        group by c.relname order by c.relname`,
      [[...TABLES]],
    );
    const byTable = Object.fromEntries(r.rows.map((x) => [x.t, x.n]));
    const apptTriggers = await adminQuery(
      `select g.tgname from pg_trigger g
        where g.tgrelid = 'public.appointments'::regclass and not g.tgisinternal
        order by g.tgname`,
    );
    expect(apptTriggers.rows.map((x) => x.tgname as string)).toEqual([
      "appointments_enforce_buffer_trg",
      "appointments_enforce_transition_trg",
      "appointments_set_capacity_enabled_trg",
      "appointments_set_updated_at_trg",
      "appointments_snapshot_buffer_trg",
      "appointments_sync_calendar_reservation_trg",
      "appointments_sync_version_bump_trg",
      "appointments_zzz_outbound_enqueue_delete_trg",
      "appointments_zzz_outbound_enqueue_trg",
    ]);
    expect(byTable.appointments, "appointments non-internal triggers").toBe(9);
    expect(byTable.appointment_audit ?? 0, "appointment_audit non-internal triggers").toBe(2);

    const named = await adminQuery(
      `select g.tgname from pg_trigger g
        where g.tgrelid = 'public.appointment_audit'::regclass and not g.tgisinternal
        order by g.tgname`,
    );
    expect(named.rows.map((x) => x.tgname)).toEqual([
      "appointment_audit_append_only",
      "appointment_audit_derive_trusted_fields_trg",
    ]);
  });

  it("is_studio_member was not rewritten and is still authenticated-executable", async () => {
    const r = await adminQuery(
      `select p.prosecdef, p.provolatile,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') a
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname='public' and p.proname='is_studio_member'`,
    );
    expect(r.rowCount).toBe(1);
    expect(r.rows[0].prosecdef, "security definer").toBe(true);
    expect(r.rows[0].provolatile, "stable").toBe("s");
    expect(r.rows[0].a, "the replacement policy depends on this EXECUTE grant").toBe(true);
  });
});
