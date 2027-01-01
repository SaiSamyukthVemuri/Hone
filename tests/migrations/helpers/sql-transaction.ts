// The transaction rule of CLAUDE.md §5 as a pure check, shared by the migration and down-file guards.

/**
 * SQL with `--` line comments and `/* *\/` block comments removed, outside string literals and dollar quotes.
 * With `blankBodies`, the contents of every dollar-quoted body and string literal are dropped too, leaving only
 * the executable top-level statements: text inside a function body never arms the migration's own lock timeout.
 */
export function stripSqlComments(sql: string, blankBodies = false): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i);
    const dollar = rest.match(/^\$[A-Za-z_]*\$/);
    if (dollar) {
      const end = sql.indexOf(dollar[0], i + dollar[0].length);
      const stop = end === -1 ? sql.length : end + dollar[0].length;
      out += blankBodies ? `${dollar[0]}${dollar[0]}` : sql.slice(i, stop);
      i = stop;
    } else if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length && !(sql[j] === "'" && sql[j + 1] !== "'")) j += sql[j] === "'" ? 2 : 1;
      out += blankBodies ? "''" : sql.slice(i, j + 1);
      i = j + 1;
    } else if (rest.startsWith("--")) {
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? sql.length : nl;
    } else if (rest.startsWith("/*")) {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
    } else {
      out += sql[i++];
    }
  }
  return out;
}

/** Why a migration's text breaks the rule, or null when it follows it. Pure. */
export function transactionProblem(sql: string): string | null {
  // Top-level statements only: comments are stripped and function bodies and string literals blanked first, so a
  // `;`, `begin` or `commit` inside them never splits or ends anything.
  const statements = stripSqlComments(sql, true)
    .toLowerCase()
    .split(";")
    .map((st) => st.trim().replace(/\s+/g, " "))
    .filter((st) => st !== "");
  const isBegin = (st: string) => /^(begin|start transaction)\b/.test(st);
  const isEnd = (st: string) => /^(commit|end|rollback|abort)\b/.test(st);
  const isLock = (st: string) => /^set local lock_timeout\b/.test(st);
  const isSetting = (st: string) => /^(set|reset)\b/.test(st);

  if (!statements.some(isBegin)) return "no `begin;` of its own";
  if (!/^(commit|end)\b/.test(statements[statements.length - 1])) return "does not end with `commit;`";
  if (!statements.some(isLock)) return "no `set local lock_timeout`";

  // Walk the statements. A transaction arms only after its own `set local lock_timeout`; ending it resets the setting.
  let inTx = false;
  let armed = false;
  for (const st of statements) {
    const shown = `\`${st.slice(0, 40)}\``;
    if (isBegin(st)) {
      if (inTx) return `${shown} opens a transaction inside another`;
      inTx = true;
      armed = false;
    } else if (isEnd(st)) {
      if (!inTx) return `${shown} is outside the transaction`;
      inTx = false;
      armed = false;
    } else if (isLock(st)) {
      if (!inTx) return "`set local lock_timeout` is outside the transaction, so it never arms";
      armed = true;
    } else if (!inTx) {
      return `${shown} runs outside the transaction, with no lock timeout`;
    } else if (!armed && !isSetting(st)) {
      return `${shown} runs before \`set local lock_timeout\` arms in its transaction`;
    }
  }
  return null;
}
