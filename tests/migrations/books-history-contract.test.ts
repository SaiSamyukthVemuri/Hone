import { historyPrerequisites } from "../practice-finance-db/local-target";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const sql = (name: string, down = false) => readFileSync(
  down ? `supabase/rollbacks/${name}.down.sql` : `supabase/migrations/${name}.sql`, "utf8",
);
function commands(source: string) {
  const functions = source.match(/create or replace function public\.initialize_studio_payment_jurisdiction_from_history(?:_v2)?\([\s\S]*?\n\$\$;/g);
  expect(functions).toHaveLength(2);
  return functions ?? [];
}

it("extends both history checks only for the studio's Books tables and restores exact predecessors", () => {
  let prior = commands(sql("0446_sale_tax"));
  expect(commands(historyPrerequisites(sql("0446_sale_tax")))).toEqual(prior);
  expect(() => historyPrerequisites("")).toThrow("Missing 0446 history commands");
  for (const [name, tables] of [
    ["0569_practice_expenses", ["expenses", "recurring_expenses"]],
    ["0570_practice_books_v2", ["external_income", "budgets", "finance_settings"]],
    ["0598_books_stripe_fees", ["stripe_records", "stripe_reads"]],
  ] as const) {
    const up = sql(name);
    const down = sql(name, true);
    expect(commands(down)).toEqual(prior);
    const next = commands(up);
    for (const [i, command] of next.entries()) {
      const digest = (fn: string) => createHash("md5").update(fn.split("as $$")[1].split("$$;")[0]).digest("hex");
      expect(up).toContain(digest(prior[i]));
      expect(down).toContain(digest(command));
      const comment = "     -- Books data without a jurisdiction cannot establish the studio currency.\n";
      const at = command.lastIndexOf(comment);
      expect(at).toBeGreaterThan(0);
      let stripped = command.slice(0, at) + command.slice(at + comment.length);
      for (const table of tables) {
        const pin = `    'practice_${table}',\n`;
        const check = `     or exists (select 1 from public.practice_${table} b where b.studio_id = p_studio_id)\n`;
        expect(command).toContain(pin);
        expect(command).toContain(check);
        stripped = stripped.replace(pin, "").replace(check, "");
      }
      expect(stripped).toBe(prior[i]);
    }
    prior = next;
  }
});

it("provides the restricted service role needed by the standalone budget trigger revoke", () => {
  const fixture = readFileSync("tests/practice-finance-db/stub-schema.sql", "utf8");
  expect(sql("0570_practice_books_v2")).toContain(
    "revoke all on function books_internal.enforce_budget_currency() from public, anon, authenticated, service_role;",
  );
  expect(fixture).toContain("if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;");
});
