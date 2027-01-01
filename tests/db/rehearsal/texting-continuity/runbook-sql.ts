import { readFileSync } from "node:fs";
import path from "node:path";

const RUNBOOK = readFileSync(path.resolve(__dirname, "../../../../docs/runbooks/sms-p0-activation.md"), "utf8");

// The SQL an operator copies from the runbook, read from the runbook itself: the first block after the marker, with each <placeholder> filled.
export function runbookSql(marker: string, values: Record<string, string> = {}): string {
  const from = RUNBOOK.indexOf(marker);
  if (from < 0) throw new Error(`the runbook no longer says: ${marker}`);
  const block = /```sql\n([\s\S]*?)```/.exec(RUNBOOK.slice(from));
  if (!block) throw new Error(`no SQL after: ${marker}`);
  const sql = Object.entries(values).reduce((text, [name, value]) => {
    if (!text.includes(`<${name}>`)) throw new Error(`the SQL after "${marker}" has no <${name}>`);
    return text.replaceAll(`<${name}>`, value.replaceAll("'", "''"));
  }, block[1]!);
  const left = /<[A-Za-z][A-Za-z0-9 _-]*>/.exec(sql);
  if (left) throw new Error(`the SQL after "${marker}" still has ${left[0]}`);
  return sql.replace(/^ {3}/gm, "").trim().replace(/;$/, "");
}

export const RECOVERY = {
  count: "**Count them, read-only, straight after the deploy.**",
  find: "**Find their message ids, read-only.**",
  hold: "Tie the row stamps to the message",
  record: "Record the STOP with the tool",
} as const;

export const ROLLBACK = {
  still_on: "**List each paused studio that still has a texting choice on, read-only.**",
  turn_off: "**Turn off all four texting choices of each studio on that list.**",
} as const;
