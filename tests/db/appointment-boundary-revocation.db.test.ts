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

// ===========================================================================
// APPOINTMENT BOUNDARY B3 — migration 0172 behavioural proof, fresh chain.
// ===========================================================================
//
// The cutover: `anon` and `authenticated` keep SELECT on `public.appointments`
// and `public.appointment_audit` and lose every write and maintenance verb.
// Every appointment write must now go through a service_role command.
//
// THREE TRAPS THIS SUITE IS BUILT AROUND — none of them optional.
//
// 1. A ZERO-ROW WRITE LOOKS LIKE SUCCESS. If a privilege were still granted, an
//    UPDATE/DELETE whose predicate matches nothing returns rowCount 0 and NO
//    error — indistinguishable from a policy refusal, and a silent pass. Every
//    probe below therefore uses a predicate matching NO rows: with the privilege
//    retained the statement SUCCEEDS and the test fails. This exact vacuous pass
//    has bitten this codebase four times.
//
// 2. `42501` DOES NOT MEAN "PRIVILEGE". An RLS WITH CHECK violation raises
//    SQLSTATE 42501 too — measured on this stack:
//        privilege denial -> `permission denied for table appointments`
//        RLS denial       -> `new row violates row-level security policy for ...`
//    The SQLSTATE alone cannot tell them apart, so every INSERT refusal below
//    asserts the MESSAGE as well and explicitly rejects /row-level security/i.
//    Without that discriminator this suite would pass unchanged on a database
//    where 0172 had never been applied.
//
// 3. `asRole()` ALWAYS ROLLS BACK (helpers/harness.ts). Assert the SQLSTATE,
//    never a row count, and never treat absence of rows as proof of refusal.

const INSUFFICIENT_PRIVILEGE = "42501";
const NO_SUCH_ROW = "00000000-0000-0000-0000-000000000000";

const TABLES = ["appointments", "appointment_audit"] as const;
const CLIENT_ROLES = ["anon", "authenticated"] as const;

const AUDIT_COLUMN_GRANT_0519 = [
  "action",
  "actor_id",
  "actor_practitioner_id",
  "actor_receptionist_id",
  "actor_role",
  "actor_type",
  "appointment_id",
  "created_at",
  "details",
  "id",
  "studio_id",
] as const;
const AUDIT_WITHHELD_0519 = ["actor_display_name"] as const;

const columnGrantOnly = (table: string, role: string) =>
  table === "appointment_audit" && role === "authenticated";

/** Every verb 0172 revokes. SELECT is deliberately absent. */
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

/** Run a statement under an explicit role and report how it failed, or null. */
async function attempt(
  role: (typeof CLIENT_ROLES)[number] | "service_role",
  sql: string,
  params: unknown[] = [],
): Promise<Failure | null> {
  try {
    await asRole(role, (q) => q(sql, params));
    return null; // the statement SUCCEEDED — for a zero-row predicate that is the failure mode
  } catch (e) {
    const err = e as { code?: string; message?: string };
    return { code: err.code ?? null, message: err.message ?? "" };
  }
}

/** Same, but as a real logged-in studio member so RLS predicates evaluate TRUE. */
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

/**
 * The discriminator from trap 2. A privilege refusal, and provably NOT an RLS
 * refusal that happens to share the SQLSTATE.
 */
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

  // B5/0174: the governed-path positive control drives the REAL booking
  // command, which needs a real active service.
  const svc = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, active)
     values (gen_random_uuid(), $1, 'B3 boundary service', 60, true)
     returning id`,
    [A.studioId],
  );
  serviceId = svc.rows[0].id as string;

  // A real appointment + audit row, written through the admin path, so the
  // SELECT-retention proofs below have something to actually read. If the
  // replacement policy narrowed the predicate these would return zero rows.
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
  // MANDATORY, not hygiene. `attemptAsUser` goes through asUser, which COMMITS
  // on success (harness.ts) — unlike asRole, which always rolls back. Every
  // attemptAsUser probe below EXPECTS to fail, so nothing normally commits; but
  // on a database where 0172 was NOT applied those probes SUCCEED and commit,
  // leaving forged appointments and forged audit rows permanently in the shared
  // local stack. That is precisely the run where an engineer is debugging, and
  // the pollution would outlive the red test. Clean up unconditionally.
  // B5/0174: appointment_audit is structurally append-only, so even the
  // superuser harness cannot DELETE from it directly. `purgeAppointmentAudit`
  // is the owner-only fixture bypass (it disables the append-only trigger,
  // deletes, re-enables) and exists nowhere outside the test harness.
  await purgeAppointmentAudit(A.studioId);
  await adminQuery(`delete from public.appointments where studio_id = $1`, [A.studioId]);
  await closePool();
});

// ---------------------------------------------------------------------------
// T1.1 — the ACL itself
// ---------------------------------------------------------------------------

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
  // If this server were pre-PostgreSQL 17, has_table_privilege(...,'MAINTAIN')
  // would ERROR rather than return false — and a suite that only asserted
  // `false` could never tell "revoked" from "unsupported". Production measured
  // MAINTAIN PRESENT, so it must be measurable here for the revoke to be proven.
  it("the server is PostgreSQL 17+ and MAINTAIN is a recognised table privilege", async () => {
    const v = await adminQuery(`select current_setting('server_version_num')::int n`);
    expect(v.rows[0].n, "MAINTAIN requires PostgreSQL 17+").toBeGreaterThanOrEqual(170000);

    // Positive control: a role that DOES hold MAINTAIN reads true, proving the
    // false readings above are a revocation and not a probe that always says no.
    //
    // B5/0174 moved this control off service_role, which no longer holds
    // MAINTAIN on either appointment table (0174 GROUP 10.1 / 10.3). `postgres`
    // — the table owner and migration channel — still does, and is deliberately
    // out of scope for the whole B-series, so it is the stable control.
    const control = await adminQuery(
      `select has_table_privilege('postgres','public.appointments','MAINTAIN') p`,
    );
    expect(control.rows[0].p, "postgres must still hold MAINTAIN").toBe(true);
  });
});

// ---------------------------------------------------------------------------
// T1.2 — SELECT is retained
// ---------------------------------------------------------------------------

describe("0172 — SELECT is RETAINED on both tables for both browser roles", () => {
  for (const table of TABLES) {
    for (const role of CLIENT_ROLES) {
      it(`${table}: ${role} still holds the SELECT privilege`, async () => {
        const r = await adminQuery(`select has_table_privilege($1, $2, 'SELECT') p`, [
          role,
          `public.${table}`,
        ]);
        expect(r.rows[0].p).toBe(!columnGrantOnly(table, role));
        if (!columnGrantOnly(table, role)) return;
        // Constraint: 0519 swaps authenticated's table SELECT for a column grant that withholds the staff name snapshot.
        const cols = await adminQuery(
          `select c, has_column_privilege($1, $2, c, 'SELECT') p
             from unnest($3::text[]) c`,
          [role, `public.${table}`, [...AUDIT_COLUMN_GRANT_0519, ...AUDIT_WITHHELD_0519]],
        );
        const readable = cols.rows.filter((x) => x.p).map((x) => x.c).sort();
        expect(readable).toEqual([...AUDIT_COLUMN_GRANT_0519]);
      });

      it(`${table}: a ${role} SELECT statement is not refused at the privilege layer`, async () => {
        // RLS may legitimately return zero rows; this asserts only that the
        // statement RUNS. A `revoke all` slip would refuse it outright.
        expect(await attempt(role, `select count(*) from public.${table}`)).toBeNull();
      });
    }
  }

  it("a real studio member can still READ their own appointment", async () => {
    // The two-way self-test for GROUP 3: if appointments_member_select had
    // narrowed or dropped the is_studio_member predicate this returns 0 rows.
    const r = await asUser(A.userId, (q) =>
      q(`select id from public.appointments where id = $1`, [apptId]),
    );
    expect(r.rowCount, "the replacement SELECT policy must preserve member reads").toBe(1);
  });

  it("a real studio member can still READ the appointment's audit trail", async () => {
    // appointment_audit_member_read reaches the studio through a subquery ON
    // appointments, so it is filtered by the appointments SELECT policy too.
    // This proves the replacement policy kept that transitive path alive.
    const r = await asUser(A.userId, (q) =>
      q(`select id, action from public.appointment_audit where appointment_id = $1`, [apptId]),
    );
    expect(r.rowCount, "the audit read path is transitively coupled to GROUP 3").toBe(1);
    expect(r.rows[0].action).toBe("created");
  });
});

// ---------------------------------------------------------------------------
// T1.3 / T1.4 — zero-row UPDATE and DELETE probes
// ---------------------------------------------------------------------------

describe("0172 — UPDATE and DELETE are refused by PRIVILEGE, not by a zero-row result", () => {
  for (const table of TABLES) {
    for (const role of CLIENT_ROLES) {
      it(`${table}: a no-row UPDATE as ${role} raises 42501, not a silent rowCount 0`, async () => {
        // The predicate matches nothing. With the privilege granted this would
        // return rowCount 0 and NO error, and `attempt` would return null.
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

// ---------------------------------------------------------------------------
// T1.5 — the INSERT refusal, with the mandatory message discriminator
// ---------------------------------------------------------------------------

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
    // This is the case the old posture allowed. RLS WITH CHECK
    // is_studio_member(A) would have PASSED here: same studio, active owner.
    // Under 0172 the statement never reaches RLS at all.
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
    // 0010's appointment_audit_member_insert actively PERMITTED this: the
    // member's own appointment satisfied the WITH CHECK subquery. Both the
    // privilege and the policy are gone.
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
    // Targets the REAL row, so RLS is not what stops it. Before 0172 these
    // returned rowCount 0 (RLS default-deny, no UPDATE/DELETE policy); now they
    // are refused outright.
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

    // ...and the row is durably intact.
    const surviving = await adminQuery(
      `select action from public.appointment_audit where id = $1`,
      [auditId],
    );
    // Guarded: if both writes had succeeded and committed, rows[0] is undefined
    // and an unguarded property read would die with a TypeError instead of
    // reporting the actual defect.
    expect(surviving.rowCount, "the audit row must still exist").toBe(1);
    expect(surviving.rows[0].action).toBe("created");
  });

  it("the message discriminator is not vacuous — an RLS refusal really does read differently", async () => {
    // Negative control for trap 2. `clients` still carries a member FOR ALL
    // policy and an authenticated INSERT grant, so an out-of-studio insert is
    // refused by RLS with the SAME SQLSTATE and a DIFFERENT message. If this
    // ever stops holding, expectPrivilegeDenial() has lost its power to
    // distinguish and every proof above weakens to an ACL restatement.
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

// ---------------------------------------------------------------------------
// T1.6 — TRUNCATE, REFERENCES, TRIGGER, MAINTAIN behaviourally
// ---------------------------------------------------------------------------

describe("0172 — the maintenance and definition verbs are behaviourally gone", () => {
  for (const table of TABLES) {
    for (const role of CLIENT_ROLES) {
      it(`${table}: ${role} cannot TRUNCATE`, async () => {
        // TRUNCATE is not filtered by RLS at all, so this can only ever be a
        // privilege refusal. Note the blast radius differs per table: with the
        // grant restored, `appointment_audit` really would be EMPTIED, while
        // `appointments` raises 0A000 first (appointment_audit's FK references
        // it). 42501 here proves the privilege check fires before either.
        expectPrivilegeDenial(
          await attempt(role, `truncate table public.${table}`),
          `${role} TRUNCATE ${table}`,
        );
      });
    }

    it(`${table}: authenticated cannot LOCK the table (the MAINTAIN capability)`, async () => {
      // LOCK TABLE is the reachable expression of MAINTAIN: pre-17 it needed
      // one of several verbs, and on 17+ MAINTAIN alone confers it. With
      // `arwdDxtm` this succeeded silently and could stall the command layer.
      expectPrivilegeDenial(
        await attempt("authenticated", `lock table public.${table} in access exclusive mode`),
        `authenticated LOCK ${table}`,
      );
    });
  }
});

// ---------------------------------------------------------------------------
// T1.7 — service_role is untouched
// ---------------------------------------------------------------------------

// B5/0174 REPLACED THIS BLOCK'S PREMISE, DELIBERATELY.
//
// 0172 left service_role holding `arwdDxtm` on both tables and this suite
// asserted that as a FEATURE — "the command layer runs as it". That was true of
// B3 and it is no longer true of the program: 0174 GROUP 10 narrows
// service_role to SELECT on both tables, plus one temporary column-level UPDATE
// grant that B8/0177 removes.
//
// The old assertion is not merely relaxed here — it is INVERTED, because
// leaving it as "retains every verb" and marking it skipped would have left the
// suite claiming a posture the schema no longer has.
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
    // The end-to-end point of the whole programme, restated for B5: removing
    // service_role's table DML does NOT disable the commands, because a
    // SECURITY DEFINER function executes with its owner's privileges. Without
    // this positive control the block above would pass equally well on a
    // database where appointments had simply stopped working.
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

// ---------------------------------------------------------------------------
// T1.8 — PUBLIC holds nothing, and the ACL shape is exactly as intended
// ---------------------------------------------------------------------------

describe("0172 — PUBLIC holds no grant, and the resulting ACL is exactly SELECT-only", () => {
  for (const table of TABLES) {
    it(`${table}: PUBLIC holds no grant of any kind`, async () => {
      // aclexplode(grantee = 0) is PUBLIC. Note it reads 0 rows both when PUBLIC
      // has no grant AND when relacl IS NULL, so the ACL shape test below is
      // what actually proves the ACL is populated.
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
      // Reads the ACL directly rather than asking has_table_privilege seven
      // times, so an UNEXPECTED privilege — one nobody thought to name — also
      // fails this test.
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
      const tableRoles = CLIENT_ROLES.filter((role) => !columnGrantOnly(table, role));
      expect(r.rows.map((row) => row.role).sort(), `${table}: browser roles in the table ACL`).toEqual([...tableRoles]);
      for (const row of r.rows) {
        expect(row.privs, `${table} ${row.role} must hold SELECT and nothing else`).toBe("SELECT");
      }
      if (table !== "appointment_audit") return;
      const cols = await adminQuery(
        `select a.attname::text col, string_agg(x.privilege_type, ',' order by x.privilege_type) privs
           from pg_attribute a
           cross join lateral aclexplode(a.attacl) x
          where a.attrelid = 'public.appointment_audit'::regclass
            and x.grantee::regrole::text = 'authenticated'
          group by a.attname`,
      );
      expect(cols.rows.map((row) => row.col).sort()).toEqual([...AUDIT_COLUMN_GRANT_0519]);
      for (const row of cols.rows) expect(row.privs, `authenticated on ${row.col}`).toBe("SELECT");
    });
  }
});

// ---------------------------------------------------------------------------
// T1.9 — the policy set has exactly the intended shape
// ---------------------------------------------------------------------------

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
    // B5/0174 REWROTE this predicate onto the row's own studio_id. The old
    // form reached the tenant THROUGH the appointment, which silently drops
    // every orphaned row once appointment_id may be NULL — NULL is not IN
    // anything — so the parent-delete durability 0174 buys would have been
    // invisible to the only role that should see it.
    //
    // Still pinned to the EXACT normalised text: /is_studio_member/ alone would
    // also match a predicate widened to `... OR true`.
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
    // `anon` KEEPS the SELECT table grant (0172 never names SELECT) but after
    // GROUP 3 there is no policy it can satisfy, so it reads zero rows — the
    // same zero it read before, when appointments_member_all evaluated
    // is_studio_member() to false for a null auth.uid().
    //
    // That combination is a latent hazard worth pinning: if a future feature
    // ever adds a permissive `TO public` SELECT policy here, the retained anon
    // grant turns it straight into unauthenticated PostgREST access to every
    // studio's schedule, with no second gate. This test is that tripwire.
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
      // polroles = {0} (PUBLIC) surfaces as a null array from pg_roles.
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

// ---------------------------------------------------------------------------
// T1.11 — THE RESIDUE 0172 DOES NOT CLOSE, measured rather than assumed
// ---------------------------------------------------------------------------

describe("0172 — the boundary's known edge: FK referential actions still reach appointments", () => {
  // A referential action runs as the CONSTRAINT's owner, not as the caller, and
  // consults neither the table ACL nor RLS (appointments is not FORCE RLS). So a
  // member who may DELETE a PARENT row can still cause a write to appointments
  // without ever holding a privilege on it.
  //
  // This is NOT closed by 0172 and is deliberately out of its scope: closing it
  // means changing grants or FK actions on OTHER tables (`services`,
  // `practitioners`), and 0172's whole value is being exactly two tables wide.
  // It is pinned HERE, measured, so the boundary's real shape is recorded and a
  // silent widening — a new CASCADE, or a delete policy appearing on `clients` —
  // fails a test instead of going unnoticed.

  it("the delete actions on appointments' FKs are exactly as measured", async () => {
    const r = await adminQuery(
      `select conname, confdeltype
         from pg_constraint
        where conrelid='public.appointments'::regclass and contype='f'
        order by conname`,
    );
    // c = CASCADE, n = SET NULL, r = RESTRICT. A new 'c' on a parent a member
    // can delete would turn "a column is nulled" into "the appointment row
    // disappears".
    //
    // B5/0174 added THREE practitioner-attribution FKs, all RESTRICT. The
    // asymmetry against `appointments_practitioner_same_studio_fk` ('n') is
    // deliberate and is the whole durability argument: the ASSIGNED
    // practitioner is current operational state and may be vacated, but who
    // CREATED, who CANCELLED and who AUTHORISED an override is history and may
    // not be silently nulled to make a practitioner delete convenient.
    expect(Object.fromEntries(r.rows.map((x) => [x.conname, x.confdeltype]))).toEqual({
      appointments_client_same_studio_fk: "c",
      appointments_practitioner_same_studio_fk: "n",
      appointments_rescheduled_from_appointment_id_fkey: "n",
      appointments_rescheduled_to_appointment_id_fkey: "n",
      appointments_service_same_studio_fk: "n",
      appointments_studio_id_fkey: "c",
      // B5 / 0174
      appointments_created_by_practitioner_same_studio_fk: "r",
      appointments_cancelled_by_practitioner_same_studio_fk: "r",
      appointments_outside_availability_authorizer_same_studio_fk: "r",
      // 0220: the receptionist twins, RESTRICT for the same reason.
      appointments_created_by_receptionist_same_studio_fk: "r",
      appointments_cancelled_by_receptionist_same_studio_fk: "r",
    });
  });

  it("the two CASCADE parents are NOT member-deletable, so no member can delete an appointment row", async () => {
    // This is the load-bearing half. `clients` and `studios` cascade-delete
    // appointments, but neither carries a DELETE policy, so RLS default-denies
    // the parent delete and the cascade is unreachable. If a delete policy ever
    // appears on either, a member gains indirect row deletion on appointments.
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

  // SUPERSEDED BY B4 / MIGRATION 0173 (GROUP 5).
  //
  // When B3 shipped, this assertion read "a member CAN still null
  // appointments.service_id by deleting the service — recorded, not fixed", and
  // that was the truth at 0172: L23 was documented, deliberately left open, and
  // pinned here so it could not be forgotten.
  //
  // 0173's GROUP 5 closed it — `revoke delete on public.services from anon, authenticated`
  // plus the 0087-style policy split. The reproduction below therefore now
  // stops at the member's DELETE, and this test asserts the CLOSURE instead of
  // the hazard. It is deliberately kept in this file rather than deleted: the
  // direct-vs-indirect contrast is what makes the boundary comprehensible, and
  // a future migration that re-granted parent DELETE would light this up right
  // next to the revocations it belongs with.
  //
  // 0172 itself is untouched by B4 — not one byte. The full L23 treatment,
  // including the two-way self-test that proves the hazard was real before
  // GROUP 5, lives in tests/db/appointment-parent-delete-boundary.db.test.ts.
  it("a member can NO LONGER null appointments.service_id by deleting the service (0173 GROUP 5)", async () => {
    // Reproduced end to end, then rolled back. asUser COMMITS on success, so
    // this runs through asRole (which always rolls back) with a member identity
    // supplied explicitly.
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
      // The direct route is refused...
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

    // ...and after 0173's GROUP 5 the INDIRECT route is refused too. Separate
    // transaction: the failed statement above aborts its own.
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

    // The lineage survived: the FK's ON DELETE SET NULL never fired, because
    // the delete that would have triggered it never happened.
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

// ---------------------------------------------------------------------------
// T1.10 — nothing else drifted
// ---------------------------------------------------------------------------

describe("0172 — no trigger or function drift", () => {
  it("snapshot_appointment_buffer still EXISTS (that it was not replaced is proven by the source test)", async () => {
    // The standing prohibition: production's copy carries out-of-band behaviour
    // that exists in no migration here. 0172 contains no function statement at
    // all, so the function's presence is asserted, never its body.
    const r = await adminQuery(
      `select count(*)::int n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
        where ns.nspname='public' and p.proname='snapshot_appointment_buffer'`,
    );
    expect(r.rows[0].n).toBeGreaterThan(0);
  });

  it("both tables keep EXACTLY the non-internal triggers they had", async () => {
    // Pinned to the exact count, not `> 0`. A `toBeGreaterThan(0)` here would
    // still pass after six of the seven were dropped, while reporting "no
    // trigger drift" — and appointment_audit would not be covered at all,
    // because it has none and its key would simply be undefined.
    const r = await adminQuery(
      `select c.relname t, count(*)::int n
         from pg_trigger g join pg_class c on c.oid = g.tgrelid
         join pg_namespace ns on ns.oid = c.relnamespace
        where ns.nspname='public' and not g.tgisinternal and c.relname = any($1)
        group by c.relname order by c.relname`,
      [[...TABLES]],
    );
    const byTable = Object.fromEntries(r.rows.map((x) => [x.t, x.n]));
    // B6 / 0175 UPGRADED FROM A COUNT TO A NAMED SET.
    //
    // This asserted `appointments === 7`. B6 legitimately adds two triggers, and
    // bumping 7 -> 9 would have kept the weakest possible form of the guard: a
    // count cannot tell an intended addition from a swap, and cannot say which
    // trigger vanished. Since the property being protected is "no trigger drift
    // on the security-relevant tables", the identities are named — exactly as
    // this same test already does for appointment_audit below.
    const apptTriggers = await adminQuery(
      `select g.tgname from pg_trigger g
        where g.tgrelid = 'public.appointments'::regclass and not g.tgisinternal
        order by g.tgname`,
    );
    expect(apptTriggers.rows.map((x) => x.tgname as string)).toEqual([
      "appointments_clear_awaiting_first_booking", // 0470: clears the Portal signup workflow marker for this client.
      "appointments_enforce_buffer_trg",
      // B6 / 0175: refuses illegal lifecycle edges. Writes no audit row.
      "appointments_enforce_transition_trg",
      "appointments_require_new_booking_card",
      "appointments_set_capacity_enabled_trg",
      // B6 / 0175: DB-authoritative updated_at. Writes no audit row.
      "appointments_set_updated_at_trg",
      "appointments_snapshot_buffer_trg",
      "appointments_sync_calendar_reservation_trg",
      "appointments_sync_version_bump_trg",
      "appointments_zzz_outbound_enqueue_delete_trg",
      "appointments_zzz_outbound_enqueue_trg",
      "closed_studio_takes_no_booking", // 0632 refuses new appointments at a closed studio.
      // 0387 (paid studio signup): refuses a NEW appointment while the studio's Hone subscription is canceled or seven days unpaid. Insert only;
      // existing appointments stay readable and editable. Writes no audit row.
      "subscription_allows_new_booking",
    ]);
    expect(byTable.appointments, "appointments non-internal triggers").toBe(13);
    // B5/0174 added EXACTLY TWO triggers to appointment_audit, and they are
    // named here rather than counted loosely so a third one cannot arrive
    // unnoticed. Neither writes an audit EVENT — one derives trusted FIELDS at
    // INSERT, the other refuses mutation. `appointments` is deliberately
    // unchanged at 7: 0174 adds no trigger to it at all.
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
