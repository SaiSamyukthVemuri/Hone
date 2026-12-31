// Compares the privileges the database really grants with the ones recorded in permission-coverage.registry.ts, for the migrations that
// database has. A command no applied migration creates must be ABSENT; every other command must have exactly its recorded grants.

/** Grants a command keeps until the named migration changes them. */
export const GRANTS_BEFORE_MIGRATION: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "0375": { set_client_portrait: "-u-D" },
};

export function expectedRpcPrivileges(
  recorded: Readonly<Record<string, string>>,
  history: { readonly applied: ReadonlySet<string>; readonly functions: ReadonlySet<string> },
): Record<string, string> {
  const earlier = Object.fromEntries(Object.entries(GRANTS_BEFORE_MIGRATION).flatMap(([m, grants]) => (history.applied.has(m) ? [] : Object.entries(grants))));
  return Object.fromEntries(
    Object.entries({ ...recorded, ...earlier }).map(([name, grants]) => [name, history.functions.has(name) ? grants : "ABSENT"]),
  );
}

export function rpcPrivilegeDrift(
  names: readonly string[],
  live: Readonly<Record<string, string>>,
  expected: Readonly<Record<string, string>>,
): string[] {
  return names.filter((n) => live[n] !== expected[n]).map((n) => `${n}: expected ${expected[n]}, database ${live[n]}`);
}
