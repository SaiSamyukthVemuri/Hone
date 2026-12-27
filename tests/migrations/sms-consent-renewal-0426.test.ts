import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const DIR = "supabase/migrations";
const file = () => readdirSync(DIR).find((f) => f.startsWith("0426_"));
const sql = () => readFileSync(`${DIR}/${file()}`, "utf8");
const down = () => readFileSync(`supabase/rollbacks/${file()!.replace(/\.sql$/, ".down.sql")}`, "utf8");
const fnBody = (text: string, name: string) => {
  const start = text.indexOf(`create or replace function public.${name}(`);
  expect(start, `${name} not found`).toBeGreaterThan(-1);
  return text.slice(start, text.indexOf("\n$$;", start) + "\n$$;".length);
};
const FACTS = "public.sms_send_permission_facts(uuid, text, timestamptz, jsonb, text[])";
const RECORD7 = "public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text, text)";
const RECORD6 = "public.record_sms_consent(uuid, uuid, text, public.sms_consent_purpose[], text, text)";
describe("0426: renewal facts and the practitioner-requested source", () => {
  it("exists and opens its own transaction with a lock timeout", () => {
    expect(file()).toBe("0426_sms_consent_renewal.sql");
    const s = sql();
    expect(s).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
    expect(s.trimEnd().endsWith("commit;")).toBe(true);
  });
  it("sms_send_permission_facts is 0423's body plus last_version, with the clients compared by their stored canonical number", () => {
    const original = fnBody(readFileSync(`${DIR}/0423_studio_sms_sender_for_send.sql`, "utf8"), "sms_send_permission_facts");
    const ORIGINAL_OBJ = `               'verified_after_row_stamp', coalesce(c.last_verified_at > p_row_stop_at, false)))`;
    const NEW_OBJ =
      `               'verified_after_row_stamp', coalesce(c.last_verified_at > p_row_stop_at, false),\n` +
      `               -- HON-93 0426: the wording version of this purpose's LATEST consent row (the application decides renewal)\n` +
      `               'last_version', c.last_version))`;
    const ORIGINAL_AGG = `                 max(e.created_at) filter (where e.phone_verified_at is not null) as last_verified_at\n`;
    const NEW_AGG =
      `                 max(e.created_at) filter (where e.phone_verified_at is not null) as last_verified_at,\n` +
      `                 (pg_catalog.array_agg(e.wording_version order by e.created_at desc, e.id desc))[1] as last_version\n`;
    const ORIGINAL_CLIENT = `         and public.sms_normalized_phone(c.phone) = v.phone\n`;
    const NEW_CLIENT = `         and c.sms_phone = v.phone\n`;
    expect(original).toContain(ORIGINAL_CLIENT);
    expect(original).toContain(ORIGINAL_OBJ);
    expect(original).toContain(ORIGINAL_AGG);
    expect(fnBody(sql(), "sms_send_permission_facts")).toBe(original.replace(ORIGINAL_CLIENT, NEW_CLIENT).replace(ORIGINAL_OBJ, NEW_OBJ).replace(ORIGINAL_AGG, NEW_AGG));
  });
  it("the source check is widened to exactly the two sources, under its stored name", () => {
    const s = sql();
    expect(s).toContain("alter table public.sms_consent_events drop constraint if exists sms_consent_events_source_check;");
    expect(s).toContain(
      "alter table public.sms_consent_events add constraint sms_consent_events_source_check check (source in ('public_booking', 'legacy_client_row', 'practitioner_requested'));",
    );
  });
  it("record_sms_consent: 0409's body with the source as an explicit, validated argument", () => {
    const original = fnBody(readFileSync(`${DIR}/0409_sms_consent_ledger.sql`, "utf8"), "record_sms_consent");
    const next = fnBody(sql(), "record_sms_consent");
    expect(next).toContain("  p_wording_version text,\n  p_source          text\n) returns integer");
    expect(next).toContain("if p_source is null or p_source not in ('public_booking', 'practitioner_requested') then");
    expect(next).toContain("select p_studio_id, p_client_id, v_phone, p.purpose, p_source, p_wording_text, p_wording_version");
    expect(next).not.toContain("'public_booking', p_wording_text");
    for (const line of [
      "   for share;",
      "  if public.sms_normalized_phone(coalesce(p_agreed_phone, '')) is distinct from v_phone then\n    return 0;",
      "insert into public.sms_consent_events (studio_id, client_id, phone_e164, purpose, source, wording_text, wording_version)",
    ]) {
      expect(original).toContain(line);
      expect(next).toContain(line);
    }
    expect(next).not.toMatch(/phone_verified_at|verification_method/);
  });
  it("the 6-argument form stays for #1941's booking call: a public_booking wrapper over the 7-argument form, never dropped", () => {
    const s = sql();
    expect(s).not.toContain(`drop function if exists ${RECORD6}`);
    const start = s.indexOf("create or replace function public.record_sms_consent(", s.indexOf("p_source          text\n) returns integer"));
    const wrapper = s.slice(start, s.indexOf("\n$$;", start));
    expect(wrapper).toContain("  p_wording_version text\n) returns integer\nlanguage sql\nsecurity invoker\nset search_path = pg_catalog, pg_temp");
    expect(wrapper).toContain(
      "select public.record_sms_consent(p_studio_id, p_client_id, p_agreed_phone, p_purposes, p_wording_text, p_wording_version, 'public_booking');",
    );
    expect(wrapper).not.toMatch(/\b(insert|update|delete)\b/i);
  });
  it("grants are restated by name for every role, service_role alone executes, and a self-check proves it", () => {
    const s = sql();
    for (const fn of [FACTS, RECORD7, RECORD6]) {
      for (const role of ["public", "anon", "authenticated", "service_role"]) expect(s, `${fn} ${role}`).toContain(`revoke execute on function ${fn} from ${role};`);
      expect(s).toContain(`grant execute on function ${fn} to service_role;`);
      expect(s).not.toMatch(new RegExp(`grant execute on function ${fn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} to (anon|authenticated|public)`));
    }
    expect(s).toContain("0426 self-check");
    expect(s).toContain(`'${RECORD6}'`);
    expect(s).not.toContain("the 6-argument record_sms_consent still exists");
  });
  it("HELP's studio lookup: service_role only, names the studio for exactly one ACTIVE number, nothing else", () => {
    const s = sql();
    const body = fnBody(s, "sms_help_studio_for_number");
    expect(body).toContain("p_phone_number text");
    expect(body).toMatch(/returns table \(studio_name text, display_name text, help_contact text\)/);
    expect(body).toContain("null::text as display_name");
    expect(body).toContain("null::text as help_contact");
    expect(body).toContain("security definer");
    expect(body).toContain("set search_path = pg_catalog, pg_temp");
    expect(body).toContain("s.status = 'active'");
    expect(body).toContain("s.phone_number = p_phone_number");
    expect(body).toMatch(/having pg_catalog\.count\(\*\) = 1/);
    expect(body).not.toContain("resolve_approved_studio_sms_sender");
    expect(body).not.toMatch(/\bclients\b|\b(insert|update|delete)\b/i);
    expect(body).not.toMatch(/returns[^\n]*studio_id/);
    expect(s).not.toContain("studio_for_sms_sender_number");
    const fn = "public.sms_help_studio_for_number(text)";
    for (const role of ["public", "anon", "authenticated", "service_role"]) expect(s, role).toContain(`revoke execute on function ${fn} from ${role};`);
    expect(s).toContain(`grant execute on function ${fn} to service_role;`);
    expect(s).not.toMatch(/grant execute on function public\.sms_help_studio_for_number\(text\) to (anon|authenticated|public)/);
    expect(s).toContain("'public.sms_help_studio_for_number(text)'");
    expect(down()).toContain(`drop function if exists ${fn};`);
  });
  it("writes no rows (no top-level DML)", () => {
    const outside = sql().replace(/\$\$[\s\S]*?\$\$/g, "").replace(/\$down\$[\s\S]*?\$down\$/g, "");
    expect(outside).not.toMatch(/^\s*(insert|update|delete|truncate)\b/im);
  });
  it("the down file refuses while practitioner_requested rows exist, then restores 0409's writer and 0423's reader", () => {
    const d = down();
    expect(d).toMatch(/^begin;\nset local lock_timeout = '5s';$/m);
    expect(d).toContain("where source = 'practitioner_requested'");
    expect(d).toContain(`drop function if exists ${RECORD7};`);
    expect(fnBody(d, "record_sms_consent")).toBe(fnBody(readFileSync(`${DIR}/0409_sms_consent_ledger.sql`, "utf8"), "record_sms_consent"));
    expect(fnBody(d, "sms_send_permission_facts")).toBe(
      fnBody(readFileSync(`${DIR}/0423_studio_sms_sender_for_send.sql`, "utf8"), "sms_send_permission_facts"),
    );
    expect(d).toContain("check (source in ('public_booking', 'legacy_client_row'))");
    for (const fn of [FACTS, RECORD6]) expect(d).toContain(`grant execute on function ${fn} to service_role;`);
  });
});
