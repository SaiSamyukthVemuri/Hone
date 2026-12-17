import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { adminQuery, closePool, resolveLocalDbUrl } from "./helpers/harness";

// HON-93 / migration 0513: the allowlist alarm's insert is its daily claim. Synthetic ids only; run on an owned stack.
const UP = readFileSync("supabase/migrations/0513_sms_allowlist_alarm_daily_claim.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0513_sms_allowlist_alarm_daily_claim.down.sql", "utf8");
const EVENT = "sms_active_studio_not_allowlisted";
const studios: string[] = [];
const studio = () => {
  const id = randomUUID();
  studios.push(id);
  return id;
};

const insertSql = `insert into public.ops_alerts (severity, event, message, safe_details, created_at)
  values ('critical', $1, 'synthetic', jsonb_build_object('studio_id', $2::text, 'reason', 'studio_not_allowlisted'), $3::timestamptz)`;

async function insertOn(c: Client | null, event: string, studioId: string, at: string): Promise<string> {
  try {
    if (c) await c.query(insertSql, [event, studioId, at]);
    else await adminQuery(insertSql, [event, studioId, at]);
    return "ok";
  } catch (e) {
    return (e as { code?: string }).code ?? "error";
  }
}

async function runFile(sql: string): Promise<string> {
  const c = new Client({ connectionString: resolveLocalDbUrl() });
  await c.connect();
  try {
    await c.query(sql);
    return "";
  } catch (e) {
    return (e as Error).message;
  } finally {
    await c.query("rollback").catch(() => undefined);
    await c.end();
  }
}

afterAll(async () => {
  await adminQuery(`delete from public.ops_alerts where safe_details->>'studio_id' = any($1::text[])`, [studios]);
  await closePool();
});

describe("0513: one allowlist alarm per studio per UTC day", () => {
  it("the index is unique, partial on the alarm event, and keyed on the studio and the UTC day", async () => {
    const r = await adminQuery(
      `select i.indisunique as u, pg_get_indexdef(i.indexrelid) as def from pg_index i
        where i.indexrelid = 'public.ops_alerts_sms_allowlist_alarm_daily_claim'::regclass`,
    );
    expect(r.rows[0].u).toBe(true);
    expect(r.rows[0].def).toMatch(/\(safe_details ->> 'studio_id'::text\)/);
    expect(r.rows[0].def).toMatch(/\(\(created_at AT TIME ZONE 'UTC'::text\)\)::date/);
    expect(r.rows[0].def).toMatch(/WHERE \(event = 'sms_active_studio_not_allowlisted'::text\)/);
  });

  it("two concurrent claims for one studio on one UTC day: exactly one wins, the other gets 23505", async () => {
    const id = studio();
    const [a, b] = [new Client({ connectionString: resolveLocalDbUrl() }), new Client({ connectionString: resolveLocalDbUrl() })];
    await Promise.all([a.connect(), b.connect()]);
    try {
      const outcomes = await Promise.all([
        insertOn(a, EVENT, id, "2026-12-16T15:00:00Z"),
        insertOn(b, EVENT, id, "2026-12-16T15:00:00.5Z"),
      ]);
      expect(outcomes.sort()).toEqual(["23505", "ok"]);
    } finally {
      await Promise.all([a.end(), b.end()]);
    }
    expect(await insertOn(null, EVENT, id, "2026-12-16T23:59:59Z")).toBe("23505");
  });

  it("controls: the next UTC day, another studio, and any other event are not blocked", async () => {
    const id = studio();
    const other = studio();
    expect(await insertOn(null, EVENT, id, "2026-12-16T23:59:59Z")).toBe("ok");
    expect(await insertOn(null, EVENT, id, "2026-12-17T00:00:00Z")).toBe("ok");
    expect(await insertOn(null, EVENT, other, "2026-12-16T23:59:59Z")).toBe("ok");
    expect(await insertOn(null, "some_other_event", id, "2026-12-16T23:59:59Z")).toBe("ok");
    expect(await insertOn(null, "some_other_event", id, "2026-12-16T23:59:59Z")).toBe("ok");
  });

  it("down, then up: the up file refuses while duplicates exist, and applies once they are gone", async () => {
    const id = studio();
    expect(await runFile(DOWN)).toBe("");
    expect(await insertOn(null, EVENT, id, "2026-12-18T10:00:00Z")).toBe("ok");
    expect(await insertOn(null, EVENT, id, "2026-12-18T11:00:00Z")).toBe("ok");
    expect(await runFile(UP)).toMatch(/0513: duplicate allowlist alarms/);
    await adminQuery(`delete from public.ops_alerts where safe_details->>'studio_id' = $1 and created_at = '2026-12-18T11:00:00Z'`, [id]);
    expect(await runFile(UP)).toBe("");
    expect(await insertOn(null, EVENT, id, "2026-12-18T12:00:00Z")).toBe("23505");
  });
});
