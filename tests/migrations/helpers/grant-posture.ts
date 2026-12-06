const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, " ").replace(/\s*([(),;])\s*/g, "$1");
}

export function grantedRoles(
  executableSql: string,
  fn: string,
  args: string,
): string[] {
  const haystack = normalizeSql(executableSql);
  const re = new RegExp(
    `grant\\s+[a-z ,]+?\\s+on\\s+(?:function|routine)\\s+public\\.${escape(fn)}\\(${escape(
      normalizeSql(args),
    )}\\)\\s*to\\s*([^;]+);`,
    "gi",
  );
  const roles: string[] = [];
  for (const m of haystack.matchAll(re)) {
    for (const role of m[1].split(",")) {
      const clean = role.trim().toLowerCase().replace(/^"|"$/g, "");
      if (clean) roles.push(clean);
    }
  }
  return roles.sort();
}

export function revokedRoles(
  executableSql: string,
  fn: string,
  args: string,
): string[] {
  const haystack = normalizeSql(executableSql);
  const re = new RegExp(
    `revoke\\s+[a-z ,]+?\\s+on\\s+(?:function|routine)\\s+public\\.${escape(fn)}\\(${escape(
      normalizeSql(args),
    )}\\)\\s*from\\s*([^;]+);`,
    "gi",
  );
  const roles: string[] = [];
  for (const m of haystack.matchAll(re)) {
    for (const role of m[1].split(",")) {
      const clean = role.trim().toLowerCase().replace(/^"|"$/g, "");
      if (clean) roles.push(clean);
    }
  }
  return roles.sort();
}

export const REQUIRED_REVOKES = ["anon", "authenticated", "public", "service_role"];

export const BLANKET_FUNCTION_GRANT =
  /grant\s+[a-z ,]+?\s+on\s+all\s+(?:functions|routines)\s+in\s+schema/i;
