import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { compareContinuity, continuitySql, readResult, readHashedContinuity } from "../../scripts/sms-continuity-check.mjs";

import { ledgerPhoneArgs } from "@/lib/sms/phone-hash";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const AT = "2026-12-22T06:00:00Z";
const BEFORE = {
  phase: "before", studio: STUDIO, at: AT, country: "CA",
  switches: { confirmations: true, reminder_24h: true, reminder_2h: false, waitlist: true },
  textable: { confirmations: 45, reminders: 45, united_states: 2, without_email: 1 },
  not_textable: { no_consent: 12, stopped: 1, no_usable_phone: 0 },
  waitlist: { sendable: 0, recorded_by_studio: 0 },
  due_48h: { reminder_24h: 4, reminder_2h: 0, united_states: 1, without_email: 0 },
  last_7_days: { tried: 15, delivered: 13, failed: 1 },
  registered_number_ending: null,
};
const AFTER = { ...BEFORE, phase: "after", textable: { ...BEFORE.textable, united_states: 0 }, due_48h: { ...BEFORE.due_48h, united_states: 0 }, last_7_days: { tried: 15, delivered: 14, failed: 1 }, registered_number_ending: "0100" };
const stops = (r: { lines: string[] }) => r.lines.filter((l) => l.startsWith("STOP"));

describe("compareContinuity", () => {
  it("passes when only the listed differences are there, and names each", () => {
    const r = compareContinuity(BEFORE, AFTER);
    expect(r.ok).toBe(true);
    expect(r.lines.filter((l: string) => l.startsWith("expected")).map((l: string) => l.split(" ")[1])).toEqual(["textable.united_states", "due_48h.united_states", "last_7_days.delivered"]);
  });
  it.each<[string, object, RegExp]>([
    ["a switch went off", { switches: { ...BEFORE.switches, reminder_24h: false } }, /switches\.reminder_24h was true, is false/],
    ["one client fewer can be texted", { textable: { ...AFTER.textable, reminders: 44 } }, /textable\.reminders was 45, is 44/],
    ["a reminder due soon would not go", { due_48h: { ...AFTER.due_48h, reminder_24h: 3 } }, /due_48h\.reminder_24h was 4, is 3/],
    ["a delivery went missing", { last_7_days: { tried: 15, delivered: 12, failed: 1 } }, /last_7_days\.delivered was 13, is 12/],
    ["a value is absent", { switches: {} }, /switches\.confirmations was true, is undefined/],
    ["another studio's result", { studio: "22222222-2222-4222-8222-222222222222" }, /studio was/],
  ])("stops when %s", (_name, change, message) => {
    const r = compareContinuity(BEFORE, { ...AFTER, ...change });
    expect(r.ok).toBe(false);
    expect(stops(r).join("\n")).toMatch(message);
  });
  it("stops before the release when the studio has no Canadian country, or waitlist consents it recorded itself", () => {
    expect(stops(compareContinuity({ ...BEFORE, country: null }, { ...AFTER, country: null })).join()).toMatch(/verified country/);
    const waitlist = { sendable: 1, recorded_by_studio: 1 };
    expect(stops(compareContinuity({ ...BEFORE, waitlist }, { ...AFTER, waitlist })).join()).toMatch(/the owner decides/);
    expect(compareContinuity(AFTER, BEFORE).ok).toBe(false);
  });
});

describe("continuitySql", () => {
  it("is one statement that reads, for one studio at one time", () => {
    for (const phase of ["before", "after"]) {
      const sql = continuitySql({ studio: STUDIO, phase, at: AT }, {});
      expect(sql.startsWith("with ask as (select '11111111")).toBe(true);
      expect(sql.indexOf(";")).toBe(sql.length - 1);
      expect(sql).toContain("not pg_catalog.row_security_active('public.clients'::regclass)");
      if (phase==="after") {
        expect(sql).toContain("not pg_catalog.row_security_active('public.waitlist_sms_reconsent_events'::regclass)");
        expect(sql).toContain("not pg_catalog.row_security_active('public.sms_keyword_events'::regclass)");
      }
      expect(sql).not.toMatch(/\b(insert|update|delete|alter|create|drop|truncate|lock)\b/i);
    }
  });
  it("asks the older schema nothing it does not have", () => {
    expect(continuitySql({ studio: STUDIO, phase: "before", at: AT })).not.toMatch(/sms_send_permission_facts|sms_platform_numbers|sms_consent_text_version/);
  });
  it.each([
    [{ studio: "x' or true --", phase: "before", at: AT }, /--studio/],
    [{ studio: STUDIO, phase: "during", at: AT }, /--phase/],
    [{ studio: STUDIO, phase: "after", at: "today" }, /--at/],
  ])("refuses %o", (ask, message) => {
    expect(() => continuitySql(ask)).toThrow(message);
  });
});

it("readResult reads the bare object, a row, and the Supabase CLI's rows", () => {
  for (const shape of [BEFORE, { result: BEFORE }, [{ result: BEFORE }], { rows: [{ result: JSON.stringify(BEFORE) }] }]) expect(readResult(JSON.stringify(shape))).toEqual(BEFORE);
});

describe("closed continuity evidence", () => {
  it.each([
    { ...BEFORE, switches: {} }, { phase: "before", country: "CA" }, { ...BEFORE, studio: undefined },
    { ...BEFORE, at: null }, { ...BEFORE, extra: "+16045550113" }, { ...BEFORE, country: "sensitive" },
    { ...BEFORE, textable: { ...BEFORE.textable, reminders: -1 } },
    { ...BEFORE, textable: { ...BEFORE.textable, without_email: "sensitive" } },
    { ...BEFORE, due_48h: { ...BEFORE.due_48h, phone:"+16045550113" } },
    { ...BEFORE, switches: { ...BEFORE.switches, waitlist: "false" } },
  ])("rejects incomplete or unexpected aggregate fields on either side", (bad) => {
    for (const r of [compareContinuity(bad,AFTER),compareContinuity(BEFORE,{...bad,phase:"after"})]) {
      expect(r.ok).toBe(false);
      expect(r.lines.join()).not.toMatch(/sensitive|16045550113|extra|\.phone/);
    }
  });
  it("does not print or accept extra rows, missing rows, loose text or a phone number in the last-four field", () => {
    const row = { result: BEFORE };
    for (const input of ["private-text", "[]", JSON.stringify([row,row]), JSON.stringify({rows:[row,row]}),
      JSON.stringify({...AFTER,registered_number_ending:"+16045550113"})]) {
      expect(() => readResult(input)).toThrow(/^invalid continuity result$/);
    }
    const r = compareContinuity(BEFORE, {...AFTER,registered_number_ending:"+16045550113"});
    expect(r.ok).toBe(false);
    expect(r.lines.join()).not.toContain("16045550113");
  });
  it("requires complete waitlist and keyword key coverage even when there are no client phones", () => {
    const sql = continuitySql({ studio:STUDIO, at:AT, phase:"after" }, {});
    expect(sql).toContain("waitlist_sms_reconsent_events");
    expect(sql).toContain("sms_keyword_events");
    expect(sql).toContain("shared_stop_accounts");
  });
});

describe("continuity with protected keyword history", () => {
  const request = { studio: STUDIO, phase: "after", at: AT };
  const env = {
    SMS_PHONE_HASH_ACTIVE_KEY: "new",
    SMS_PHONE_HASH_KEYS: JSON.stringify({ old: Buffer.alloc(32, 71).toString("base64"), new: Buffer.alloc(32, 72).toString("base64") }),
  };
  it("binds every retained hash for each normalized phone in one read-only snapshot, including the row-stamp read", async () => {
    const calls: { sql: string; args: unknown[] }[] = [];
    const query = async (sql: string, args: unknown[] = []) => {
      calls.push({ sql, args });
      if (sql.includes("order by c.id") && !sql.includes("as result")) return { rows: [{ phone:"+16045550113" }, { phone:null }, { phone:"+16045550114" }] };
      if (sql.includes("as result")) return { rows: [{result: AFTER}] };
      return { rows: [] };
    };
    expect(await readHashedContinuity({query}, request, env)).toEqual(AFTER);
    expect(calls[0].sql).toMatch(/begin .*repeatable read.*read only/i);
    expect(calls.at(-1)?.sql).toBe("rollback");
    const reads = calls.filter((v) => v.sql.includes("public.clients c, ask"));
    expect(reads).toHaveLength(2);
    for (const {sql} of reads) {
      expect(sql).toContain("c.studio_id = ask.studio_id and c.archived_at is null and c.created_at <= ask.at");
      expect(sql).toContain("order by c.id");
      expect(sql).not.toMatch(/\b(insert|update|delete|alter|create|drop|truncate|lock)\b/i);
    }
    const final = reads[1];
    expect(final.sql).toContain("b.phone, null, b.hashes, $2::text[]");
    expect(final.sql).toContain("b.phone, o.at, b.hashes, $2::text[]");
    expect(final.sql).toContain("keyring_gap");
    expect(final.sql).toContain("shared_stop_accounts");
    expect(final.sql).toContain("waitlist_sms_reconsent_events");
    expect(final.sql).toContain("jsonb_array_length");
    expect(final.args[1]).toEqual(["old","new"]);
    const real = (phone:string) => {
      const mode = ledgerPhoneArgs(phone,env);
      if (!mode.ok) throw new Error("test keyring failed");
      return mode.args.p_phone_hashes;
    };
    expect(JSON.parse(String(final.args[0]))).toEqual([real("+16045550113"),[],real("+16045550114")]);
    for (const word of ["+16045550113","+16045550114",...Object.values<string>(JSON.parse(env.SMS_PHONE_HASH_KEYS))]) expect(JSON.stringify(calls)).not.toContain(word);
    expect(final.sql).not.toContain(real("+16045550113")[0].hash);
  });

  it.each([{}, { ...env, SMS_PHONE_HASH_KEYS: "not-json" },{...env,SMS_PHONE_HASH_ACTIVE_KEY:"absent"}])("refuses an unavailable keyring before downloading any rows",async (keys) => {
    const query = vi.fn();
    await expect(readHashedContinuity({query},request,keys)).rejects.toThrow(/keyring/);
    expect(query).not.toHaveBeenCalled();
  });

  it("does not print hashless SQL for a configured ledger or accept an inherited phase name", () => {
    expect(() => continuitySql(request,env)).toThrow(/read/);
    expect(() => continuitySql({...request,phase:"toString"})).toThrow(/phase/);
    expect(continuitySql({...request,phase:"before"},env)).not.toContain("sms_send_permission_facts");
  });

  it("keeps all secrets out of printable SQL and error output when configured", () => {
    const run = (action: string, extra:string[]) => spawnSync(process.execPath, ["scripts/sms-continuity-check.mjs", action,
      "--studio", STUDIO, "--phase", "after", "--at", AT, ...extra], {
      env: { ...env, NODE_ENV: "test", HONE_OPS_DB_URL:"postgresql://not-a-url:bad-port/db", PATH:process.env.PATH }, encoding:"utf8",
    });
    for (const result of [run("sql", []),run("read", ["--db-url=private-value"]), run("read", [])]) {
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBeTruthy();
      expect(result.stderr).not.toMatch(/not-a-url|private-value|node_modules|Error:|\n\s+at /);
      for (const word of Object.values<string>(JSON.parse(env.SMS_PHONE_HASH_KEYS))) expect(result.stderr).not.toContain(word);
    }
  });

  it("fails closed on a coverage gap, including an empty studio, and rolls back", async () => {
    const query = vi.fn(async (sql:string) => ({ rows: sql.includes("as result") ? [{result:null}] : [] }));
    await expect(readHashedContinuity({query}, request, env)).rejects.toThrow(/incomplete/);
    expect(query).toHaveBeenLastCalledWith("rollback");
  });

  it("rejects truncated, stale or overbroad evidence before returning any result", async () => {
    for (const result of [{...AFTER, at:"2026-01-01T12:00:00Z"}, {...AFTER, textable:{}}, {...AFTER, phone:"+16045550113"}]) {
      const query = vi.fn(async (sql:string) => ({ rows: sql.includes("as result") ? [{result}] : [] }));
      await expect(readHashedContinuity({query},request,env)).rejects.toThrow(/^incomplete continuity evidence$/);
      expect(query).toHaveBeenLastCalledWith("rollback");
    }
  });
  it("discards the snapshot after a failed read without logging phone or database error details", async () => {
    const query = vi.fn(async (sql:string) => {
      if(sql.includes("as result")) throw new Error("+16045550113");
      return {rows:[]};
    });
    await expect(readHashedContinuity({query},request,env)).rejects.toThrow(/^continuity read failed$/);
    expect(query).toHaveBeenLastCalledWith("rollback");
  });
});
