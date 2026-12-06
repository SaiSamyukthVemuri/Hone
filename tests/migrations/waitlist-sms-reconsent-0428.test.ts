import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

// HON-93 / 0428: source contract for waitlist text re-consent (Privacy addendum D.3). Behaviour is proved in
// tests/db/waitlist-sms-reconsent-0428.db.test.ts. NO isRepoMax pin: it is a claim about the tree and goes red in composition.

const ROOT = process.cwd();
const UP = readFileSync(path.join(ROOT, "supabase/migrations/0428_waitlist_sms_reconsent.sql"), "utf8");
const DOWN = readFileSync(path.join(ROOT, "supabase/rollbacks/0428_waitlist_sms_reconsent.down.sql"), "utf8");
const code = (sql: string) => sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
const fnBody = (name: string) => {
  const start = code(UP).indexOf(`create or replace function public.${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return code(UP).slice(start, code(UP).indexOf("\n$$;", start));
};

const SERVICE_FNS = [
  "public.waitlist_sms_reconsent_entry(uuid, uuid, uuid)",
  "public.waitlist_sms_reconsent_state(uuid, uuid, jsonb, text[], bytea)",
  "public.begin_waitlist_sms_reconsent(uuid, uuid, jsonb, text[], text, bytea)",
  "public.record_waitlist_sms_reconsent(uuid, uuid, text, jsonb, text[], text, bytea, text, text)",
];
const TABLES = ["public.waitlist_sms_reconsent_attempts", "public.waitlist_sms_reconsent_events"];

describe("0428 up", () => {
  it("opens its own transaction with a local lock timeout", () => {
    expect(code(UP)).toMatch(/^begin;\n\nset local lock_timeout = '5s';/m);
    expect(code(UP).trimEnd().endsWith("commit;")).toBe(true);
  });

  it("revokes every service function from all four roles by name and grants back to service_role only", () => {
    for (const fn of SERVICE_FNS) {
      for (const role of ["public", "anon", "authenticated", "service_role"]) {
        expect(UP, `${fn} from ${role}`).toContain(`revoke execute on function ${fn} from ${role};`);
      }
      expect(UP).toContain(`grant execute on function ${fn} to service_role;`);
    }
    expect(code(UP)).not.toMatch(/grant [^;]*waitlist_sms_reconsent_assess/);
    expect(code(UP)).not.toMatch(/grant [^;]*waitlist_sms_reconsent_guard/);
  });

  it("both tables: RLS forced, every privilege revoked, no grant", () => {
    for (const t of TABLES) {
      expect(UP).toContain(`alter table ${t} force row level security;`);
      expect(UP).toContain(`revoke all on ${t} from public, anon, authenticated, service_role;`);
      expect(code(UP)).not.toMatch(new RegExp(`grant [^;]* on (table )?${t.replace(".", "\\.")}\\b`));
    }
  });

  it("stores no number, no last four and no code: keyed hashes only", () => {
    for (const t of ["waitlist_sms_reconsent_attempts", "waitlist_sms_reconsent_events"]) {
      const start = code(UP).indexOf(`create table public.${t} (`);
      const ddl = code(UP).slice(start, code(UP).indexOf(");\n", start));
      expect(ddl).toContain("phone_hash       ".trim());
      expect(ddl).not.toMatch(/\b(phone_e164|phone text|last_four|last4|code text|payload)\b/);
    }
  });

  it("both tables are deleted with their entry (erasure) and studio", () => {
    expect((code(UP).match(/references public\.new_client_waitlist_entries\(id\) on delete cascade/g) ?? []).length).toBe(2);
    expect((code(UP).match(/references public\.studios\(id\) on delete cascade/g) ?? []).length).toBe(2);
  });

  it("the wording text and version are stored with each verified agreement", () => {
    expect(UP).toMatch(/wording_text\s+text\s+not null/);
    expect(UP).toMatch(/wording_version\s+text\s+not null/);
    expect(UP).toMatch(/verification_method text\s+not null default 'sms_otp' check \(verification_method = 'sms_otp'\)/);
  });

  it("never lifts an unknown-sender STOP, a practitioner withdrawal or an unexplained stamp; keyring gap fails closed", () => {
    const a = fnBody("waitlist_sms_reconsent_assess");
    expect(a).toMatch(/and not f\.keyring_gap and not f\.unknown_stop and not f\.practitioner_stamp\s+and not f\.unexplained_stamp/);
    expect(a).toContain("st.src is distinct from 'twilio_stop'");
    expect(a).toContain("not exists (select 1 from public.sms_platform_numbers x where x.phone_e164 = s.sender_e164) as studio_sender");
  });

  it("decides 'later than every STOP' by ledger sequence, with the watermark read under a SHARE lock", () => {
    expect(fnBody("waitlist_sms_reconsent_assess")).toContain("l.rc_watermark >= coalesce(l.max_stop_seq, 0)");
    const begin = fnBody("begin_waitlist_sms_reconsent");
    expect(begin.indexOf("lock table public.sms_keyword_events in share mode;")).toBeGreaterThan(-1);
    expect(begin.indexOf("lock table public.sms_keyword_events in share mode;")).toBeLessThan(
      begin.indexOf("select coalesce(max(s.seq), 0) into v_mark from public.sms_keyword_events s;"),
    );
    expect(fnBody("record_waitlist_sms_reconsent")).toMatch(/if \(a ->> 'max_stop_seq'\)::bigint > v_mark then\s+return 'stopped_since';/);
  });

  it("the code request refuses a paused studio, and limits per link, per number and per studio", () => {
    const begin = fnBody("begin_waitlist_sms_reconsent");
    expect(begin).toMatch(/if public\.studio_sms_paused\(p_studio_id\) then\s+return 'paused';/);
    expect(begin).toContain("t.nonce_hash = p_nonce_hash and t.created_at > pg_catalog.clock_timestamp() - interval '1 day') >= 3");
    expect(begin).toContain("x.h_key_id = t.hash_key_id and x.h_hash = t.phone_hash)) >= 5");
    expect(begin).toContain("t.studio_id = p_studio_id and t.created_at > pg_catalog.clock_timestamp() - interval '1 hour') >= 30");
  });

  // Codex P2 4818889047: two requests for DIFFERENT entries both counted 29 and both inserted. The count and the insert are serialised
  // per studio, then per number (every held key's hash), always in that order, by transaction-scoped advisory locks.
  it("serialises the limit count and the insert per studio, then per number, before counting", () => {
    const begin = fnBody("begin_waitlist_sms_reconsent");
    const studioLock = begin.indexOf(
      "perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('waitlist_sms_reconsent:studio:' || p_studio_id::text, 0));",
    );
    const phoneLoop = begin.search(
      /for v_lock in\s+select distinct pg_catalog\.hashtextextended\('waitlist_sms_reconsent:phone:' \|\| x\.h_key_id \|\| ':' \|\| pg_catalog\.encode\(x\.h_hash, 'hex'\), 0\)\s+from public\.sms_phone_hash_set\(p_phone_hashes\) x\s+order by 1\s+loop\s+perform pg_catalog\.pg_advisory_xact_lock\(v_lock\);\s+end loop;/,
    );
    const firstCount = begin.indexOf("select count(*) from public.waitlist_sms_reconsent_attempts");
    expect(studioLock).toBeGreaterThan(-1);
    expect(phoneLoop).toBeGreaterThan(studioLock);
    expect(firstCount).toBeGreaterThan(phoneLoop);
    expect(begin.indexOf("insert into public.waitlist_sms_reconsent_attempts")).toBeGreaterThan(firstCount);
    // Transaction-scoped only: a session lock would outlive the call in a pooled connection.
    expect(code(UP)).not.toMatch(/pg_advisory_lock\(|pg_try_advisory/);
  });

  it("the writer: compare-and-set on the stored number, single use per link", () => {
    const rec = fnBody("record_waitlist_sms_reconsent");
    expect(rec).toMatch(/if v_phone is distinct from p_expected_phone then\s+return 'number_changed';/);
    expect(rec).toMatch(/where r\.nonce_hash = p_nonce_hash\) then\s+return 'used';/);
    expect(code(UP)).toMatch(/nonce_hash\s+bytea\s+not null unique/);
  });

  it("touches neither the STOP ledger, the consent ledger nor the appointment verdict", () => {
    expect(code(UP)).not.toMatch(/(insert into|update|delete from) public\.(sms_keyword_events|sms_consent_events|clients|new_client_waitlist_entries)\b/);
    expect(code(UP)).not.toMatch(/function public\.sms_send_permission_facts/);
    expect(code(UP)).not.toMatch(/phone_verified_at|mobile_verified_at/);
  });

  it("carries an in-file privilege self-check", () => {
    const check = UP.slice(UP.indexOf("-- In-file self-check"));
    for (const name of [...SERVICE_FNS, ...TABLES, "public.waitlist_sms_reconsent_assess(uuid, uuid, jsonb, text[])"]) {
      expect(check, name).toContain(name);
    }
    expect(check).toContain("raise exception '0428 self-check:");
  });
});

describe("0428 down", () => {
  it("drops everything 0428 added and nothing else", () => {
    for (const t of TABLES) expect(DOWN).toContain(`drop table if exists ${t};`);
    for (const fn of [...SERVICE_FNS, "public.waitlist_sms_reconsent_assess(uuid, uuid, jsonb, text[])", "public.waitlist_sms_reconsent_guard()"]) {
      expect(DOWN).toContain(`drop function if exists ${fn};`);
    }
    expect(code(DOWN)).not.toMatch(/sms_keyword_events|sms_consent_events|sms_send_permission_facts/);
  });
});
