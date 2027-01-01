import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0746_owner_studio_country_currency.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0746_owner_studio_country_currency.down.sql", "utf8");
const booksFees = readFileSync("supabase/migrations/0598_books_stripe_fees.sql", "utf8");

const COMMANDS = [
  "get_studio_payment_country_display(uuid)",
  "set_studio_payment_country_as_owner(uuid, text, text, boolean)",
];
const HELPERS = ["studio_payment_trace(uuid)", "studio_country_change_block(uuid)", "studio_has_configured_prices(uuid)"];

function arrayLiteral(sql: string, name: string): string[] {
  const match = new RegExp(`${name} constant text\\[\\] := array\\[([^\\]]*)\\]`).exec(sql);
  if (!match?.[1]) throw new Error(`no ${name} array`);
  return [...match[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!).sort();
}

describe("0746 owner studio country and currency", () => {
  it("is the repository maximum while nothing sits above it", () => {
    expect(isRepoMax("0746")).toBe(true);
  });

  it("applies before the app and wraps both directions in a transaction with a lock timeout", () => {
    expect(up.startsWith("-- ORDER: apply this BEFORE the application change ships\n")).toBe(true);
    for (const sql of [up, down]) {
      expect(sql).toMatch(/^begin;\nset local lock_timeout = '5s';/m);
      expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    }
  });

  it("grants the two commands to authenticated only and the helpers to no role", () => {
    for (const fn of [...COMMANDS, ...HELPERS]) {
      expect(up).toContain(`revoke all on function public.${fn} from public, anon, authenticated, service_role;`);
    }
    for (const fn of COMMANDS) {
      expect(up).toContain(`grant execute on function public.${fn} to authenticated;`);
    }
    const grants = up.split("\n").filter((line) => line.startsWith("grant "));
    expect(grants).toHaveLength(COMMANDS.length);
    for (const grant of grants) expect(grant).toMatch(/ to authenticated;$/);
  });

  it("covers exactly the money-table universe of the from-history command it delegates to", () => {
    const fromHistory = booksFees.slice(booksFees.indexOf("create or replace function public.initialize_studio_payment_jurisdiction_from_history("));
    const universe = arrayLiteral(fromHistory, "c_money_universe");
    const covered = [
      ...arrayLiteral(up, "c_account_tables"),
      ...arrayLiteral(up, "c_money_tables"),
      ...arrayLiteral(up, "c_books_tables"),
      ...arrayLiteral(up, "c_other_tables"),
    ].sort();
    expect(covered).toEqual(universe);
    expect(new Set(covered).size).toBe(covered.length);
  });

  it("files each table where its rows are checked, and leaves unchecked only the tables read by name", () => {
    expect(arrayLiteral(up, "c_account_tables")).toEqual([
      "client_payment_methods", "client_stripe_customers", "payment_recovery_tokens", "practice_stripe_reads",
      "stripe_account_provisioning_attempts", "stripe_customer_provisioning_attempts",
    ]);
    expect(arrayLiteral(up, "c_books_tables")).toEqual([
      "practice_budgets", "practice_expenses", "practice_external_income", "practice_recurring_expenses",
    ]);
    expect(arrayLiteral(up, "c_other_tables")).toEqual([
      "client_pricing", "practice_finance_settings", "services", "sessions", "stripe_events", "studio_payment_settings", "studios",
    ]);
  });

  it("locks the Books settings row before the studio row, the order the budget save uses", () => {
    const body = up.slice(up.indexOf("create function public.set_studio_payment_country_as_owner("));
    const books = body.indexOf("from public.practice_finance_settings f where f.studio_id = p_studio_id for update;");
    expect(books).toBeGreaterThan(0);
    expect(body.indexOf("from public.studios st where st.id = p_studio_id for update;")).toBeGreaterThan(books);
  });

  it("checks the owner before anything else and delegates a first save to the from-history command", () => {
    const body = up.slice(up.indexOf("create function public.set_studio_payment_country_as_owner("));
    const actor = body.indexOf("v_actor := public.session_actor_practitioner(p_studio_id);");
    const owner = body.indexOf("if public.is_studio_owner(p_studio_id) is not true then");
    const lock = body.indexOf("pg_advisory_xact_lock(hashtextextended('studio_tax_settings:'");
    expect(actor).toBeGreaterThan(0);
    expect(owner).toBeGreaterThan(actor);
    expect(lock).toBeGreaterThan(owner);
    expect(body.indexOf("for no key update")).toBeGreaterThan(lock);
    expect(body).toContain("public.initialize_studio_payment_jurisdiction_from_history(");
    expect(body).toMatch(/v_confirmed, null, null\) r;/);
  });

  it("drops only what it created", () => {
    expect(down.match(/^drop function /gm)).toHaveLength(5);
    expect(down).not.toMatch(/drop table|delete from|update public\./i);
  });
});
