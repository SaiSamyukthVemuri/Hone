import type { Client } from "pg";

// Security: each suite requires its own empty disposable database on the local test instance.
export function localBooksTarget(raw: string | undefined, suite: "expenses" | "books") {
  if (!raw) return undefined;
  if (!/^postgres(?:ql)?:\/\/postgres(?::[a-zA-Z0-9_-]+)?@127\.0\.0\.1:55432\/hone_books_test$/.test(raw)) {
    throw new Error("Expected an isolated Books test cluster at 127.0.0.1 port 55432");
  }
  return raw + "_" + suite;
}

export async function assertEmptyBooksDatabase(db: Client, suite: "expenses" | "books") {
  const { rows } = await db.query(`select current_database() as name,
    exists(select from pg_namespace where nspname not in ('public','information_schema') and nspname !~ '^pg_')
    or exists(select from pg_class where relnamespace='public'::regnamespace)
    or exists(select from pg_proc where pronamespace='public'::regnamespace) as occupied`);
  if (rows[0]?.name !== "hone_books_test_" + suite || rows[0].occupied !== false) {
    throw new Error("Refusing to modify an existing or unrecognized database");
  }
}

export function historyPrerequisites(saleTaxSql: string) {
  const commands = saleTaxSql.match(/create or replace function public\.initialize_studio_payment_jurisdiction_from_history(?:_v2)?\([\s\S]*?\n\$\$;/g);
  if (commands?.length !== 2) throw new Error("Missing 0446 history commands");
  return [
    "begin;",
    ...commands,
    "revoke execute on function public.initialize_studio_payment_jurisdiction_from_history(uuid,text,text,text,text,text,boolean,text[],uuid[]) from public, anon, authenticated;",
    "revoke execute on function public.initialize_studio_payment_jurisdiction_from_history_v2(uuid,text,text,text,text,text,boolean,text[],uuid[],uuid[],text) from public, anon, authenticated;",
    "commit;",
  ].join("\n");
}
