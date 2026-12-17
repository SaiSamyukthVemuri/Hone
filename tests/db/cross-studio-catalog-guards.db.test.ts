import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";
afterAll(async () => {
  await closePool();
});
type Pol = { tablename: string; policyname: string; cmd: string; roles: string; qual: string | null; with_check: string | null };
async function writePolicies(): Promise<Pol[]> {
  const r = await adminQuery(
    `select p.tablename, p.policyname, p.cmd, p.roles::text as roles, p.qual, p.with_check
       from pg_policies p
      where p.schemaname = 'public' and p.cmd in ('INSERT','UPDATE','DELETE','ALL')`,
  );
  return r.rows as Pol[];
}
const SCOPED = /is_studio_member|is_studio_owner|can_use_client_legal_identity|member_owns_scoped_timed_block|session_is_visible|auth\.uid\(\)/i;
const scopedText = (p: Pol) =>
  `${p.qual ?? ""} ${p.with_check ?? ""}`.replace(/auth\.uid\(\)\s+is\s+not\s+null/gi, "").replace(/\(\s*select\s+auth\.uid\(\)\s*\)\s+is\s+not\s+null/gi, "");
const requiresOwnerOnly = (p: Pol) => {
  const t = `${p.qual ?? ""} ${p.with_check ?? ""}`;
  return /is_studio_owner|role\s*=\s*'owner'/i.test(t) && !/is_studio_member/i.test(t);
};
describe("HON-44 catalog: every authenticated write policy is scoped to the caller's studio or identity", () => {
  it("no write policy on a tenant table is unscoped (true / no studio or identity term)", async () => {
    const all = await writePolicies();
    expect(all.length).toBeGreaterThan(20);
    const offenders = all
      .filter((p) => !SCOPED.test(scopedText(p)))
      .map((p) => `${p.tablename}.${p.policyname} (${p.cmd})`);
    expect(offenders).toEqual([]);
  });
  it("an anonymous-reachable write policy can never match an anonymous caller (0391 retired the two public sign-up inserts)", async () => {
    const anon = (await writePolicies()).filter((p) => /\banon\b|\{\}|public/.test(p.roles));
    const offenders = anon
      .filter((p) => !/auth\.uid\(\)|is_studio_owner|is_studio_member|member_owns_scoped_timed_block/i.test(`${p.qual ?? ""} ${p.with_check ?? ""}`))
      .map((p) => `${p.tablename}.${p.policyname} (${p.cmd})`);
    expect(offenders).toEqual([]);
  });
});
const OWNER_ONLY_WRITE_TABLES = [
  "studios",
  "services",
  "consent_form_templates",
  "client_pricing",
  "pending_invitations",
  "studio_availability_default",
  "studio_availability_overrides",
  "studio_blockouts",
  "studio_onboarding",
  "studio_tracking_providers",
  "import_batches",
  "imported_treatment_memories",
];
describe("HON-44 catalog: owner-only-by-design tables have no member-level write policy", () => {
  it.each(OWNER_ONLY_WRITE_TABLES)("%s: has write policies and every one requires ownership", async (table) => {
    const exists = await adminQuery(`select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = $1`, [table]);
    expect(exists.rowCount).toBe(1);
    const pols = (await writePolicies()).filter((p) => p.tablename === table);
    expect(pols.length).toBeGreaterThan(0);
    const nonOwner = pols.filter((p) => !requiresOwnerOnly(p)).map((p) => `${p.policyname} (${p.cmd})`);
    expect(nonOwner).toEqual([]);
  });
});
describe("HON-44 catalog: exposed SECURITY DEFINER functions are bound to an identity", () => {
  it("every non-trigger definer function executable by anon or authenticated references auth.uid()/auth.jwt() directly or through a helper (two levels)", async () => {
    const r = await adminQuery(
      `with fn as (
         select p.oid, p.proname, p.prosrc, p.prosecdef, p.prorettype::regtype::text as ret, n.nspname,
                has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as auth
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname not in ('pg_catalog','information_schema','pg_toast') and p.prokind = 'f'),
       base as (select proname from fn where prosrc ~* 'auth\\.uid\\(\\)|auth\\.jwt\\(\\)|request\\.jwt'),
       h1 as (select distinct f.proname from fn f join base b on f.prosrc ~ ('\\m' || b.proname || '\\M')),
       h2 as (select distinct f.proname from fn f join (select proname from base union select proname from h1) b
                on f.prosrc ~ ('\\m' || b.proname || '\\M'))
       select f.proname from fn f
        where f.nspname = 'public' and f.prosecdef and f.ret <> 'trigger' and (f.anon or f.auth)
          and f.proname not in (select proname from base)
          and not exists (select 1 from h2 b where f.prosrc ~ ('\\m' || b.proname || '\\M'))
        order by 1`,
    );
    expect(r.rows.map((x: { proname: string }) => x.proname)).toEqual([]);
    const total = await adminQuery(
      `select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prosecdef and p.prorettype::regtype::text <> 'trigger'
          and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`,
    );
    expect(total.rows[0].n).toBeGreaterThan(10);
    // The two-level helper search is a regex join over every function body. The composed Kappa catalog (max 0527) took 23.9 s
    // alone at load 6, past the 20 s default; 60 s leaves 2.5x headroom.
  }, 60_000);
  it("anonymous callers can execute no definer function other than the pinned predicates", async () => {
    const r = await adminQuery(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prosecdef and p.prorettype::regtype::text <> 'trigger'
          and has_function_privilege('anon', p.oid, 'execute') order by 1`,
    );
    expect(r.rows.map((x: { proname: string }) => x.proname)).toEqual(["is_studio_member", "is_studio_owner", "session_is_visible"]);
  });
});
