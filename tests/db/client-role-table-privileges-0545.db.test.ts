import { afterAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { adminQuery, closePool, resolveLocalDbUrl } from "./helpers/harness";

// Known limitation L19(a) and L20. Supabase's default privileges give anon and authenticated every table privilege at create
// time, including TRUNCATE, REFERENCES, TRIGGER and MAINTAIN. TRUNCATE ignores row-level security and fires no row trigger.
// PostgREST has no TRUNCATE or DDL verb, so these are defence in depth rather than a reachable hole, but no browser role needs
// any of them. Row privileges (SELECT, INSERT, UPDATE, DELETE) are decided table by table elsewhere and are not touched here.
afterAll(closePool);

const CLIENT_ROLES = ["anon", "authenticated"] as const;
const ROW_PRIVILEGES = new Set(["SELECT", "INSERT", "UPDATE", "DELETE"]);
const L20_CLINICAL = ["sessions", "session_blocks", "electrolysis_entries", "laser_entries"];

async function clientRoleNonRowPrivileges(): Promise<string[]> {
  // aclexplode reads the stored ACL, so a privilege type added by a later PostgreSQL release is reported too, not only the four named.
  const { rows } = await adminQuery(
    `select c.relname || ' ' || r.rolname || ' ' || a.privilege_type as g
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       cross join lateral aclexplode(c.relacl) a
       join pg_roles r on r.oid = a.grantee
      where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and r.rolname = any($1::text[])
      order by 1`,
    [CLIENT_ROLES],
  );
  return rows.map((r: { g: string }) => r.g).filter((g: string) => !ROW_PRIVILEGES.has(g.split(" ")[2]));
}

describe("0545: browser roles hold no table privilege beyond row access", () => {
  it("the census reads real grants: browser roles do hold row privileges on public tables", async () => {
    const { rows } = await adminQuery(
      `select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r' and has_table_privilege('authenticated', c.oid, 'SELECT')`,
    );
    expect(rows[0].n).toBeGreaterThan(50);
  });

  it("anon and authenticated hold no TRUNCATE, REFERENCES, TRIGGER, MAINTAIN or any other non-row privilege on any public table", async () => {
    expect(await clientRoleNonRowPrivileges()).toEqual([]);
  });

  it("the effective check agrees, including privileges held through PUBLIC or a role membership", async () => {
    const { rows } = await adminQuery(
      `select c.relname || ' ' || r || ' ' || p as g
         from pg_class c join pg_namespace n on n.oid = c.relnamespace,
              unnest($1::text[]) r, unnest(array['TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
        where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f') and has_table_privilege(r, c.oid, p)
        order by 1`,
      [CLIENT_ROLES],
    );
    expect(rows.map((x: { g: string }) => x.g)).toEqual([]);
  });

  it("L20: service_role holds no TRIGGER on the four lineage-guarded clinical tables", async () => {
    const { rows } = await adminQuery(
      `select t from unnest($1::text[]) t where has_table_privilege('service_role', ('public.' || t)::regclass, 'TRIGGER')`,
      [L20_CLINICAL],
    );
    expect(rows.map((x: { t: string }) => x.t)).toEqual([]);
  });

  it("a table created after 0545 does not re-acquire them through default privileges, and keeps its row privileges", async () => {
    const c = new Client({ connectionString: resolveLocalDbUrl() });
    await c.connect();
    try {
      await c.query("begin");
      await c.query("create table public.zz_privilege_drift_probe (id int primary key)");
      const { rows } = await c.query(
        `select r, p, has_table_privilege(r, 'public.zz_privilege_drift_probe', p) as has
           from unnest(array['anon','authenticated']) r,
                unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p`,
      );
      const held = rows.filter((x: { has: boolean }) => x.has).map((x: { r: string; p: string }) => `${x.r} ${x.p}`).sort();
      expect(held).toEqual(
        ["anon DELETE", "anon INSERT", "anon SELECT", "anon UPDATE", "authenticated DELETE", "authenticated INSERT", "authenticated SELECT", "authenticated UPDATE"].sort(),
      );
    } finally {
      await c.query("rollback");
      await c.end();
    }
  });
});
