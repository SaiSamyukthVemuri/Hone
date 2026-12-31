import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  auditColumnCoverage,
  auditRpcSources,
  auditResourceCoverage,
  CUSTOMER_RESOURCE_SCHEMA,
  EXPORT_RESOURCE_REGISTRY,
  exportedResources,
  NON_CUSTOMER_SCHEMAS,
  pendingResources,
  STORAGE_RESOURCE_PREFIX,
} from "@/lib/export/resource-registry";
import { adminQuery, closePool } from "@/tests/db/helpers/harness";
import SCHEMA_SNAPSHOT from "@/supabase/schema-snapshot.json";
import { inventoryFor, readResourceInventory } from "@/lib/export/resource-inventory";
import { readDatabaseHistory, type DatabaseHistory } from "@/tests/db/helpers/database-history";
import { restAs } from "@/tests/db/helpers/rest-as";
import {
  fkActionEdges,
  type FkConstraintRow,
} from "@/tests/db/helpers/reachability";
import {
  computeReachability,
  deadClaimViolations,
  type ReachabilityGraph,
} from "@/tests/db/helpers/reachability";
function registryCitedFunctions(liveFunctionNames: readonly string[]): string[] {
  const text = Object.values(EXPORT_RESOURCE_REGISTRY)
    .map((d) => (d.kind === "pending" || d.kind === "excluded" ? d.reason : ""))
    .join("\n");
  return liveFunctionNames.filter((n) => new RegExp(String.raw`\b${n}\b`).test(text)).sort();
}
let liveTables: string[] = [];
let liveBuckets: string[] = [];
let liveColumns: Record<string, string[]> = {};
let history: DatabaseHistory;
let registered: readonly string[] = [];
beforeAll(async () => {
  history = await readDatabaseHistory();
  registered = inventoryFor((m) => history.applied.has(m)).resources;
  const tables = await adminQuery(
    `select table_name
       from information_schema.tables
      where table_schema = $1
        and table_type = 'BASE TABLE'
      order by table_name`,
    [CUSTOMER_RESOURCE_SCHEMA],
  );
  liveTables = tables.rows.map((r: { table_name: string }) => r.table_name);
  const buckets = await adminQuery(`select id from storage.buckets order by id`);
  liveBuckets = buckets.rows.map(
    (r: { id: string }) => `${STORAGE_RESOURCE_PREFIX}${r.id}`,
  );
  const columns = await adminQuery(
    `select table_name, column_name
       from information_schema.columns
      where table_schema = $1
      order by table_name, ordinal_position`,
    [CUSTOMER_RESOURCE_SCHEMA],
  );
  liveColumns = {};
  for (const row of columns.rows as Array<{
    table_name: string;
    column_name: string;
  }>) {
    (liveColumns[row.table_name] ??= []).push(row.column_name);
  }
});
afterAll(async () => {
  await closePool();
});
describe("the customer-resource universe is exactly what the rule says", () => {
  it("the migrated schema really does hold tables in public", () => {
    expect(liveTables.length).toBeGreaterThan(50);
  });
  it("limits the private card schema to unlogged, RLS-protected desk proofs without direct application access", async () => {
    const inventory = await adminQuery(
      `select c.relname, c.relpersistence, c.relrowsecurity
         from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='booking_card_internal' and c.relkind in ('r','p','v','m','f')`,
    );
    expect(inventory.rows).toEqual([{ relname: "desk_proofs", relpersistence: "u", relrowsecurity: true }]);
    const exposed = await adminQuery(
      `select role_name from (values ('anon'),('authenticated'),('service_role')) as roles(role_name)
        where has_schema_privilege(role_name, 'booking_card_internal', 'USAGE')
           or has_table_privilege(role_name, 'booking_card_internal.desk_proofs', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')`,
    );
    expect(exposed.rows).toEqual([]);
  });

  it("keeps the Books helper schema free of studio records", async () => {
    const data = await adminQuery(
      `select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
       where n.nspname='books_internal' and c.relkind in ('r','p','v','m','f')`,
    );
    expect(data.rows).toEqual([]);
  });
  it("every schema the rule excludes is either absent or genuinely platform-owned", async () => {
    const present = await adminQuery(
      `select nspname from pg_namespace where nspname not like 'pg\\_%' order by nspname`,
    );
    const names = present.rows.map((r: { nspname: string }) => r.nspname);
    const unaccounted = names.filter(
      (n: string) => n !== CUSTOMER_RESOURCE_SCHEMA && !(n in NON_CUSTOMER_SCHEMAS),
    );
    expect(unaccounted, "a schema exists that the universe rule does not name").toEqual([]);
  });
  it("views are outside the universe, so nothing is exported twice", async () => {
    const views = await adminQuery(
      `select table_name from information_schema.views where table_schema = $1`,
      [CUSTOMER_RESOURCE_SCHEMA],
    );
    for (const row of views.rows as Array<{ table_name: string }>) {
      expect(
        EXPORT_RESOURCE_REGISTRY[row.table_name],
        `view ${row.table_name} should not carry a disposition`,
      ).toBeUndefined();
    }
  });
});
describe("guard 1: every live resource has exactly one disposition", () => {
  it("no live table or bucket is missing from the registry", () => {
    const audit = auditResourceCoverage([...liveTables, ...liveBuckets], registered);
    expect(
      audit.unregistered,
      "these exist in the database and no one has decided whether a studio gets them",
    ).toEqual([]);
  });
  it("no registry entry describes something the database does not have", () => {
    const audit = auditResourceCoverage([...liveTables, ...liveBuckets], registered);
    expect(
      audit.stale,
      "these are declared in the registry but were renamed or dropped",
    ).toEqual([]);
  });
  it("the Settings page and the archive, asking as a signed-in user, reach the same inventory", async () => {
    const read = await readResourceInventory(restAs(randomUUID()));
    expect([...(read?.resources ?? [])].sort()).toEqual([...liveTables, ...liveBuckets].sort());
  });
  it("the private treatment-images bucket is one of the resources", () => {
    expect(liveBuckets).toContain("storage:treatment-images");
    expect(EXPORT_RESOURCE_REGISTRY["storage:treatment-images"]).toBeDefined();
  });
  it("a disposition is one of exactly three kinds, and every entry has one", () => {
    for (const [resource, disposition] of Object.entries(EXPORT_RESOURCE_REGISTRY)) {
      expect(
        ["exported", "excluded", "pending"],
        `${resource} has an unrecognised disposition`,
      ).toContain(disposition.kind);
    }
  });
  it("RED when a genuinely new table appears in the database", async () => {
    const { adminTx } = await import("@/tests/db/helpers/harness");
    class Rollback extends Error {}
    let sawUnregistered: readonly string[] = [];
    await expect(
      adminTx(async (query) => {
        await query(
          `create table public.zz_truth01_synthetic_probe (id uuid primary key)`,
        );
        const inTx = await query(
          `select table_name from information_schema.tables
            where table_schema = 'public' and table_type = 'BASE TABLE'`,
        );
        const names = inTx.rows.map((r: { table_name: string }) => r.table_name);
        sawUnregistered = auditResourceCoverage([...names, ...liveBuckets], registered).unregistered;
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
    expect(sawUnregistered).toEqual(["zz_truth01_synthetic_probe"]);
    const after = await adminQuery(
      `select 1 from information_schema.tables
        where table_schema = 'public' and table_name = 'zz_truth01_synthetic_probe'`,
    );
    expect(after.rowCount).toBe(0);
  });
  it("RED for an unregistered resource, GREEN for the real set (fixture control)", () => {
    const real = [...liveTables, ...liveBuckets];
    expect(auditResourceCoverage(real, registered).ok).toBe(true);
    const audit = auditResourceCoverage([...real, "zz_fixture_unregistered"], registered);
    expect(audit.ok).toBe(false);
    expect(audit.unregistered).toEqual(["zz_fixture_unregistered"]);
  });
  it("RED for a registry entry the database no longer has (fixture control)", () => {
    const audit = auditResourceCoverage(
      [...liveTables, ...liveBuckets].filter((r) => r !== "clients"),
      registered,
    );
    expect(audit.ok).toBe(false);
    expect(audit.stale).toEqual(["clients"]);
  });
});
describe("guard 2: every column of an exported table is accounted for", () => {
  it("included UNION excluded equals the live column set, for every exported table", () => {
    const audit = auditColumnCoverage(liveColumns);
    expect(audit.problems, JSON.stringify(audit.problems, null, 2)).toEqual([]);
  });
  it("included and excluded are disjoint", () => {
    for (const { resource, disposition } of exportedResources()) {
      const included = new Set(disposition.includedColumns);
      const overlap = disposition.excludedColumns
        .map((c) => c.column)
        .filter((c) => included.has(c));
      expect(overlap, `${resource} lists a column twice`).toEqual([]);
    }
  });
  it("the guard catches a column that exists only in the database", () => {
    const tampered = {
      ...liveColumns,
      clients: [...liveColumns.clients, "zz_new_clinical_field"],
    };
    const audit = auditColumnCoverage(tampered);
    expect(audit.ok).toBe(false);
    expect(audit.problems).toContainEqual({
      resource: "clients",
      kind: "unaccounted_column",
      detail:
        '"zz_new_clinical_field" exists in the database and is in neither includedColumns nor excludedColumns',
    });
  });
  it("the guard catches a real included column vanishing from the database", () => {
    const tampered = {
      ...liveColumns,
      clients: liveColumns.clients.filter((c) => c !== "allergies"),
    };
    const audit = auditColumnCoverage(tampered);
    expect(audit.ok).toBe(false);
    expect(audit.problems.map((p) => p.kind)).toContain("phantom_column");
  });
  it("the guard catches a missing live column list for an exported table", () => {
    const { clients: _dropped, ...withoutClients } = liveColumns;
    const audit = auditColumnCoverage(withoutClients);
    expect(audit.ok).toBe(false);
    expect(audit.problems[0].kind).toBe("phantom_column");
  });
  it("an omission is recorded as pending_review, so a real gap stays visible", () => {
    const pendingByTable = new Map<string, string[]>();
    for (const { resource, disposition } of exportedResources()) {
      const pending = disposition.excludedColumns
        .filter((c) => c.reason === "pending_review")
        .map((c) => c.column);
      if (pending.length > 0) pendingByTable.set(resource, pending);
    }
    for (const closed of [
      ["clients", "contraindications"],
      ["clients", "photo_consent"],
      ["laser_entries", "ejection_results"],
      ["electrolysis_entries", "pulse_delay_seconds"],
    ] as const) {
      expect(
        pendingByTable.get(closed[0]) ?? [],
        `${closed[0]}.${closed[1]} is exported now and must not still read as an omission`,
      ).not.toContain(closed[1]);
    }
    expect(pendingByTable.get("clients")).toContain("notes");
    expect(pendingByTable.get("clients")).toContain("created_by");
    expect(pendingByTable.get("electrolysis_entries")).toContain("delete_reason");
    expect(pendingByTable.get("laser_entries")).toContain("deleted_by");
    expect(pendingByTable.get("appointments")).toContain("created_by_practitioner_id");
    expect(pendingByTable.get("treatment_goals")).toContain("created_by");
  });
  it("every pending_review column says what the studio does not get", () => {
    for (const { resource, disposition } of exportedResources()) {
      for (const column of disposition.excludedColumns) {
        if (column.reason !== "pending_review") continue;
        expect(
          (column.note ?? "").trim().length,
          `${resource}.${column.column} is a bare admission with no explanation`,
        ).toBeGreaterThan(0);
      }
    }
  });
});
describe("what is excluded, and on what grounds", () => {
  it("credential-bearing tables are permanently EXCLUDED, never PENDING", () => {
    for (const resource of [
      "calendar_connection_secrets",
      "google_oauth_states",
      "client_portal_magic_links",
      "client_portal_sessions",
    ]) {
      const disposition = EXPORT_RESOURCE_REGISTRY[resource];
      expect(disposition.kind, `${resource} must be a decision, not a backlog item`).toBe(
        "excluded",
      );
      expect(disposition.kind === "excluded" && disposition.category).toBe("security");
    }
  });
  it("no exported table emits a column whose exclusion reason is security_material", () => {
    for (const { resource, disposition } of exportedResources()) {
      const secret = disposition.excludedColumns
        .filter((c) => c.reason === "security_material")
        .map((c) => c.column);
      for (const column of secret) {
        expect(
          disposition.csvHeaders,
          `${resource}.${column} is security material and must not be a header`,
        ).not.toContain(column);
        expect(disposition.includedColumns).not.toContain(column);
      }
    }
  });
  async function liveOwnFunctionNames(): Promise<string[]> {
    const res = await adminQuery(
      `select distinct p.proname
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and not exists (
            select 1 from pg_depend d
             where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
          )
        order by p.proname`,
    );
    return (res.rows as Array<{ proname: string }>).map((r) => r.proname);
  }
  async function buildLiveGraph(): Promise<ReachabilityGraph> {
    const procs = await adminQuery(
      `select p.proname, p.prosrc
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'`,
    );
    const functions = procs.rows as Array<{ proname: string; prosrc: string }>;
    const fnNames = [...new Set(functions.map((f) => f.proname))];
    const tablesRes = await adminQuery(
      `select table_name from information_schema.tables
        where table_schema = 'public' and table_type = 'BASE TABLE'`,
    );
    const tableNames = (tablesRes.rows as Array<{ table_name: string }>).map(
      (r) => r.table_name,
    );
    const trg = await adminQuery(
      `select c.relname as table_name, p.proname as fn
         from pg_trigger t
         join pg_class c on c.oid = t.tgrelid
         join pg_proc p on p.oid = t.tgfoid
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and not t.tgisinternal`,
    );
    const bodyByFn = new Map<string, string>();
    for (const f of functions) {
      bodyByFn.set(f.proname, (bodyByFn.get(f.proname) ?? "") + " " + f.prosrc);
    }
    const functionCalls: Record<string, string[]> = {};
    const functionTables: Record<string, string[]> = {};
    for (const [name, body] of bodyByFn) {
      functionCalls[name] = fnNames.filter(
        (other) => other !== name && new RegExp(String.raw`\b${other}\b`).test(body),
      );
      functionTables[name] = tableNames.filter((t) =>
        new RegExp(String.raw`\b${t}\b`).test(body),
      );
    }
    const fks = await adminQuery(
      `select parent.relname as parent_table,
              child.relname  as child_table,
              con.confdeltype, con.confupdtype
         from pg_constraint con
         join pg_class child  on child.oid  = con.conrelid
         join pg_class parent on parent.oid = con.confrelid
         join pg_namespace n  on n.oid      = child.relnamespace
        where con.contype = 'f' and n.nspname = 'public'`,
    );
    const tableFkActions = fkActionEdges(fks.rows as FkConstraintRow[]);
    const tableTriggers: Record<string, string[]> = {};
    for (const row of trg.rows as Array<{ table_name: string; fn: string }>) {
      (tableTriggers[row.table_name] ??= []).push(row.fn);
    }
    const appFunctions = registryCitedFunctions(await liveOwnFunctionNames());
    return {
      functionCalls,
      functionTables,
      tableTriggers,
      tableFkActions,
      appFunctions,
      appTables: [],
    };
  }
  it("the live DATABASE graph is real, and the traversal expands over it", async () => {
    const graph = await buildLiveGraph();
    expect(graph.appFunctions.length).toBeGreaterThan(0);
    expect(Object.keys(graph.functionCalls).length).toBeGreaterThan(50);
    expect(Object.keys(graph.tableTriggers).length).toBeGreaterThan(10);
    expect(Object.keys(graph.tableFkActions).length).toBeGreaterThan(5);
    const reach = computeReachability(graph);
    expect(reach.functions.size).toBeGreaterThan(graph.appFunctions.length);
    expect(reach.tables.size).toBeGreaterThan(0);
  });
  it("every RPC a registry reason cites is live, and its live closure reaches the resource whose reason cites it", async () => {
    const graph = await buildLiveGraph();
    let checked = 0;
    for (const [resource, d] of Object.entries(EXPORT_RESOURCE_REGISTRY)) {
      if (d.kind !== "pending" && d.kind !== "excluded") continue;
      for (const fn of graph.appFunctions) {
        if (!new RegExp(String.raw`\b${fn}\b`).test(d.reason)) continue;
        const reach = computeReachability({ ...graph, appFunctions: [fn], appTables: [] });
        expect(reach.tables.has(resource), `${fn} (cited by ${resource}) does not reach it in the live catalogue`).toBe(true);
        checked += 1;
      }
    }
    expect(checked, "no registry reason cites a live RPC: the check above is vacuous").toBeGreaterThan(0);
  });
  it("the schema its migrations declare matches the live catalogue, in BOTH directions", async () => {
    const own = await liveOwnFunctionNames();
    expect([...history.tables].sort()).toEqual([...liveTables].sort());
    if (history.kind === "repository") expect({ tables: history.tables, functions: [...history.functions].sort() }).toEqual(SCHEMA_SNAPSHOT.public);
    expect([...history.functions].filter((f) => !own.includes(f)), "declared functions the database does not have").toEqual([]);
    expect(own.filter((f) => !history.functions.has(f)), "live functions no applied migration declares").toEqual([]);
    expect(registryCitedFunctions(own).filter((f) => !history.functions.has(f)), "cited RPCs no applied migration declares").toEqual([]);
  });
  it("the LIVE studios -> pending_booking_payment_sessions cascade is a pg_constraint fact", async () => {
    const graph = await buildLiveGraph();
    expect(graph.tableFkActions["studios"] ?? []).toContain(
      "pending_booking_payment_sessions",
    );
    const entry = EXPORT_RESOURCE_REGISTRY["pending_booking_payment_sessions"];
    expect(entry.kind).toBe("pending");
  });
  const empty: ReachabilityGraph = {
    functionCalls: {},
    functionTables: {},
    tableTriggers: {},
    tableFkActions: {},
    appFunctions: [],
    appTables: [],
  };
  const violations = (g: Partial<ReachabilityGraph>) =>
    deadClaimViolations(["dead_resource"], computeReachability({ ...empty, ...g }));
  const fkRow = (confdeltype: string, confupdtype = "a"): FkConstraintRow => ({
    parent_table: "parent_t",
    child_table: "dead_resource",
    confdeltype,
    confupdtype,
  });
  it("CONTROL Q — only MUTATING foreign-key actions become edges", () => {
    expect(fkActionEdges([fkRow("c")])).toEqual({ parent_t: ["dead_resource"] });
    expect(fkActionEdges([fkRow("n")])).toEqual({ parent_t: ["dead_resource"] });
    expect(fkActionEdges([fkRow("d")])).toEqual({ parent_t: ["dead_resource"] });
    expect(fkActionEdges([fkRow("a", "c")])).toEqual({ parent_t: ["dead_resource"] });
    expect(fkActionEdges([fkRow("a", "n")])).toEqual({ parent_t: ["dead_resource"] });
    expect(fkActionEdges([fkRow("a", "a")])).toEqual({});
    expect(fkActionEdges([fkRow("r", "r")])).toEqual({});
    expect(fkActionEdges([fkRow("r", "a")])).toEqual({});
  });
  it("CONTROL Q2 — a RESTRICT-only parent leaves the child unreachable end to end", () => {
    const edges = fkActionEdges([fkRow("r", "a")]);
    expect(
      violations({ appTables: ["parent_t"], tableFkActions: edges }),
    ).toEqual([]);
    expect(
      violations({ appTables: ["parent_t"], tableFkActions: fkActionEdges([fkRow("c")]) }),
    ).toEqual(["dead_resource is reachable: app -> parent_t -> dead_resource"]);
  });
  it("CONTROL J — reached parent + ON DELETE CASCADE child is RED", () => {
    expect(
      violations({
        appTables: ["studios"],
        tableFkActions: { studios: ["dead_resource"] },
      }),
    ).toEqual(["dead_resource is reachable: app -> studios -> dead_resource"]);
  });
  it("CONTROL K — a SET NULL child is reachable (same edge, modelled by the builder)", () => {
    expect(
      violations({
        appFunctions: ["rpc_a"],
        functionTables: { rpc_a: ["parent_t"] },
        tableFkActions: { parent_t: ["dead_resource"] },
      }).length,
    ).toBe(1);
  });
  it("CONTROL M — a multi-hop FK chain terminates and reaches the final child", () => {
    const v = violations({
      appTables: ["a_t"],
      tableFkActions: { a_t: ["b_t"], b_t: ["c_t"], c_t: ["dead_resource"] },
    });
    expect(v).toEqual([
      "dead_resource is reachable: app -> a_t -> b_t -> c_t -> dead_resource",
    ]);
  });
  it("CONTROL N — an FK cycle terminates rather than spinning", () => {
    const v = violations({
      appTables: ["a_t"],
      tableFkActions: { a_t: ["b_t"], b_t: ["a_t", "dead_resource"] },
    });
    expect(v.length).toBe(1);
  });
  it("CONTROL O — an FK path the application never enters stays GREEN", () => {
    expect(
      violations({ tableFkActions: { orphan_parent: ["dead_resource"] } }),
    ).toEqual([]);
  });
  it("CONTROL P — an FK child reached through a TRIGGER's write is RED", () => {
    const v = violations({
      appTables: ["appointments"],
      tableTriggers: { appointments: ["trg_fn"] },
      functionTables: { trg_fn: ["parent_t"] },
      tableFkActions: { parent_t: ["dead_resource"] },
    });
    expect(v.length).toBe(1);
    expect(v[0]).toContain("appointments -> trg_fn -> parent_t -> dead_resource");
  });
  it("CONTROL A — app -> RPC -> helper -> resource is RED", () => {
    expect(
      violations({
        appFunctions: ["rpc_a"],
        functionCalls: { rpc_a: ["helper_b"] },
        functionTables: { helper_b: ["dead_resource"] },
      }),
    ).toEqual(["dead_resource is reachable: app -> rpc_a -> helper_b -> dead_resource"]);
  });
  it("CONTROL B — app -> RPC -> helper -> helper -> resource is RED", () => {
    const v = violations({
      appFunctions: ["rpc_a"],
      functionCalls: { rpc_a: ["helper_b"], helper_b: ["helper_c"] },
      functionTables: { helper_c: ["dead_resource"] },
    });
    expect(v.length).toBe(1);
    expect(v[0]).toContain("rpc_a -> helper_b -> helper_c -> dead_resource");
  });
  it("CONTROL C — app write -> trigger -> trigger function -> resource is RED", () => {
    const v = violations({
      appTables: ["appointments"],
      tableTriggers: { appointments: ["trg_fn"] },
      functionTables: { trg_fn: ["dead_resource"] },
    });
    expect(v.length).toBe(1);
    expect(v[0]).toContain("appointments -> trg_fn -> dead_resource");
  });
  it("CONTROL D — app -> RPC -> helper -> written table -> trigger fn -> resource is RED", () => {
    const v = violations({
      appFunctions: ["rpc_a"],
      functionCalls: { rpc_a: ["helper_b"], trg_fn: ["deep_fn"] },
      functionTables: { helper_b: ["sessions"], deep_fn: ["dead_resource"] },
      tableTriggers: { sessions: ["trg_fn"] },
    });
    expect(v.length).toBe(1);
    expect(v[0]).toContain(
      "rpc_a -> helper_b -> sessions -> trg_fn -> deep_fn -> dead_resource",
    );
  });
  it("CONTROL E — the application opens the resource directly is RED", () => {
    expect(violations({ appTables: ["dead_resource"] })).toEqual([
      "dead_resource is reachable: app -> dead_resource",
    ]);
  });
  it("CONTROL F — app -> live writer function -> resource is RED", () => {
    expect(
      violations({
        appFunctions: ["writer_fn"],
        functionTables: { writer_fn: ["dead_resource"] },
      }),
    ).toEqual(["dead_resource is reachable: app -> writer_fn -> dead_resource"]);
  });
  it("CONTROL G — a helper chain with NO application entrypoint is GREEN", () => {
    expect(
      violations({
        functionCalls: { orphan_a: ["orphan_b"] },
        functionTables: { orphan_b: ["dead_resource"] },
      }),
    ).toEqual([]);
  });
  it("CONTROL H — a cycle with no application entrypoint is GREEN and terminates", () => {
    const started = Date.now();
    expect(
      violations({
        functionCalls: { cyc_a: ["cyc_b"], cyc_b: ["cyc_c"], cyc_c: ["cyc_a"] },
        functionTables: { cyc_c: ["dead_resource"] },
      }),
    ).toEqual([]);
    expect(Date.now() - started).toBeLessThan(2000);
  });
  it("CONTROL I — a cycle reachable from the app that touches the resource is RED and terminates", () => {
    const started = Date.now();
    const v = violations({
      appFunctions: ["cyc_a"],
      functionCalls: { cyc_a: ["cyc_b"], cyc_b: ["cyc_c"], cyc_c: ["cyc_a", "cyc_b"] },
      functionTables: { cyc_c: ["dead_resource"] },
    });
    expect(v.length).toBe(1);
    expect(v[0]).toContain("dead_resource");
    expect(Date.now() - started).toBeLessThan(2000);
  });
  it("no resource is classified `dead`, because nothing here can prove it", () => {
    const dead = Object.entries(EXPORT_RESOURCE_REGISTRY)
      .filter(([, d]) => d.kind === "excluded" && d.category === "dead")
      .map(([resource]) => resource);
    expect(
      dead,
      "classified dead, but TRUTH-01A holds no unreachability evidence — use pending/TRUTH-01B",
    ).toEqual([]);
  });
  it("the INDEPENDENT exclusion grounds are preserved, not bulk-converted", () => {
    const counts: Record<string, number> = {};
    for (const disposition of Object.values(EXPORT_RESOURCE_REGISTRY)) {
      if (disposition.kind !== "excluded") continue;
      counts[disposition.category] = (counts[disposition.category] ?? 0) + 1;
    }
    expect(counts.security ?? 0).toBeGreaterThan(0);
    expect(counts.platform ?? 0).toBeGreaterThan(0);
    expect(counts.derived ?? 0).toBeGreaterThan(0);
    expect(counts.deliberate_privacy ?? 0).toBeGreaterThan(0);
    expect(counts.dead ?? 0).toBe(0);
  });
  const APPROVED_CONSERVATIVE_REASONS: Readonly<Record<string, string>> = {
    payment_consents:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the payment-consent decisions and the metadata recorded with them.",
    stripe_charge_attempts:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the Stripe charge identifiers and provider failure detail it carries.",
    stripe_disputes:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the Stripe dispute identifiers and provider detail it carries.",
    stripe_payment_audit:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the free-form provider audit payloads it carries.",
    stripe_refund_attempts:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the Stripe refund identifiers and provider failure detail it carries.",
    stripe_refunds:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. It is pending a field review of the Stripe refund identifiers it carries.",
    pending_booking_payment_sessions:
      "Introduced by migration 0032. NOT included in this CSV export yet. This export makes NO FINDING about which code paths reach this table, so this record neither claims nor denies that anything uses it. What IS established comes from the database rather than from reading application code: studio_id carries ON DELETE CASCADE from studios, read from pg_constraint, so PostgreSQL removes these rows when a studio row is deleted. It is pending a field review of the public-booking payment session state and provider identifiers it carries.",
  };
  it("DESCOPE CONTROL A — each of the seven carries its EXACT approved conservative reason", () => {
    for (const [resource, approved] of Object.entries(APPROVED_CONSERVATIVE_REASONS)) {
      const disposition = EXPORT_RESOURCE_REGISTRY[resource];
      expect(disposition, resource).toBeDefined();
      expect(
        disposition.kind === "pending" && disposition.reason,
        resource + ": owner-facing reason changed — approve it here deliberately",
      ).toBe(approved);
    }
  });
  it("DESCOPE CONTROL B — the six withdrawn-dead resources stay pending/TRUTH-01B/tier 2/field review", () => {
    for (const resource of ["payment_consents","stripe_charge_attempts","stripe_disputes","stripe_payment_audit","stripe_refund_attempts","stripe_refunds"]) {
      const d = EXPORT_RESOURCE_REGISTRY[resource];
      expect(d.kind, resource).toBe("pending");
      expect(d.kind === "pending" && d.ticket, resource).toBe("TRUTH-01B");
      expect(d.kind === "pending" && d.tier, resource).toBe(2);
      expect(d.kind === "pending" && d.fieldReviewRequired, resource).toBe(true);
    }
  });
  it("DESCOPE CONTROL C — the dead category is still empty", () => {
    const dead = Object.entries(EXPORT_RESOURCE_REGISTRY)
      .filter(([, d]) => d.kind === "excluded" && d.category === "dead")
      .map(([r]) => r);
    expect(dead).toEqual([]);
  });
  it("DESCOPE CONTROL D — the independent exclusion grounds include exactly the approved security resources", () => {
    expect(EXPORT_RESOURCE_REGISTRY.sms_stop_holds).toMatchObject({
      kind: "excluded",
      category: "platform",
    });
    const counts: Record<string, number> = {};
    for (const d of Object.values(EXPORT_RESOURCE_REGISTRY)) {
      if (d.kind !== "excluded") continue;
      counts[d.category] = (counts[d.category] ?? 0) + 1;
    }
    expect(counts).toEqual({
      security: 9,
      platform: 42,
      derived: 13,
      deliberate_privacy: 3,
    });
    for (const resource of ["canadian_texting_cohort", "us_texting_decisions", "us_texting_number_orders"]) {
      expect(EXPORT_RESOURCE_REGISTRY[resource]).toMatchObject({
        kind: "excluded",
        category: "platform",
      });
    }
    for (const resource of [
      "us_sms_pilot_events",
      "appointment_change_sms_choices",
      "appointment_change_sms_events",
      "appointment_change_sms_settings",
    ]) {
      expect(EXPORT_RESOURCE_REGISTRY[resource]).toMatchObject({
        kind: "pending",
        ticket: "TRUTH-01B",
        tier: 2,
        fieldReviewRequired: true,
      });
    }
    const securityResources = Object.entries(EXPORT_RESOURCE_REGISTRY)
      .filter(([, d]) => d.kind === "excluded" && d.category === "security")
      .map(([resource]) => resource)
      .sort();
    expect(securityResources).toEqual([
      "calendar_connection_secrets",
      "client_portal_magic_links",
      "client_portal_sessions",
      "client_portal_signup_links",
      "first_visit_card_attempts",
      "google_oauth_states",
      "payment_recovery_tokens",
      "sms_renewal_revisions",
      "studio_sms_sender_test_verifications",
    ]);
    expect(EXPORT_RESOURCE_REGISTRY.client_portal_signup_links).toMatchObject({ kind: "excluded", category: "security" });
    expect(EXPORT_RESOURCE_REGISTRY.sms_renewal_revisions).toMatchObject({
      kind: "excluded",
      category: "security",
      reason: expect.stringContaining("0731"),
    });
  });
  it("DESCOPE CONTROL E — no application-source reachability analyser has returned", () => {
    expect(
      existsSync("tests/db/helpers/app-tables.ts"),
      "the application-source AST resolver is back",
    ).toBe(false);
  });
  const UNREACHABILITY_ASSERTIONS: readonly RegExp[] = [
    /\bno runtime code\b/i,
    /\bno module opens\b/i,
    /\bno application path\b/i,
    /\bunreachable from\b/i,
    /\bnot reachable from\b/i,
    /\bnothing (?:reads|writes|opens|touches) it\b/i,
    /\bno database function that\b/i,
    /\bno (?:application |runtime |app )?(?:code|module)\b[^.]{0,40}\b(?:writes|reads|opens|touches)\b/i,
    /\bnever (?:read|written|opened) by\b/i,
  ];
  it("NO reason anywhere asserts that code does not reach a table", () => {
    const offenders: string[] = [];
    for (const [resource, disposition] of Object.entries(EXPORT_RESOURCE_REGISTRY)) {
      const prose =
        disposition.kind === "exported" ? disposition.description : disposition.reason;
      for (const pattern of UNREACHABILITY_ASSERTIONS) {
        const hit = prose.match(pattern);
        if (hit) offenders.push(`${resource}: "${hit[0]}"`);
      }
    }
    expect(
      offenders,
      "a reason asserts unreachability, which nothing in TRUTH-01A can prove since the application-source analyser was withdrawn",
    ).toEqual([]);
  });
  it("the six withdrawn dead claims are pending, ticketed, and field-reviewed", () => {
    for (const resource of [
      "payment_consents",
      "stripe_charge_attempts",
      "stripe_disputes",
      "stripe_payment_audit",
      "stripe_refund_attempts",
      "stripe_refunds",
    ]) {
      const disposition = EXPORT_RESOURCE_REGISTRY[resource];
      expect(disposition.kind, resource).toBe("pending");
      expect(disposition.kind === "pending" && disposition.ticket, resource).toBe(
        "TRUTH-01B",
      );
      expect(
        disposition.kind === "pending" && disposition.fieldReviewRequired,
        resource + " carries provider/audit content and must not be dumped raw",
      ).toBe(true);
      expect(
        disposition.kind === "pending" && disposition.tier,
        resource + " must stay tier 2 (field review before export)",
      ).toBe(2);
    }
  });
  it("appointment_payments is pending with field review, not dead", () => {
    const disposition = EXPORT_RESOURCE_REGISTRY.appointment_payments;
    expect(disposition.kind).toBe("pending");
    expect(disposition.kind === "pending" && disposition.fieldReviewRequired).toBe(true);
    expect(disposition.kind === "pending" && disposition.reason).toMatch(
      /reschedule_appointment_v2/,
    );
  });
  it("the two Stripe provisioning ledgers Codex found are pending, not dead", () => {
    for (const resource of [
      "stripe_account_provisioning_attempts",
      "stripe_customer_provisioning_attempts",
    ]) {
      const disposition = EXPORT_RESOURCE_REGISTRY[resource];
      expect(disposition.kind, `${resource}`).toBe("pending");
      expect(
        disposition.kind === "pending" && disposition.fieldReviewRequired,
        `${resource} carries provider identifiers and must not be dumped raw`,
      ).toBe(true);
    }
  });
  it("no owner-facing reason claims zero readers or zero writers", () => {
    for (const [resource, disposition] of Object.entries(EXPORT_RESOURCE_REGISTRY)) {
      const reason =
        disposition.kind === "exported" ? disposition.description : disposition.reason;
      expect(reason, `${resource}`).not.toMatch(/zero (readers|writers)/i);
      expect(reason, `${resource}`).not.toMatch(/no readers/i);
    }
  });
  it("every excluded resource carries a substantive reason", () => {
    for (const [resource, disposition] of Object.entries(EXPORT_RESOURCE_REGISTRY)) {
      if (disposition.kind !== "excluded") continue;
      expect(
        disposition.reason.trim().length,
        `${resource} is excluded with no stated reason`,
      ).toBeGreaterThan(40);
    }
  });
  it("every pending resource carries a ticket, a tier and a reason", () => {
    for (const { resource, disposition } of pendingResources()) {
      expect(disposition.ticket, `${resource}`).toMatch(/^TRUTH-01[A-Z]$/);
      expect([1, 2]).toContain(disposition.tier);
      expect(disposition.reason.trim().length, `${resource}`).toBeGreaterThan(40);
    }
  });
  it("the money, audit and provider tables are flagged for field review, not queued for a raw dump", () => {
    for (const resource of [
      "payment_charge_attempts",
      "audit_logs",
      "appointment_audit",
      "client_stripe_customers",
      "studio_payment_settings",
    ]) {
      const disposition = EXPORT_RESOURCE_REGISTRY[resource];
      expect(disposition.kind).toBe("pending");
      expect(
        disposition.kind === "pending" && disposition.fieldReviewRequired,
        `${resource} must not be exported raw without a field decision`,
      ).toBe(true);
    }
  });
});
describe("0193 waitlist admission resources are classified deliberately", () => {
  it("preferences are tier 1 studio-owned content, needing no field review", () => {
    const d = EXPORT_RESOURCE_REGISTRY["new_client_waitlist_entry_preferences"];
    expect(d.kind).toBe("pending");
    if (d.kind !== "pending") return;
    expect(d.ticket).toBe("TRUTH-01B");
    expect(d.tier).toBe(1);
    expect(d.fieldReviewRequired ?? false).toBe(false);
  });
  it("preference grants carry a live credential, so they are tier 2 AND field-reviewed", () => {
    const d = EXPORT_RESOURCE_REGISTRY["new_client_waitlist_preference_grants"];
    expect(d.kind).toBe("pending");
    if (d.kind !== "pending") return;
    expect(d.ticket).toBe("TRUTH-01B");
    expect(d.tier).toBe(2);
    expect(
      d.fieldReviewRequired,
      "token_hash is security material: this resource must never be queued for a raw dump",
    ).toBe(true);
  });
  it("matches the invitation precedent it deliberately mirrors", () => {
    const grants = EXPORT_RESOURCE_REGISTRY["new_client_waitlist_preference_grants"];
    const invitations = EXPORT_RESOURCE_REGISTRY["new_client_waitlist_invitations"];
    expect(grants.kind).toBe("pending");
    expect(invitations.kind).toBe("pending");
    if (grants.kind !== "pending" || invitations.kind !== "pending") return;
    expect(grants.tier).toBe(invitations.tier);
    expect(grants.fieldReviewRequired).toBe(invitations.fieldReviewRequired);
  });
  it("admission policy is tier 1 standing configuration, like availability defaults", () => {
    const policy = EXPORT_RESOURCE_REGISTRY["studio_waitlist_admission_policy"];
    expect(policy.kind).toBe("pending");
    if (policy.kind !== "pending") return;
    expect(policy.ticket).toBe("TRUTH-01B");
    expect(policy.tier).toBe(1);
    expect(policy.fieldReviewRequired ?? false).toBe(false);
    for (const sibling of ["studio_availability_default", "studio_recurring_break_rules"]) {
      const d = EXPORT_RESOURCE_REGISTRY[sibling];
      expect(d.kind).toBe("pending");
      if (d.kind !== "pending") continue;
      expect(d.tier, `${sibling} anchors the standing-configuration tier`).toBe(1);
    }
  });
  it("is NOT lumped in with the transient per-round allowance", () => {
    const rounds = EXPORT_RESOURCE_REGISTRY["studio_waitlist_admission_rounds"];
    const policy = EXPORT_RESOURCE_REGISTRY["studio_waitlist_admission_policy"];
    expect(rounds.kind).toBe("pending");
    expect(policy.kind).toBe("pending");
    if (rounds.kind !== "pending" || policy.kind !== "pending") return;
    expect(rounds.tier).toBe(2);
    expect(policy.tier).toBe(1);
  });
  it("adds no export payload: all three are pending, none is exported", () => {
    for (const resource of [
      "new_client_waitlist_entry_preferences",
      "new_client_waitlist_preference_grants",
      "studio_waitlist_admission_policy",
    ]) {
      expect(
        EXPORT_RESOURCE_REGISTRY[resource].kind,
        `${resource} must not join the export in WAIT-ADMIT-01`,
      ).toBe("pending");
    }
  });
});
describe("rpc-sourced exports return exactly the columns the registry declares", () => {
  const rpcResources = () => exportedResources().filter((e) => e.disposition.rpcSource);
  async function liveReturns(): Promise<Record<string, string[]>> {
    const fns = rpcResources().map((e) => e.disposition.rpcSource!.fn);
    const res = await adminQuery(
      `select p.proname as fn, array_agg(a.name order by a.ord) as cols
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
         cross join lateral unnest(p.proargnames, p.proargmodes) with ordinality as a(name, mode, ord)
        where p.proname = any($1) and a.mode in ('t', 'o')
        group by p.proname`,
      [fns],
    );
    return Object.fromEntries((res.rows as Array<{ fn: string; cols: string[] }>).map((r) => [r.fn, r.cols]));
  }
  it("the live return columns equal the declared ones, in both directions", async () => {
    expect(rpcResources().length).toBeGreaterThan(0);
    expect(auditRpcSources(await liveReturns())).toEqual({ ok: true, problems: [] });
  });
  it("RED when the live function returns a column the registry does not declare (fixture control)", async () => {
    const live = await liveReturns();
    const fn = rpcResources()[0].disposition.rpcSource!.fn;
    expect(auditRpcSources({ ...live, [fn]: [...live[fn], "client_email"] }).ok).toBe(false);
  });
  it("the function is service_role-only: no browser role may execute it", async () => {
    for (const { disposition } of rpcResources()) {
      const res = await adminQuery(
        `select r.rolname, has_function_privilege(r.rolname, p.oid, 'execute') as can
           from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
           cross join (select rolname from pg_roles where rolname in ('anon', 'authenticated')) r
          where p.proname = $1`,
        [disposition.rpcSource!.fn],
      );
      for (const row of res.rows as Array<{ rolname: string; can: boolean }>) expect(`${row.rolname}:${row.can}`).toBe(`${row.rolname}:false`);
    }
  });
});
