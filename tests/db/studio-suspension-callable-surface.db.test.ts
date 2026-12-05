import { randomUUID } from "node:crypto";
import { defaultPortalPresentation } from "@/lib/portal/presentation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedSession, seedStudio, type SeededStudio } from "./helpers/harness";
import { refused, shapeOf } from "./receptionist-callable-surface.classify";
import { CLASSIFICATION } from "./receptionist-callable-surface.map";

// HON-83 / 0412. EVERY function a signed-in person can call directly is swept against a SUSPENDED studio.
//
// Codex P1 on #1963: rewriting is_studio_member / is_studio_owner and the actor resolvers is not enough, because some
// security-definer commands resolve the caller's membership themselves. This sweep is built from the CATALOG (every
// function executable by authenticated or anon in the exposed schemas), not from a list, so a command added later is
// swept too. For each one, called with REAL ids of studio A by A's OWNER:
//   * while A is ACTIVE the owner's outcome is recorded;
//   * while A is SUSPENDED, every command whose active outcome was NOT a refusal must now be refused, and
//   * no call by the suspended owner writes anything (in-transaction write counter, every call rolled back).
// A command the owner is refused even while active is not proven here (the generic arguments do not reach past its own
// checks); those are counted and must stay a minority. Pure, platform and invitation functions are not studio-scoped
// (their classification is in receptionist-callable-surface.map.ts) and are skipped.
//
// The probe machinery below is the one tests/db/receptionist-callable-surface.db.test.ts uses (same argument filler,
// same rolled-back transaction, same write counter, same refusal classifier), copied so the two sweeps stay independent.

type Outcome = { kind: string; msg?: string; writes?: number; rows?: number };
const sig = (o: Outcome) => `${o.kind}${o.msg ? `|${o.msg}` : ""}`;
const scrub = (m: string) => m.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>").slice(0, 90);
type Actor = { label: string; uid: string | "anon" };
type FnRow = { schema: string; name: string; key: string; args: string; named: boolean; ret: string; prokind: string; definer: boolean; anon: boolean; ext: string | null };

class Rollback extends Error {
  constructor(readonly outcome: Outcome) {
    super("rollback");
  }
}

let A: SeededStudio;
let B: SeededStudio;
let sessionId = "";
let blockId = "";
let apptId = "";
let serviceId = "";
let imageId = "";
const ids = {} as Record<"recA" | "recB" | "inactive" | "pracB" | "stranger", string>;
const rnd = randomUUID();

async function authUser(label: string): Promise<string> {
  const id = randomUUID();
  await adminQuery("insert into auth.users (id, email) values ($1, $2)", [id, `${label}-${id.slice(0, 8)}@harness.local`]);
  return id;
}
async function desk(studioId: string, userId: string, active: boolean) {
  await adminQuery("insert into public.studio_receptionists (studio_id, user_id, display_name, active, deactivated_at) values ($1,$2,'Synthetic Front Desk',$3,$4)", [studioId, userId, active, active ? null : new Date().toISOString()]);
}

// ---- catalog -------------------------------------------------------------------------------------------------------------------------
const EXPOSED = ["public", "graphql_public"];
async function catalog(): Promise<FnRow[]> {
  const r = await adminQuery(
    `select n.nspname as schema, p.proname as name, p.prokind, p.prosecdef as definer, p.prorettype::regtype::text as ret,
            pg_get_function_identity_arguments(p.oid) as args, (p.proargnames is not null) as named,
            has_function_privilege('anon', p.oid, 'execute') as anon,
            (select e.extname from pg_depend d join pg_extension e on e.oid = d.refobjid where d.objid = p.oid and d.deptype = 'e' limit 1) as ext,
            array_length(coalesce(p.proargtypes::oid[], '{}'::oid[]), 1) as nargs
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = any($1)
        and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
      order by n.nspname, p.proname, 6`,
    [EXPOSED],
  );
  return (r.rows as (Omit<FnRow, "key"> & { nargs: number | null })[]).map((x) => ({ ...x, key: `${x.name}/${x.nargs ?? 0}` }));
}

// ---- arguments: REAL ids by parameter name --------------------------------------------------------------------------------------------
function parseArgs(f: FnRow): { name: string; type: string }[] {
  if (!f.args.trim()) return [];
  const parts: string[] = [];
  let depth = 0, cur = "";
  for (const ch of f.args) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(cur.trim()); cur = ""; } else cur += ch;
  }
  parts.push(cur.trim());
  return parts.map((p, i) => {
    const m = f.named ? /^(?:(?:IN|OUT|INOUT|VARIADIC)\s+)?([A-Za-z_]\w*)\s+(.+)$/.exec(p) : null;
    return m ? { name: m[1].toLowerCase(), type: m[2].toLowerCase() } : { name: `arg${i}`, type: p.toLowerCase() };
  });
}
function valueFor(name: string, type: string, studio: SeededStudio, sess: string, blk: string, appt: string, svc: string): unknown {
  const t = type.replace(/\s+/g, " ");
  if (t === "uuid") {
    if (/studio/.test(name)) return studio.studioId;
    if (/client/.test(name)) return studio.clientId;
    if (/practitioner|performer/.test(name)) return studio.practitionerId;
    if (/appointment/.test(name)) return appt;
    if (/block/.test(name)) return blk;
    if (/session/.test(name)) return sess;
    if (/service/.test(name)) return svc;
    if (/image/.test(name)) return imageId;
    if (/actor/.test(name)) return studio.practitionerId;
    if (/user/.test(name)) return studio.userId;
    return rnd;
  }
  if (name === "p_patch") return '{"preferred_name":"Probe Pref"}';
  if (name === "p_expected") return '{"preferred_name":null}';
  if (name === "p_groups" || name === "p_areas") return "[]";
  if (name === "p_metadata") return '{"scope":"day","day":"2026-01-01"}';
  if (t.endsWith("[]")) return t.startsWith("uuid") ? "{}" : "{}";
  if (t === "text" || t.startsWith("character")) {
    if (/email/.test(name)) return "probe@harness.local";
    if (/phone/.test(name)) return "+15550101";
    if (/hash/.test(name)) return "a".repeat(64);
    if (/method/.test(name)) return "still_owes";
    if (name === "p_action") return "clinical_records_previewed";
    if (name === "p_stage") return "before";
    if (name === "p_modality") return "electrolysis";
    if (/^p_sort$/.test(name)) return "name";
    if (/key|token/.test(name)) return "probe-key-1";
    if (/^p_mode$/.test(name)) return "waitlist";
    if (/^p_move$/.test(name)) return "up";
    return "probe probe probe";
  }
  if (t === "integer" || t === "bigint" || t === "smallint" || t === "numeric") return /offset/.test(name) ? 0 : /limit/.test(name) ? 5 : /cents/.test(name) ? 100 : 1;
  if (t === "boolean") return false;
  if (t.startsWith("timestamp")) return /(^|_)(to|end|until|expected_end)/.test(name) ? new Date(Date.now() + 7 * 86_400_000).toISOString() : new Date(Date.now() - 86_400_000).toISOString();
  if (t === "date") return /(^|_)(to|end|until)/.test(name) ? new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
  if (t === "jsonb" || t === "json") return "{}";
  return null; // enums, domains, other: a typed NULL
}
function callSql(f: FnRow): string | null {
  const args = parseArgs(f);
  const place = args.map((a, i) => `$${i + 1}::${a.type}`).join(", ");
  const fn = `${f.schema}.${f.name}(${place})`;
  if (f.ret === "void") return `select ${fn}`;
  if (f.prokind === "p") return `call ${fn}`;
  return `select to_jsonb(t) as j from ${fn} as t`;
}
function paramsFor(f: FnRow, studio: SeededStudio): unknown[] {
  if (f.name === "edit_studio_portal_presentation") return [studio.studioId, 1, "publish", null];
  if (f.name === "receptionist_find_openings_v2") {
    const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    return [studio.studioId, serviceId, [studio.practitionerId], date, date, "00:00", null];
  }
  if (f.name === "receptionist_find_openings") {
    const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    return [studio.studioId, serviceId, studio.practitionerId, date, date, null];
  }
  return parseArgs(f).map((a) => valueFor(a.name, a.type, studio, sessionId, blockId, apptId, serviceId));
}

// ---- outcome classification (booleans and kinds only) -----------------------------------------------------------------------------------

// Setup a function needs so that the OWNER's outcome can differ from the receptionist's, run as the database owner INSIDE the probe's own rolled-back
// transaction (so it never persists and never depends on what another suite committed first). client_id_photo_wording_current answers only once a wording
// version is approved, and that approval is a database-owner act; on a shared database another suite may already have committed it, on a fresh one nobody
// has. Approving inside the probe makes both cases identical, so the function is always proven apart: the owner reads the wording, a receptionist gets nothing.
const PRELUDE: Record<string, string> = {
  "client_id_photo_wording_current/1": "select public.approve_client_id_photo_wording(version) from public.client_id_photo_wording_versions where approved_at is null",
};

async function probe(actor: Actor, f: FnRow, studio: SeededStudio): Promise<Outcome> {
  const sql = callSql(f);
  if (!sql) return { kind: "skipped" };
  const params = paramsFor(f, studio);
  const run = async (q: (t: string, p?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }>) => {
    await q("set local statement_timeout = '8s'");
    await q("set local lock_timeout = '3s'");
    if (PRELUDE[f.key] && actor.uid !== "anon") {
      // as the database owner, then back to the caller's role; the JWT claims are a transaction-local setting and survive the role change
      await q("reset role");
      await q(PRELUDE[f.key]);
      await q("set local role authenticated");
    }
    let outcome: Outcome;
    await q("savepoint s");
    const wq = "select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)::int as w, string_agg(relname, ',') filter (where n_tup_ins + n_tup_upd + n_tup_del > 0) as t from pg_stat_xact_all_tables where schemaname in ('public','auth')";
    const w0 = Number(((await q(wq)).rows[0] as { w: number }).w);
    try {
      const r = await q(sql, params);
      const w = (await q(wq)).rows[0] as { w: number; t: string };
      const delta = Number(w.w) - w0;
      if (process.env.DEBUG_WRITES && delta > 0) console.log(`WRITES ${f.key} ${actor.label}: ${w.t}`);
      outcome = { kind: shapeOf(r.rows as { j?: unknown }[], f.ret === "void"), rows: r.rows.length, writes: delta };
    } catch (e) {
      outcome = { kind: `error:${(e as { code?: string }).code ?? "unknown"}`, msg: scrub(String((e as { message?: string }).message ?? "")) };
    }
    throw new Rollback(outcome);
  };
  try {
    if (actor.uid === "anon") await asRole("anon", (q) => run(q as never));
    else await asUser(actor.uid, (q) => run(q as never));
  } catch (e) {
    if (e instanceof Rollback) return e.outcome;
    return { kind: `harness-error:${(e as { code?: string }).code ?? "unknown"}` };
  }
  return { kind: "harness-no-outcome" };
}


let FN: FnRow[] = [];
const own = (f: FnRow) => !f.ext && f.prokind !== "a" && f.prokind !== "w";
const commands = () => FN.filter((f) => own(f) && f.ret !== "trigger" && f.ret !== "event_trigger");
const scoped = (f: FnRow) => {
  const c = CLASSIFICATION[`${f.schema}.${f.key}`];
  return !c || (c.cls !== "pure" && c.cls !== "platform" && c.cls !== "invite");
};

beforeAll(async () => {
  A = await seedStudio("susp-a");
  B = await seedStudio("susp-b");
  // Use the owner's normal save path so table probes have a private draft and the publish probe has a valid revision.
  await asUser(A.userId, (q) => q(
    "select public.edit_studio_portal_presentation($1, 0, 'save', $2::jsonb)",
    [A.studioId, JSON.stringify({ ...defaultPortalPresentation(), welcomeHeading: "Unpublished studio draft" })],
  ));
  ({ sessionId, blockId } = await seedSession(A));
  apptId = randomUUID();
  serviceId = (await adminQuery(`insert into public.services (studio_id, name, default_duration_minutes, active, modality) values ($1,'Probe service',30,true,'electrolysis') returning id`, [A.studioId])).rows[0].id as string;
  await adminQuery(
    `insert into public.appointments (id, studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
     values ($1,$2,$3,$4, now() + interval '3 days', now() + interval '3 days 1 hour', 60, 'confirmed', encode(sha256(gen_random_uuid()::text::bytea), 'hex'))`,
    [apptId, A.studioId, A.practitionerId, A.clientId],
  );
  // 0393 split-payments ledger: one real row in each table, so a receptionist's read, update and delete refusal is SHOWN on them (not pinned as "no row"). Written directly as postgres.
  const billId = (await adminQuery(`insert into public.visit_bills (studio_id, appointment_id, currency, total_cents, created_by_practitioner_id) values ($1,$2,'cad',22500,$3) returning id`, [A.studioId, apptId, A.practitionerId])).rows[0].id as string;
  const extId = (await adminQuery(
    `insert into public.visit_external_payments (studio_id, appointment_id, bill_id, method, amount_cents, currency, state, submission_id, recorded_by_practitioner_id, confirmed_by_practitioner_id)
     values ($1,$2,$3,'paid_cash',5000,'cad','confirmed',$4,$5,$5) returning id`, [A.studioId, apptId, billId, randomUUID(), A.practitionerId])).rows[0].id as string;
  await adminQuery(
    `insert into public.payment_refunds (studio_id, appointment_id, external_payment_id, amount_cents, currency, kind, reason, status, submission_id, confirmed_at, confirmed_by_practitioner_id, requested_by_practitioner_id)
     values ($1,$2,$3,1000,'cad','payment_reversal','synthetic','succeeded',$4,now(),$5,$5)`, [A.studioId, apptId, extId, randomUUID(), A.practitionerId]);
  imageId = randomUUID();
  await adminQuery(`insert into public.treatment_images (id, studio_id, client_id, session_id, session_block_id, storage_path, content_type, size_bytes) values ($1,$2,$3,$4,$5,$6,'image/jpeg',1024)`, [imageId, A.studioId, A.clientId, sessionId, blockId, `${A.studioId}/${A.clientId}/${imageId}.jpg`]);
  FN = await catalog();
});
afterAll(async () => {
  await adminQuery("select public.set_studio_suspension($1,'restore','harness cleanup',$2,'operator@harness.local',$3)", [A.studioId, randomUUID(), randomUUID()]).catch(() => undefined);
  await closePool();
});

describe("a suspended studio's owner is refused by every command a signed-in person can call", () => {
  it("every command the owner reaches while active is refused, with no write, once the studio is suspended", async () => {
    const owner: Actor = { label: "owner", uid: A.userId };
    const active = new Map<string, Outcome>();
    for (const f of commands().filter(scoped)) active.set(`${f.schema}.${f.key}`, await probe(owner, f, A));

    await adminQuery("select public.set_studio_suspension($1,'suspend','Callable surface sweep',$2,'operator@harness.local',$3)", [A.studioId, randomUUID(), randomUUID()]);

    const reached: string[] = [];
    const stillServed: string[] = [];
    const wrote: string[] = [];
    for (const f of commands().filter(scoped)) {
      const key = `${f.schema}.${f.key}`;
      const before = active.get(key)!;
      const after = await probe(owner, f, A);
      if ((after.writes ?? 0) > 0) wrote.push(`${key}: ${after.writes}`);
      if (refused(before) || before.kind.startsWith("harness") || before.kind === "skipped") continue;
      reached.push(key);
      if (!refused(after)) stillServed.push(`${key}: ${sig(after)}`);
    }
    // Non-vacuity: the owner's real ids reach past the gate of many commands while the studio is active.
    expect(reached.length, "commands the active owner reached").toBeGreaterThan(40);
    expect(stillServed, "commands that still serve a SUSPENDED studio's owner").toEqual([]);
    expect(wrote, "commands that wrote for a SUSPENDED studio's owner").toEqual([]);
  }, 600_000);
});
