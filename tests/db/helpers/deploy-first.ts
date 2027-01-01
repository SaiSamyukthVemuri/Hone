import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect } from "vitest";
import { adminTx, type UserQuery } from "./harness";

// Deploy-first-compatible proofs (CLAUDE.md §2) run every schema state inside ONE rolled-back transaction on the full chain, so CI
// proves them on every run: an earlier body is restored from its migration file, or an object is dropped, then rolled back.

const DIR = "supabase/migrations";

export function functionSql(file: string, name: string, after = 0): string {
  const text = readFileSync(`${DIR}/${file}`, "utf8");
  const start = text.indexOf(`create or replace function public.${name}(`, after);
  if (start < 0) throw new Error(`${file} does not define public.${name}`);
  return text.slice(start, text.indexOf("\n$$;", start) + "\n$$;".length);
}

export async function inRolledBackTx(fn: (q: UserQuery) => Promise<void>): Promise<void> {
  const rollback = new Error("rollback");
  await expect(
    adminTx(async (q) => {
      await fn(q);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
}

// The application's PostgREST calls, run inside the test transaction. Each call is its own savepoint, so a refused call returns the
// error Postgres raised (code and message, as the app reads them) and the transaction carries on, as the next request would.
export function rpcOver(q: UserQuery) {
  let n = 0;
  return {
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      const keys = Object.keys(args);
      const jsonb = (v: unknown) => v !== null && typeof v === "object" && !(Array.isArray(v) && v.every((x) => typeof x === "string"));
      // PostgREST 12's answer when no function of that name and argument names exists (the shapes the application classifies, pinned
      // against the real PostgREST by tests/db/sms-stack-not-applied.db.test.ts): no hint when the name is absent, a hint when it exists.
      const called = keys.length === 0 ? `public.${fn} without parameters` : `public.${fn}(${[...keys].sort().join(", ")})`;
      const missing = { code: "PGRST202", message: `Could not find the function ${called} in the schema cache`, details: null };
      const shape = (
        await q(
          `select bool_or(p.proretset) as set, bool_or(t.typtype in ('c', 'p')) as row from pg_proc p join pg_type t on t.oid = p.prorettype
            where p.pronamespace = 'public'::regnamespace and p.proname = $1`,
          [fn],
        )
      ).rows[0] as { set: boolean | null; row: boolean | null };
      if (shape.set === null) return { data: null, error: { ...missing, hint: null } };
      const call = `public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}${jsonb(args[k]) ? "::jsonb" : ""}`).join(", ")})`;
      // PostgREST answers a set-returning function with an array and a row-returning one with an object.
      const sql = shape.set ? `select coalesce(json_agg(t), '[]'::json) as f from ${call} t` : shape.row ? `select to_json(t) as f from ${call} t` : `select ${call} as f`;
      const sp = `rpc_${++n}`;
      await q(`savepoint ${sp}`);
      try {
        const r = await q(sql, keys.map((k) => (jsonb(args[k]) ? JSON.stringify(args[k]) : args[k])));
        await q(`release savepoint ${sp}`);
        return { data: r.rows[0]!.f, error: null };
      } catch (e) {
        await q(`rollback to savepoint ${sp}`);
        const err = e as { code?: string; message?: string };
        if (err.code === "42883" && (err.message ?? "").startsWith(`function public.${fn}(`)) {
          return { data: null, error: { ...missing, hint: `Perhaps you meant to call the function public.${fn}(...)` } };
        }
        return { data: null, error: { code: err.code ?? null, message: err.message ?? "", hint: null, details: null } };
      }
    },
  };
}

export async function seedPhoneClient(
  q: UserQuery,
  studioId: string,
  opts: { consentAt?: string | null; stop?: { at: string; source: "twilio_stop" | "practitioner" } } = {},
): Promise<{ id: string; e164: string; consentAt: string | null }> {
  const tail = String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
  const area = String(200 + Math.floor(Math.random() * 700));
  const id = randomUUID();
  const consentAt = opts.consentAt === undefined ? "2026-12-01T10:00:00.000Z" : opts.consentAt;
  await q(
    `insert into public.clients (id, studio_id, name, phone, sms_consent_at, sms_consent_source, sms_opted_out_at, sms_opt_out_source)
     values ($1, $2, 'Deploy-first client', $3, $4::timestamptz, case when $4::timestamptz is null then null else 'public_booking' end,
             $5::timestamptz, $6::text)`,
    [id, studioId, `(${area}) ${tail.slice(0, 3)}-${tail.slice(3)}`, consentAt, opts.stop?.at ?? null, opts.stop?.source ?? null],
  );
  return { id, e164: `+1${area}${tail}`, consentAt };
}

// The base application's whole SMS decision for a client (main's lib/sms/consent-gate.ts passesConsentGate, studio toggles on): it
// reads only the client row. A row STOP stamp refuses, no row consent refuses. 0409-0458 add no column to clients and change no
// column it reads, so the base app on any later schema decides from exactly these two columns.
export async function baseAppMaySend(q: UserQuery, clientId: string): Promise<boolean> {
  const row = (await q(`select sms_consent_at, sms_opted_out_at from public.clients where id = $1`, [clientId])).rows[0] as
    | { sms_consent_at: string | null; sms_opted_out_at: string | null }
    | undefined;
  if (!row) throw new Error("no client row");
  return row.sms_opted_out_at === null && row.sms_consent_at !== null;
}

// The new inbound route's STOP (app/api/twilio/inbound-sms/route.ts): the ledger STOP first, then every matching client row stamped
// at the STOP's own time. The route's row stamp is pinned by tests/app/api/twilio-inbound-stop-start.test.ts.
export async function newAppStop(q: UserQuery, sender: string, phone: string, messageSid: string): Promise<string> {
  const recorded = (await q(`select public.record_sms_keyword(p_sender => $1, p_phone => $2, p_kind => 'stop', p_message_sid => $3) as r`, [sender, phone, messageSid])).rows[0]!.r as string;
  const at = (await q(`select (public.sms_stop_event_state(p_message_sid => $1) ->> 'occurred_at') as at`, [messageSid])).rows[0]!.at as string;
  await q(
    `update public.clients set sms_opted_out_at = $1::timestamptz, sms_opt_out_source = 'twilio_stop'
      where public.sms_normalized_phone(phone) = $2 and sms_opted_out_at is null`,
    [at, phone],
  );
  return recorded;
}

// The base app's inbound STOP (main's route): stamps the matching client rows at request time. It writes no ledger row.
export async function baseAppStop(q: UserQuery, phone: string, at: string): Promise<void> {
  await q(
    `update public.clients set sms_opted_out_at = $1::timestamptz, sms_opt_out_source = 'twilio_stop'
      where public.sms_normalized_phone(phone) = $2 and sms_opted_out_at is null`,
    [at, phone],
  );
}

export const sid = () => `SM${randomUUID().replace(/-/g, "")}`;
