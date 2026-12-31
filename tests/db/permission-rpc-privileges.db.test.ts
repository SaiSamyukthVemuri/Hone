import { afterAll, describe, expect, it } from "vitest";
import { RPC_NAMES, RPC_PRIVILEGES } from "../security/permission-coverage.registry";
import { expectedRpcPrivileges, rpcPrivilegeDrift } from "../security/rpc-privilege-drift";
import { readDatabaseHistory } from "./helpers/database-history";
import { adminQuery, closePool } from "./helpers/harness";
afterAll(closePool);
export async function readRpcPrivileges(names: readonly string[]): Promise<Record<string, string>> {
  const { rows } = await adminQuery(
    `select n.name,
            case when count(p.oid) = 0 then 'ABSENT' else string_agg(
              (case when has_function_privilege('anon', p.oid, 'execute') then 'a' else '-' end) ||
              (case when has_function_privilege('authenticated', p.oid, 'execute') then 'u' else '-' end) ||
              (case when has_function_privilege('service_role', p.oid, 'execute') then 's' else '-' end) ||
              (case when p.prosecdef then 'D' else 'I' end), ',' order by p.oid::regprocedure::text) end as grants
       from unnest($1::text[]) as n(name)
       left join pg_proc p on p.proname = n.name and p.pronamespace = 'public'::regnamespace
      group by n.name`,
    [names],
  );
  return Object.fromEntries(rows.map((r: { name: string; grants: string }) => [r.name, r.grants]));
}
describe("database commands the app calls: who can run them", () => {
  it("records a privilege string for exactly the commands the app calls", () => {
    expect(Object.keys(RPC_PRIVILEGES).sort()).toEqual([...RPC_NAMES].sort());
  });
  it("matches the privileges the database really grants, and every command exists where its migration is applied", async () => {
    const live = await readRpcPrivileges(RPC_NAMES);
    const drift = rpcPrivilegeDrift(RPC_NAMES, live, expectedRpcPrivileges(RPC_PRIVILEGES, await readDatabaseHistory()));
    expect(drift).toEqual([]);
  });
  it("reads a name that has no function as ABSENT, never as a function nobody can run", async () => {
    expect(await readRpcPrivileges(["zz_no_such_command_for_the_privileges_test"])).toEqual({ zz_no_such_command_for_the_privileges_test: "ABSENT" });
  });
  it("lets anonymous callers run none of them", () => {
    expect(Object.entries(RPC_PRIVILEGES).filter(([, g]) => g.split(",").some((x) => x[0] === "a")).map(([n]) => n)).toEqual([]);
  });
});
