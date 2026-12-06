type MigrationStateModule = {
  scanMigrations: (dir?: string) => { version: string; name: string }[];
  MIGRATIONS_DIR: string;
};

let migrationStateModule: MigrationStateModule | null = null;

async function loadMigrationState(): Promise<MigrationStateModule> {
  if (!migrationStateModule) {
    migrationStateModule = (await import(
      // @ts-expect-error - .mjs utility ships without type declarations, the
      "../../scripts/migration-state.mjs"
    )) as unknown as MigrationStateModule;
  }
  return migrationStateModule;
}

export const SCHEMA_FINGERPRINT_ENV = "HONE_E2E_SCHEMA_FINGERPRINT";

export type MigrationIdentity = { version: string; name: string };

export type PreflightFailureCode =
  | "LOCAL_AHEAD_OF_CHECKOUT"
  | "CHECKOUT_AHEAD_OF_LOCAL"
  | "IDENTITY_MISMATCH"
  | "STATE_UNAVAILABLE";

export type PreflightVerdict =
  | { ok: true; matched: number; state: LocalDatabaseState }
  | {
      ok: false;
      codes: PreflightFailureCode[];
      localOnly: MigrationIdentity[];
      missingLocally: MigrationIdentity[];
      identityMismatches: { version: string; checkoutName: string; localName: string }[];
      unavailableReason: string | null;
    };

export type PreflightPolicy = {
  lane: string;
  databaseUrl: string;
  migrationsDir?: string;
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const BANNED_URL_PATTERNS =
  /supabase\.co|supabase\.com|supabase\.in|pooler\.|amazonaws\.com|rds\.|azure|neon\.tech|render\.com|fly\.io/i;

export function assertLoopbackDatabase(url: string, lane: string): void {
  if (BANNED_URL_PATTERNS.test(url)) {
    throw new Error(
      `e2e schema preflight refuses to run: the ${lane} lane's database URL matches a hosted-database host pattern.`,
    );
  }
  let host: string;
  try {
    host = new URL(url.replace(/^postgres(ql)?:/, "http:")).hostname;
  } catch {
    throw new Error(
      `e2e schema preflight refuses to run: the ${lane} lane's database URL is not parseable.`,
    );
  }
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `e2e schema preflight refuses to run: database host "${host}" is not loopback. ` +
        `Browser E2E may only target the local Supabase stack.`,
    );
  }
}

export type ComparisonVerdict =
  | { ok: true; matched: number }
  | Extract<PreflightVerdict, { ok: false }>;

export function compareMigrationState(
  checkout: readonly MigrationIdentity[],
  local: readonly MigrationIdentity[],
): ComparisonVerdict {
  if (checkout.length === 0 || local.length === 0) {
    return {
      ok: false,
      codes: ["STATE_UNAVAILABLE"],
      localOnly: [],
      missingLocally: [],
      identityMismatches: [],
      unavailableReason:
        checkout.length === 0
          ? "the checkout defines no migrations"
          : "the local database reports no applied migrations",
    };
  }

  const duplicateVersions = (xs: readonly MigrationIdentity[]): string[] => {
    const counts = new Map<string, number>();
    for (const x of xs) counts.set(x.version, (counts.get(x.version) ?? 0) + 1);
    return [...counts.entries()]
      .filter(([, n]) => n > 1)
      .map(([version]) => version)
      .sort((a, b) => a.localeCompare(b));
  };

  const checkoutDupes = duplicateVersions(checkout);
  const localDupes = duplicateVersions(local);
  if (checkoutDupes.length > 0 || localDupes.length > 0) {
    const sides: string[] = [];
    if (checkoutDupes.length > 0) {
      sides.push(`the checkout repeats ${checkoutDupes.join(", ")}`);
    }
    if (localDupes.length > 0) {
      sides.push(`the local database repeats ${localDupes.join(", ")}`);
    }
    return {
      ok: false,
      codes: ["STATE_UNAVAILABLE"],
      localOnly: [],
      missingLocally: [],
      identityMismatches: [],
      unavailableReason: `duplicate migration versions make the state ambiguous: ${sides.join("; ")}`,
    };
  }

  const byVersion = (xs: readonly MigrationIdentity[]) =>
    new Map(xs.map((x) => [x.version, x] as const));
  const c = byVersion(checkout);
  const l = byVersion(local);

  const localOnly: MigrationIdentity[] = [];
  const missingLocally: MigrationIdentity[] = [];
  const identityMismatches: { version: string; checkoutName: string; localName: string }[] = [];

  for (const [version, entry] of l) {
    if (!c.has(version)) localOnly.push(entry);
  }
  for (const [version, entry] of c) {
    if (!l.has(version)) missingLocally.push(entry);
  }
  for (const [version, cEntry] of c) {
    const lEntry = l.get(version);
    if (lEntry && lEntry.name !== cEntry.name) {
      identityMismatches.push({ version, checkoutName: cEntry.name, localName: lEntry.name });
    }
  }

  const codes: PreflightFailureCode[] = [];
  if (localOnly.length > 0) codes.push("LOCAL_AHEAD_OF_CHECKOUT");
  if (missingLocally.length > 0) codes.push("CHECKOUT_AHEAD_OF_LOCAL");
  if (identityMismatches.length > 0) codes.push("IDENTITY_MISMATCH");

  if (codes.length === 0) return { ok: true, matched: c.size };

  const sortByVersion = (a: MigrationIdentity, b: MigrationIdentity) =>
    a.version.localeCompare(b.version);
  return {
    ok: false,
    codes,
    localOnly: localOnly.sort(sortByVersion),
    missingLocally: missingLocally.sort(sortByVersion),
    identityMismatches: identityMismatches.sort((a, b) => a.version.localeCompare(b.version)),
    unavailableReason: null,
  };
}

export function fingerprintMigrationState(entries: readonly MigrationIdentity[]): string {
  const canonical = [...entries]
    .map((e) => `${e.version}_${e.name}`)
    .sort()
    .join("\n");
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i++) {
    const c = canonical.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c + i, 0x85ebca6b) >>> 0;
  }
  return `${entries.length}:${h1.toString(16)}${h2.toString(16)}`;
}

export type DatabaseIncarnation = {
  systemIdentifier: string;
  databaseOid: string;
  postmasterStartTime: string;
  migrationSchemaOid: string;
  migrationTableOid: string;
  publicTableCount: string;
  publicTableOidLow: string;
  publicTableOidHigh: string;
  publicTableOidSum: string;
};

export type LocalDatabaseState = {
  migrations: MigrationIdentity[];
  incarnation: DatabaseIncarnation;
};

export function formatIncarnation(i: DatabaseIncarnation): string {
  return [
    i.systemIdentifier,
    i.databaseOid,
    i.postmasterStartTime,
    i.migrationSchemaOid,
    i.migrationTableOid,
    i.publicTableCount,
    i.publicTableOidLow,
    i.publicTableOidHigh,
    i.publicTableOidSum,
  ].join("|");
}

function hashString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c + i, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16)}${h2.toString(16)}`;
}

export function fingerprintDatabaseState(state: LocalDatabaseState): string {
  return `${fingerprintMigrationState(state.migrations)}@${hashString(
    formatIncarnation(state.incarnation),
  )}`;
}

export async function readCheckoutMigrationState(dir?: string): Promise<MigrationIdentity[]> {
  const mod = await loadMigrationState();
  const entries = mod.scanMigrations(dir ?? mod.MIGRATIONS_DIR);
  return entries.map((e) => ({ version: e.version, name: e.name }));
}

export async function readLocalMigrationState(
  databaseUrl: string,
  lane: string,
): Promise<MigrationIdentity[]> {
  assertLoopbackDatabase(databaseUrl, lane);
  const { Client } = await import("pg");
  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 10_000,
  });
  await client.connect();
  try {
    const { rows } = await client.query<{ version: string; name: string | null }>(
      "select version, name from supabase_migrations.schema_migrations order by version asc",
    );
    return rows.map((r) => ({ version: r.version, name: r.name ?? "" }));
  } finally {
    await client.end().catch(() => {});
  }
}

export async function readLocalDatabaseState(
  databaseUrl: string,
  lane: string,
): Promise<LocalDatabaseState> {
  assertLoopbackDatabase(databaseUrl, lane);
  const { Client } = await import("pg");
  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 10_000,
  });
  await client.connect();
  try {
    await client.query("begin transaction read only isolation level repeatable read");

    const { rows: migrationRows } = await client.query<{
      version: string;
      name: string | null;
    }>("select version, name from supabase_migrations.schema_migrations order by version asc");

    const { rows: incarnationRows } = await client.query<Record<string, string | null>>(
      `select
         (select system_identifier::text from pg_control_system())              as system_identifier,
         (select oid::text from pg_database where datname = current_database()) as database_oid,
         (select pg_postmaster_start_time()::text)                              as postmaster_start_time,
         coalesce(to_regnamespace('supabase_migrations')::oid::text, 'absent')  as migration_schema_oid,
         coalesce(to_regclass('supabase_migrations.schema_migrations')::oid::text, 'absent') as migration_table_oid,
         (select count(*)::text from pg_class
            where relnamespace = 'public'::regnamespace and relkind = 'r')      as public_table_count,
         (select coalesce(min(oid)::text, 'none') from pg_class
            where relnamespace = 'public'::regnamespace and relkind = 'r')      as public_table_oid_low,
         (select coalesce(max(oid)::text, 'none') from pg_class
            where relnamespace = 'public'::regnamespace and relkind = 'r')      as public_table_oid_high,
         (select coalesce(sum(oid::bigint)::text, 'none') from pg_class
            where relnamespace = 'public'::regnamespace and relkind = 'r')      as public_table_oid_sum`,
    );

    await client.query("commit");

    const r = incarnationRows[0] ?? {};
    const need = (k: string): string => {
      const v = r[k];
      if (v === null || v === undefined) {
        throw new Error(`database incarnation could not be read: "${k}" is null`);
      }
      return v;
    };

    return {
      migrations: migrationRows.map((m) => ({ version: m.version, name: m.name ?? "" })),
      incarnation: {
        systemIdentifier: need("system_identifier"),
        databaseOid: need("database_oid"),
        postmasterStartTime: need("postmaster_start_time"),
        migrationSchemaOid: need("migration_schema_oid"),
        migrationTableOid: need("migration_table_oid"),
        publicTableCount: need("public_table_count"),
        publicTableOidLow: need("public_table_oid_low"),
        publicTableOidHigh: need("public_table_oid_high"),
        publicTableOidSum: need("public_table_oid_sum"),
      },
    };
  } finally {
    await client.end().catch(() => {});
  }
}

export function formatPreflightFailure(
  policy: PreflightPolicy,
  context: { branch: string; sha: string; checkoutCount: number; localCount: number },
  verdict: Extract<PreflightVerdict, { ok: false }>,
): string {
  const lines: string[] = [];
  const list = (xs: MigrationIdentity[]) =>
    xs.map((x) => `    ${x.version}_${x.name}`).join("\n");

  lines.push("");
  lines.push("=".repeat(72));
  lines.push("E2E SCHEMA PREFLIGHT FAILED");
  lines.push("=".repeat(72));
  lines.push("");
  lines.push(`Lane:`);
  lines.push(`  ${policy.lane}`);
  lines.push("");
  lines.push(`Checked-out branch:`);
  lines.push(`  ${context.branch} @ ${context.sha}`);
  lines.push("");
  lines.push(`Repository migration state (derived from supabase/migrations):`);
  lines.push(`  ${context.checkoutCount} migration(s) defined by this checkout`);
  lines.push("");
  lines.push(`Local Supabase migration state (read from supabase_migrations.schema_migrations):`);
  lines.push(`  ${context.localCount} migration(s) applied`);
  lines.push("");
  lines.push("Reason:");

  if (verdict.codes.includes("STATE_UNAVAILABLE")) {
    lines.push(`  migration state could not be determined reliably — ${verdict.unavailableReason}`);
  }
  if (verdict.localOnly.length > 0) {
    lines.push("  local database contains migration(s) this checkout does not define:");
    lines.push(list(verdict.localOnly));
    lines.push("");
    lines.push("  Another worktree almost certainly reset this shared stack from its own");
    lines.push("  branch. Running now would test THIS application against THAT schema.");
  }
  if (verdict.missingLocally.length > 0) {
    lines.push("  this checkout defines migration(s) the local database has not applied:");
    lines.push(list(verdict.missingLocally));
  }
  if (verdict.identityMismatches.length > 0) {
    lines.push("  migration identity mismatch — same version, different migration:");
    for (const m of verdict.identityMismatches) {
      lines.push(`    ${m.version}: checkout has "${m.checkoutName}", database has "${m.localName}"`);
    }
  }

  lines.push("");
  lines.push("Do not continue browser E2E against this stack.");
  lines.push("");
  lines.push("What to do:");
  lines.push("  * Obtain or reserve a Supabase stack whose applied migrations match this");
  lines.push("    checkout, and point this lane at it; or");
  lines.push("  * reconcile this checkout with the branch that owns the extra migration(s).");
  lines.push("");
  lines.push("  This guard will NOT reset the stack for you. It is shared with every other");
  lines.push("  worktree on this host (see scripts/worktree-resources.mjs, SHARED_RESOURCES),");
  lines.push("  and a reset would destroy other lanes' in-flight runs.");
  lines.push("=".repeat(72));
  lines.push("");
  return lines.join("\n");
}

export async function runSchemaPreflight(
  policy: PreflightPolicy,
  context: { branch: string; sha: string },
): Promise<PreflightVerdict> {
  let checkout: MigrationIdentity[];
  try {
    checkout = await readCheckoutMigrationState(policy.migrationsDir);
  } catch (err) {
    throw new Error(
      formatPreflightFailure(
        policy,
        { ...context, checkoutCount: 0, localCount: 0 },
        {
          ok: false,
          codes: ["STATE_UNAVAILABLE"],
          localOnly: [],
          missingLocally: [],
          identityMismatches: [],
          unavailableReason: `the checkout's migrations could not be derived: ${
            err instanceof Error ? err.message : String(err)
          }`,
        },
      ),
    );
  }

  let state: LocalDatabaseState;
  try {
    state = await readLocalDatabaseState(policy.databaseUrl, policy.lane);
  } catch (err) {
    throw new Error(
      formatPreflightFailure(
        policy,
        { ...context, checkoutCount: checkout.length, localCount: 0 },
        {
          ok: false,
          codes: ["STATE_UNAVAILABLE"],
          localOnly: [],
          missingLocally: [],
          identityMismatches: [],
          unavailableReason:
            `the local database could not be read: ${
              err instanceof Error ? err.message : String(err)
            }. Is the local Supabase stack running (supabase start)?`,
        },
      ),
    );
  }

  const verdict = compareMigrationState(checkout, state.migrations);
  if (!verdict.ok) {
    throw new Error(
      formatPreflightFailure(
        policy,
        {
          ...context,
          checkoutCount: checkout.length,
          localCount: state.migrations.length,
        },
        verdict,
      ),
    );
  }
  return { ok: true, matched: verdict.matched, state };
}
