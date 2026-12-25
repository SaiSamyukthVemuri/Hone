import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";

afterAll(closePool);

const RUNTIME_ROLES = ["anon", "authenticated", "service_role"];
const body = async (name: string) => (await adminQuery(`select p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [name])).rows.map((r) => r.prosrc as string);
const callable = async (name: string) =>
  (await adminQuery(
    `select r.rolname from pg_proc p join pg_namespace n on n.oid = p.pronamespace cross join pg_roles r
      where n.nspname = 'public' and p.proname = $1 and r.rolname = any($2) and has_function_privilege(r.oid, p.oid, 'EXECUTE') order by 1`,
    [name, RUNTIME_ROLES],
  )).rows.map((r) => r.rolname as string);
const callersOf = async (name: string) =>
  (await adminQuery(
    `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname <> $1 and p.prosrc ~ ('(^|[^a-z_])(public\\.)?' || $1 || '[[:space:]]*\\(') order by 1`,
    [name],
  )).rows.map((r) => r.proname as string);
const at = (src: string, re: RegExp) => src.search(re);

describe("0435 reading-write lock order: the block row is always locked before an entry row", () => {
  it("the functions that UPDATE an entry or a native reading are exactly the four this test reasons about", async () => {
    const rows = (await adminQuery(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prosrc ~* 'update[[:space:]]+(public\\.)?(electrolysis_entries|treatment_setup_readings)' order by 1`,
    )).rows.map((r) => r.proname);
    expect(rows).toEqual(["_apply_electrolysis_correction", "retire_multiplex_legacy_area", "soft_delete_session_area", "write_electrolysis_entry"]);
  });

  it("no runtime role can write an entry or a block directly; every write goes through a command", async () => {
    const grants = (await adminQuery(
      `select table_name, grantee, privilege_type from information_schema.role_table_grants
        where table_schema = 'public' and table_name in ('electrolysis_entries', 'treatment_setup_readings', 'session_blocks')
          and grantee in ('anon', 'authenticated') and privilege_type in ('INSERT', 'UPDATE', 'DELETE')`,
    )).rows;
    expect(grants).toEqual([]);
  });

  it("soft_delete_session_area takes the block FOR UPDATE before it updates any entry", async () => {
    const [src] = await body("soft_delete_session_area");
    const lock = at(src!, /from\s+public\.session_blocks[^;]*for\s+update/i);
    const entries = at(src!, /update\s+public\.electrolysis_entries/i);
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(entries).toBeGreaterThan(lock);
  });

  it("retire_multiplex_legacy_area (0411) takes the block FOR UPDATE before it locks or updates any entry", async () => {
    const [src] = await body("retire_multiplex_legacy_area");
    const lock = at(src!, /from\s+public\.session_blocks[^;]*for\s+update/i);
    const entryLock = at(src!, /from\s+public\.electrolysis_entries[^;]*for\s+update/i);
    const entryUpdate = at(src!, /update\s+public\.electrolysis_entries/i);
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(entryLock, "the live passes are locked after the block").toBeGreaterThan(lock);
    expect(entryUpdate, "the passes are voided after the block").toBeGreaterThan(lock);
  });

  it("write_electrolysis_entry is never called directly; its only UPDATE caller locks the block first", async () => {
    expect(await callable("write_electrolysis_entry")).toEqual([]);
    expect(await callersOf("write_electrolysis_entry")).toEqual(["add_electrolysis_pass", "create_block_with_entry", "update_block_with_entry"]);
    for (const insertOnly of ["add_electrolysis_pass", "create_block_with_entry"]) {
      const [src] = await body(insertOnly);
      expect(src, `${insertOnly} only creates entries (p_entry_id null), so it holds no entry lock when the trigger locks the block`).toMatch(/write_electrolysis_entry\(\s*null\s*,/i);
    }
    const [upd] = await body("update_block_with_entry");
    expect(at(upd!, /update_session_block_with_areas\s*\(/i), "the block is updated (FOR UPDATE inside) first").toBeGreaterThanOrEqual(0);
    expect(at(upd!, /write_electrolysis_entry\s*\(/i)).toBeGreaterThan(at(upd!, /update_session_block_with_areas\s*\(/i));
    const [blockWriter] = await body("update_session_block_with_areas");
    expect(blockWriter).toMatch(/from\s+public\.session_blocks[^;]*for\s+update/i);
  });

  it("_apply_electrolysis_correction is unreachable: its only caller is the retired correction command, which no runtime role can run", async () => {
    expect(await callable("_apply_electrolysis_correction")).toEqual([]);
    expect(await callersOf("_apply_electrolysis_correction")).toEqual(["correct_finalized_session"]);
    expect(await callable("correct_finalized_session")).toEqual([]);
  });

  it("the share lock is taken by the reading-write trigger on every insert and update of both reading tables", async () => {
    const triggers = (await adminQuery(
      `select c.relname, t.tgname, pg_get_triggerdef(t.oid) def from pg_trigger t join pg_class c on c.oid = t.tgrelid
        where not t.tgisinternal and t.tgfoid = 'public.reading_write_share_lock_block()'::regprocedure order by 1`,
    )).rows;
    expect(triggers.map((t) => t.relname)).toEqual(["electrolysis_entries", "treatment_setup_readings"]);
    for (const t of triggers) expect(t.def).toMatch(/BEFORE INSERT OR UPDATE ON/);
  });
});
