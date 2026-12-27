import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { createClient } from "@supabase/supabase-js";
vi.unmock("@/lib/sms/studio-allowlist");
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { alarmActiveStudioNotAllowlisted } from "@/lib/sms/allowlist-alarm";
import { adminQuery, closePool, resolveLocalDbUrl, seedStudio } from "./helpers/harness";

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

describe("the alarm itself, with the database role the application has", () => {
  afterEach(() => vi.unstubAllEnvs());
  const alarm = (studioId: string) => alarmActiveStudioNotAllowlisted({ studioId, textingEnabled: true });
  const asProduction = () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", E2E_SUPABASE_URL);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", E2E_SERVICE_ROLE_KEY);
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("OPS_ALERT_EMAILS", "");
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", randomUUID());
  };
  const studioThatTexted = async (label: string) => {
    const { studioId, practitionerId } = await seedStudio(label);
    studios.push(studioId);
    const client = await adminQuery(`insert into public.clients (studio_id, name) values ($1, 'Alarm client') returning id`, [studioId]);
    await adminQuery(
      `insert into public.appointments (studio_id, client_id, practitioner_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at, status, sms_reminder_24h_sent_at)
       values ($1, $2, $3, now() + interval '1 day', now() + interval '1 day 30 minutes', 30, 0, now() + interval '1 day 30 minutes', 'confirmed', now())`,
      [studioId, client.rows[0]!.id, practitionerId],
    );
    return studioId;
  };
  it("raises once for a studio that texted and is left off the list, and not for one that never texted", async () => {
    asProduction();
    const texting = await studioThatTexted("allowlist-alarm");
    const quiet = await seedStudio("allowlist-alarm-quiet");
    studios.push(quiet.studioId);
    expect([await alarm(texting), await alarm(texting), await alarm(quiet.studioId)]).toEqual(["alerted", "already_alerted_today", "no_recent_sends"]);
  });
  it("the record of sent messages is closed to that role, so the alarm cannot be built on it", async () => {
    const service = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const read = await service.from("sms_outbound_messages").select("id").limit(1);
    expect({ code: read.error?.code, data: read.data }).toEqual({ code: "42501", data: null });
    expect((await service.from("appointments").select("id").limit(1)).error).toBeNull();
  });
  it("a read the database refuses is told once, with the database's own code", async () => {
    asProduction();
    const studioId = await studioThatTexted("allowlist-alarm-refused");
    await adminQuery("revoke select on public.appointments from service_role");
    try {
      expect([await alarm(studioId), await alarm(studioId)]).toEqual(["alerted", "already_alerted_today"]);
    } finally {
      await adminQuery("grant select on public.appointments to service_role");
    }
    const told = await adminQuery(`select severity, safe_details from public.ops_alerts where event = $1 and safe_details->>'studio_id' = $2`, [EVENT, studioId]);
    expect(told.rows).toEqual([{ severity: "critical", safe_details: { studio_id: studioId, reason: "recent_texts_unreadable", code: "42501" } }]);
    expect(await alarm(studioId)).toBe("already_alerted_today");
  });
});
