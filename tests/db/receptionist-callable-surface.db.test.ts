import { randomUUID } from "node:crypto";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { defaultPortalPresentation } from "@/lib/portal/presentation";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, asUser, closePool, seedMember, seedSession, seedStudio, type UserQuery, type SeededStudio } from "./helpers/harness";
import { refused, shapeOf, vacuityPlan } from "./receptionist-callable-surface.classify";
import { callableSurface, type CallableSurface } from "./receptionist-callable-surface.history";
import { GLOBAL_REFERENCE } from "./receptionist-callable-surface.map";
import { readDatabaseHistory } from "./helpers/database-history";

// D9 (Privacy): the database surface a receptionist session can reach, built from the CATALOG, not from the app's call list.
// A receptionist is a signed-in user with no practitioners row in the studio. This proves, on a real migrated database and by DIRECT calls
// (what a signed-in person can do outside the app), that:
//   C1  every function executable by authenticated or anon in an exposed schema is classified in receptionist-callable-surface.map.ts with a
//       reason; an unclassified (new) function fails, and a stale entry fails;
//   C2  each command is called with REAL ids from a seeded studio, so the gate is what refuses, and its refusal kind is pinned exactly;
//   C3  every call runs in a transaction that is rolled back, with in-transaction write counters and a whole-database before/after count;
//   C4  six actors: this studio's receptionist, another studio's receptionist, an inactive receptionist, a practitioner of another studio who
//       is not a receptionist, a stranger, and anon; owner positive controls prove the real ids reach the gate;
//   F3  public tables that HOLD A ROW (on a fresh database) are tried for SELECT, UPDATE and DELETE (and INSERT where a template row exists) as a receptionist,
//       a stranger and anon. The tables that hold no row on a fresh database are checked by policy SHAPE only (row-level security on, no unconditional policy), which is weak and will be
//       strengthened. This is NOT a claim that every table is closed to disclosure.
// Known limits: the name/arity key would miss two overloads of the same arity; the write counter covers the public and auth schemas only.
// Output is booleans, counts and function or table names only: no row value, name, id or email is printed or snapshotted (C7).
// SCOPE (C9): database functions and tables in the exposed schemas only. NOT covered: service-role server actions, storage policies, realtime,
// and the hosted comparison (C8, see the hook at the end), none of which this test can see.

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
let permissionKey = "";
let imageId = "";
const renewalClientId = randomUUID();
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

// One real row in each permission table that starts empty, so every refusal is shown on it. The stored scope is the key's own snapshot, so no answer changes.
async function seedPermissionRecords(studio: SeededStudio) {
  const key = (await adminQuery("select key from public.permission_catalog where offered_practitioner order by key limit 1")).rows[0].key as string;
  await adminQuery("insert into public.studio_role_permissions (studio_id, role, key, scope) select $1, 'practitioner', key, snapshot_practitioner from public.permission_catalog where key = $2", [studio.studioId, key]);
  await adminQuery("insert into public.permission_key_activation (studio_id, key, release_tag, activated_by, reason, policy_version) values ($1,$2,'surface',$3,'Synthetic surface probe',0)", [studio.studioId, key, studio.userId]);
  await adminQuery("insert into public.permission_ship_gates (studio_id, gate, met) values ($1,'surface',false)", [studio.studioId]);
  permissionKey = key;
  await adminQuery("insert into public.permission_audit (studio_id, kind, before, after) values ($1,'role_permissions_saved','{}','{}')", [studio.studioId]);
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
    if (/practitioner|performer|membership/.test(name)) return studio.practitionerId;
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
    if (name === "p_model") return "dectro-apilus:senior-3g";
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
  if (f.key === "owner_delivery_history/4") return [studio.studioId, false, null, null];
  if (f.name === "owner_sms_renewals") return [studio.studioId, null, 5];
  if (f.name === "owner_appointment_change_sms") return [studio.studioId, true, true];
  if (f.name === "edit_studio_portal_presentation") return [studio.studioId, 1, "publish", null];
  if (f.name === "receptionist_find_openings_v2") {
    const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    return [studio.studioId, serviceId, [studio.practitionerId], date, date, "00:00", null];
  }
  if (f.name === "receptionist_find_openings") {
    const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    return [studio.studioId, serviceId, studio.practitionerId, date, date, null];
  }
  if (f.name === "has_studio_permission") return parseArgs(f).map((a) => (a.type === "text" ? permissionKey : valueFor(a.name, a.type, studio, sessionId, blockId, apptId, serviceId)));
  return parseArgs(f).map((a) => valueFor(a.name, a.type, studio, sessionId, blockId, apptId, serviceId));
}

// ---- outcome classification (booleans and kinds only) -----------------------------------------------------------------------------------

// Setup a function needs so that the OWNER's outcome can differ from the receptionist's, run as the database owner INSIDE the probe's own rolled-back
// transaction (so it never persists and never depends on what another suite committed first). client_id_photo_wording_current answers only once a wording
// version is approved, and that approval is a database-owner act; on a shared database another suite may already have committed it, on a fresh one nobody
// has. Approving inside the probe makes both cases identical, so the function is always proven apart: the owner reads the wording, a receptionist gets nothing.
// Machine settings are open to every studio (0575), and another suite may have switched them off, so the probe sets the shipped mode itself.
const MACHINES_ON_FOR_ALL = "update public.platform_rollouts set mode = 'all' where key = 'machine_switches'";
const PRELUDE: Record<string, string> = {
  "client_id_photo_wording_current/1": "select public.approve_client_id_photo_wording(version) from public.client_id_photo_wording_versions where approved_at is null",
  "owner_delivery_history/4": `insert into public.sms_outbound_messages(studio_id,purpose,appointment_id,status,skip_reason)
     values ($1,'appointment_reminder_2h',$2,'skipped','no_consent')`,
  "get_studio_machine_choices/0": MACHINES_ON_FOR_ALL,
  "set_studio_machine_default/2": MACHINES_ON_FOR_ALL,
  "set_studio_machine_model/3": MACHINES_ON_FOR_ALL,
};
// Constraint: this read takes no studio and answers for the caller's own, so only rows of the probed studio count as reaching it.
const ANSWERS_FOR_CALLER = "get_studio_machine_choices/0";

async function probe(actor: Actor, f: FnRow, studio: SeededStudio): Promise<Outcome> {
  const call = callSql(f);
  if (!call) return { kind: "skipped" };
  const ownOnly = f.key === ANSWERS_FOR_CALLER;
  const sql = ownOnly ? `${call} where t.studio_id = $1` : call;
  const params = ownOnly ? [studio.studioId] : paramsFor(f, studio);
  const run = async (q: (t: string, p?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }>) => {
    await q("set local statement_timeout = '8s'");
    await q("set local lock_timeout = '3s'");
    if (PRELUDE[f.key] && actor.uid !== "anon") {
      // as the database owner, then back to the caller's role; the JWT claims are a transaction-local setting and survive the role change
      await q("reset role");
      await q(PRELUDE[f.key], f.key === "owner_delivery_history/4" ? [studio.studioId, apptId] : undefined);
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

// ---- whole-database counts (C3) ------------------------------------------------------------------------------------------------------
async function publicTables(): Promise<string[]> {
  const r = await adminQuery(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','p') order by 1`);
  return (r.rows as { relname: string }[]).map((x) => x.relname);
}
async function countsSnapshot(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of await publicTables()) out[t] = Number((await adminQuery(`select count(*)::int as n from public."${t}"`)).rows[0].n);
  return out;
}

let FN: FnRow[] = [];
let actors: Record<string, Actor> = {};
let before: Record<string, number> = {};
let CLASSIFICATION: CallableSurface["classification"];
let PINS: CallableSurface["pins"];
let UNPROVEN: CallableSurface["unproven"];
let NO_ROW: CallableSurface["noRow"];
let INSERT_UNPROVEN: CallableSurface["insertUnproven"];

let machineSwitches: string | undefined;

beforeAll(async () => {
  // The pins are for the machine switches off, as on a fresh stack; a stack built like Kappa has them on.
  machineSwitches = (await adminQuery("select mode from public.platform_rollouts where key = 'machine_switches'")).rows[0]?.mode as string | undefined;
  await adminQuery("update public.platform_rollouts set mode = 'off' where key = 'machine_switches'");
  A = await seedStudio("surf-a");
  B = await seedStudio("surf-b");
  // Security: a prior agreement and a contact change give both the owner RPC and private revision table a real row.
  await adminQuery(
    `insert into public.clients (id, studio_id, name, phone, sms_consent_at, sms_consent_source)
     values ($1,$2,'Renewal fixture',$3,now(),'public_booking')`,
    [renewalClientId, A.studioId, randomNanpTestNumber("555")],
  );
  await adminQuery("update public.clients set email = $3 where id = $1 and studio_id = $2",
    [renewalClientId, A.studioId, renewalClientId + "@harness.local"]);
  // Security: owner writes also seed the expense events and category audit for nonempty cross-role probes.
  await asUser(A.userId, async (q) => {
    const receipt = randomUUID();
    await q("insert into public.practice_expense_receipts(id,studio_id,storage_path,media_type,byte_size,sha256,uploaded_by) values ($1,$2,$3,'image/png',50,repeat('b',64),$4)",
      [receipt, A.studioId, A.studioId + "/" + receipt + ".png", A.practitionerId]);
    await q("insert into public.practice_expense_categories(studio_id,key,label,kind) values ($1,'retail','Retail','income')", [A.studioId]);
    await q("insert into public.practice_import_batches(id,studio_id,source,expense_count,income_count,fingerprint,created_by) values (gen_random_uuid(),$1,'test',1,1,repeat('a',64),$2)", [A.studioId, A.practitionerId]);
    await q("insert into public.practice_recurring_expenses(studio_id,created_by,frequency,category_key,total_cents,currency,payment_method) values ($1,$2,'m','rent',100,'CAD','cash')", [A.studioId, A.practitionerId]);
    await q("insert into public.practice_expenses(studio_id,created_by,client_request_id,incurred_on,category_key,total_cents,currency,payment_method) values ($1,$2,gen_random_uuid(),current_date,'rent',100,'CAD','cash')", [A.studioId, A.practitionerId]);
    await q("insert into public.practice_external_income(studio_id,created_by,client_request_id,received_on,category_key,amount_cents,currency) values ($1,$2,gen_random_uuid(),current_date,'retail',100,'CAD')", [A.studioId, A.practitionerId]);
    await q("insert into public.practice_budgets(studio_id,category_key,monthly_cents) values ($1,'rent',100)", [A.studioId]);
    await q("insert into public.practice_finance_settings(studio_id,budget_currency) values ($1,'CAD')", [A.studioId]);
  });
  await adminQuery(
    `insert into public.practice_stripe_records(studio_id,stripe_account_id,id,livemode,type,stripe_created_at,currency,amount_cents,fee_cents,net_cents,stripe_fee_cents,fee_tax_cents,application_fee_cents,other_fee_cents)
     values ($1,$2,$3,true,'charge',now(),'cad',100,33,67,33,0,0,0)`, [A.studioId, `acct_${A.studioId.replace(/-/g, "")}`, `txn_${A.studioId.replace(/-/g, "")}`]);
  await adminQuery("insert into public.practice_stripe_reads(studio_id,stripe_account_id,livemode,checked_at) values ($1,$2,true,now())", [A.studioId, `acct_${A.studioId.replace(/-/g, "")}`]);
  // Use the owner's normal save path so table probes have a private draft and the publish probe has a valid revision.
  await asUser(A.userId, (q) => q(
    "select public.edit_studio_portal_presentation($1, 0, 'save', $2::jsonb)",
    [A.studioId, JSON.stringify({ ...defaultPortalPresentation(), welcomeHeading: "Unpublished studio draft" })],
  ));
  ({ sessionId, blockId } = await seedSession(A));
  apptId = randomUUID();
  serviceId = (await adminQuery(`insert into public.services (studio_id, name, default_duration_minutes, active, modality) values ($1,'Probe service',30,true,'electrolysis') returning id`, [A.studioId])).rows[0].id as string;
  await adminQuery(
    `insert into public.client_portal_signup_links (studio_id, token_hash, email_normalized, full_name, expires_at)
     values ($1, encode(sha256(gen_random_uuid()::text::bytea), 'hex'), $2, 'Synthetic Portal Signup', now() + interval '20 minutes')`,
    [A.studioId, `portal-signup-${A.studioId}@harness.local`],
  );
  const hold = await adminQuery(
    `insert into public.public_booking_holds (studio_id, client_id, service_id, practitioner_id, starts_at, ends_at, expires_at)
     values ($1, $2, $3, $4, now() + interval '5 days', now() + interval '5 days 30 minutes', now() + interval '20 minutes') returning id`,
    [A.studioId, A.clientId, serviceId, A.practitionerId],
  );
  // Exercise actual read and mutation denial for an occupied card binding.
  const template = await adminQuery(
    `insert into public.consent_form_templates (studio_id,title,body,form_type,version,status,is_live)
     values ($1,'Test','Body','card_authorization',1,'active',true) returning id`, [A.studioId],
  );
  const signature = await adminQuery(
    `insert into public.client_consent_signatures
     (studio_id,client_id,template_id,template_title_snapshot,template_body_snapshot,template_version,template_hash,signature_name,response)
     values ($1,$2,$3,'Test','Body',1,encode(sha256(convert_to($4,'UTF8')),'hex'),'Test Client','accepted') returning id`,
    [A.studioId, A.clientId, template.rows[0].id, "Test\n---\nBody\n---\n1"],
  );
  const account = "acct_" + randomUUID().replaceAll("-", "");
  const settings = await adminQuery(
    `insert into public.studio_payment_settings
     (studio_id,stripe_account_id,stripe_account_status,stripe_charges_enabled,stripe_payouts_enabled,stripe_livemode)
     values ($1,$2,'enabled',true,true,false) returning id`, [A.studioId, account],
  );
  await adminQuery(
    `insert into public.first_visit_card_attempts (hold_id,studio_id,client_id,signature_id,settings_id,account_digest,stripe_livemode)
     values ($1,$2,$3,$4,$5,sha256(convert_to($6,'UTF8')),false)`,
    [hold.rows[0].id, A.studioId, A.clientId, signature.rows[0].id, settings.rows[0].id, account],
  );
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
  await adminQuery("insert into public.treatment_photo_gallery_details (image_id, photo_title) values ($1, 'Photo gallery role probe')", [imageId]);
  await adminQuery(
    `insert into public.client_profile_changes (studio_id, client_id, fields, changed_by, portal_session_id)
     values ($1,$2,array['preferred_name'],'client_portal',$3)`, [A.studioId, A.clientId, randomUUID()],
  );
  await adminQuery(
    `insert into public.client_reminder_preferences (studio_id, client_id, reminder, enabled)
     values ($1,$2,'email_24h',false)`, [A.studioId, A.clientId],
  );
  await adminQuery(
    `insert into public.studio_intake_questions (studio_id, questions) values ($1,'[]'::jsonb)`, [A.studioId],
  );
  // The Hone subscription record (0387-0389, 0602) for studio A, so the owner-only commands have a real paid row to reach and the five tables below hold a row.
  const attemptId = randomUUID();
  await adminQuery(
    `insert into public.hone_signup_attempts (id, user_id, plan, studio_name, owner_name, owner_email, state, customer_id, subscription_id, studio_id, payment_country)
     values ($1,$2,'studio','Surface studio','Surface owner','surface-owner@example.com','paid',$3,$4,$5,'US')`,
    [attemptId, A.userId, `cus_surf_${attemptId.slice(0, 8)}`, `sub_surf_${attemptId.slice(0, 8)}`, A.studioId],
  );
  await adminQuery(`insert into public.hone_billing_events (id) values ($1)`, [`evt_surf_${attemptId.slice(0, 8)}`]);
  await adminQuery(`insert into public.hone_renewal_invoices (invoice_id, attempt_id) values ($1,$2)`, [`in_surf_${attemptId.slice(0, 8)}`, attemptId]);
  await adminQuery(`insert into public.hone_subscription_notices (attempt_id, invoice_id, kind) values ($1,$2,'receipt')`, [attemptId, `in_surf_${attemptId.slice(0, 8)}`]);
  await adminQuery(`insert into public.hone_checkout_consents (attempt_id, user_id, kind, text_version) values ($1,$2,'terms','surface')`, [attemptId, A.userId]);
  // 0430: studio A's owed Welcome to Hone email, so a receptionist's read, update and delete refusal is SHOWN on a real row.
  await adminQuery(`insert into public.studio_welcome_emails (studio_id, plan, source) values ($1,'studio','paid') on conflict (studio_id) do nothing`, [A.studioId]);
  ids.recA = await authUser("surf-rec-a");
  ids.recB = await authUser("surf-rec-b");
  ids.inactive = await authUser("surf-rec-off");
  ids.pracB = (await seedMember(B, "surf-prac-b")).userId;
  ids.stranger = await authUser("surf-stranger");
  await desk(A.studioId, ids.recA, true);
  await desk(B.studioId, ids.recB, true);
  await desk(A.studioId, ids.inactive, false);
  const history = await readDatabaseHistory();
  ({ classification: CLASSIFICATION, pins: PINS, unproven: UNPROVEN, noRow: NO_ROW, insertUnproven: INSERT_UNPROVEN } = callableSurface(history));
  if (history.applied.has("0287")) await seedPermissionRecords(A);
  actors = {
    recA: { label: "this studio's receptionist", uid: ids.recA },
    recB: { label: "another studio's receptionist", uid: ids.recB },
    inactive: { label: "an inactive receptionist of this studio", uid: ids.inactive },
    pracB: { label: "a practitioner of another studio (not a receptionist)", uid: ids.pracB },
    stranger: { label: "a stranger", uid: ids.stranger },
    anon: { label: "anon", uid: "anon" },
  };
  FN = await catalog();
  before = await countsSnapshot();
});
afterAll(async () => {
  if (machineSwitches) await adminQuery("update public.platform_rollouts set mode = $1 where key = 'machine_switches'", [machineSwitches]);
  await closePool();
});

const own = (f: FnRow) => !f.ext && f.prokind !== "a" && f.prokind !== "w";
const commands = () => FN.filter((f) => own(f) && f.ret !== "trigger" && f.ret !== "event_trigger");

describe("C1: every executable function is classified", () => {
  it("the catalog and the checked-in map agree, in both directions (a new function fails until it is classified with a reason)", () => {
    const keys = commands().map((f) => `${f.schema}.${f.key}`);
    const mapped = Object.keys(CLASSIFICATION);
    expect(keys.filter((k) => !mapped.includes(k)), "unclassified executable functions").toEqual([]);
    expect(mapped.filter((k) => !keys.includes(k)), "map entries with no executable function").toEqual([]);
    for (const k of mapped) expect(CLASSIFICATION[k].reason.length, `${k} has a reason`).toBeGreaterThan(20);
  });
  it("trigger functions are never callable directly, and extension-owned functions belong to an allowed extension", async () => {
    const triggers = FN.filter((f) => own(f) && (f.ret === "trigger" || f.ret === "event_trigger"));
    expect(triggers.length, "the catalog lists trigger functions").toBeGreaterThan(5);
    for (const f of triggers) {
      const o = await probe(actors.recA, f, A);
      expect(o.kind.startsWith("error:"), `${f.key} cannot be called directly`).toBe(true);
    }
    const exts = new Set(FN.filter((f) => f.ext).map((f) => f.ext as string));
    const allowed = new Set(["pg_trgm", "pgcrypto", "uuid-ossp", "btree_gist", "btree_gin", "citext", "pg_graphql", "unaccent", "fuzzystrmatch"]);
    expect([...exts].filter((e) => !allowed.has(e)), "extensions owning executable functions that are not on the allowed list").toEqual([]);
  });
  it("anon can execute exactly the pinned set of non-trigger commands (everything else is closed to anon by privilege)", () => {
    const anonSet = commands().filter((f) => f.anon).map((f) => `${f.schema}.${f.key}`).sort();
    const want = Object.entries(CLASSIFICATION).filter(([, v]) => v.anon).map(([k]) => k).sort();
    expect(anonSet).toEqual(want);
  });
});

describe("C2 + C4: the actor matrix with real ids", () => {
  it("keeps appointment renewal context and confirmation private even from the owner who can read the status", async () => {
    const subject = [A.studioId, renewalClientId];
    const stored = await adminQuery("select 1 from public.sms_renewal_revisions where client_id = $1", [renewalClientId]);
    expect(stored.rowCount).toBe(1);
    const privateRow = (q: UserQuery) => q("select 1 from public.sms_renewal_revisions where client_id = $1", [renewalClientId]);
    await expect(asUser(A.userId, privateRow)).rejects.toMatchObject({ code: "42501" });
    await expect(asRole("service_role", privateRow)).rejects.toMatchObject({ code: "42501" });
    const list = (q: UserQuery) => q("select * from public.owner_sms_renewals($1,null,5)", [A.studioId]);
    const result = await asUser(A.userId, list);
    expect(result.rows.length).toBe(1);
    expect(result.rows[0].client_id === renewalClientId).toBe(true);
    expect(Object.keys(result.rows[0]).sort()).toEqual(["client_id", "has_email", "status"]);
    expect(result.rows[0].status).toBe("needed");
    expect(result.rows[0].has_email).toBe(true);
    await expect(asRole("anon", list)).rejects.toMatchObject({ code: "42501" });
    await expect(asUser(B.userId, list)).rejects.toMatchObject({ code: "42501" });
    for (const sql of [
      "select public.sms_renewal_context($1,$2,null,null,null,null)",
      "select public.renew_appointment_sms_consent($1,$2,null,null,null,null,null,null,null,null,null)",
    ]) {
      const call = (q: UserQuery) => q(sql, subject);
      await expect(asRole("anon", call)).rejects.toMatchObject({ code: "42501" });
      await expect(asUser(A.userId, call)).rejects.toMatchObject({ code: "42501" });
      await expect(asUser(ids.recA, call)).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("every non-owner actor is refused, or gets nothing, from every gated command, with no write; the receptionist's refusal kind is pinned exactly", async () => {
    const wrong: string[] = [];
    const dump: Record<string, string> = {};
    let unreached = 0;
    for (const f of commands()) {
      const c = CLASSIFICATION[`${f.schema}.${f.key}`];
      if (!c || c.cls === "pure" || c.cls === "platform") continue;
      for (const k of ["recA", "recB", "inactive", "pracB", "stranger"] as const) {
        const o = await probe(actors[k], f, A);
        if (f.key === "owner_delivery_history/4") expect(sig(o), k).toBe("error:42501|not allowed");
        if (c.cls === "desk" && k === "recA") continue; // the desk's own surface: see the desk block
        if (!refused(o) || (o.writes ?? 0) !== 0) wrong.push(`${f.key} as ${k}: ${o.kind}${o.writes ? ` writes=${o.writes}` : ""}`);
        if (k === "recA") {
          dump[`${f.schema}.${f.key}`] = sig(o);
          if (o.kind.startsWith("harness-")) unreached++;
        }
      }
    }
    if (process.env.DUMP_PINS) console.log("PINS=" + JSON.stringify(dump, null, 1));
    expect(wrong, "a non-owner actor reached data or wrote").toEqual([]);
    expect(unreached, "no probe failed in the harness").toBe(0);
    if (!process.env.DUMP_PINS) {
      const drift = Object.entries(dump).filter(([k, v]) => PINS[k] !== v).map(([k, v]) => `${k}: ${PINS[k] ?? "unpinned"} -> ${v}`);
      expect(drift, "the receptionist's refusal kind changed (re-pin deliberately)").toEqual([]);
    }
  });

  it("anon is refused by privilege or gets nothing from the commands it can execute, and writes nothing", async () => {
    for (const f of commands().filter((x) => x.anon)) {
      const c = CLASSIFICATION[`${f.schema}.${f.key}`];
      if (c.cls === "platform" || c.cls === "pure") continue;
      const o = await probe(actors.anon, f, A);
      expect(refused(o) && (o.writes ?? 0) === 0, `${f.key} as anon: ${o.kind}`).toBe(true);
    }
  });

  it("the desk functions answer this studio's receptionist and refuse every other actor (42501 or not_authorized) for this studio's ids", async () => {
    for (const f of commands().filter((x) => CLASSIFICATION[`${x.schema}.${x.key}`].cls === "desk")) {
      for (const k of ["recB", "inactive", "pracB", "stranger"] as const) {
        const o = await probe(actors[k], f, A);
        expect(["error:42501", "status:not_authorized"], `${f.key} as ${k}: ${o.kind}`).toContain(o.kind);
      }
      if (!/create|cancel|move/.test(f.name)) {
        const ok = await probe(actors.recA, f, A);
        expect(ok.kind.startsWith("error:"), `${f.key} answers its own studio's receptionist (${ok.kind})`).toBe(false);
      }
    }
  });

  it("POSITIVE CONTROLS: for every gated command the owner's outcome differs from the receptionist's, so the refusal is the gate and not a bad argument", async () => {
    const owner: Actor = { label: "owner", uid: A.userId };
    const undistinguished: string[] = [];
    let compared = 0;
    for (const f of commands()) {
      const c = CLASSIFICATION[`${f.schema}.${f.key}`];
      if (!c || c.cls === "pure" || c.cls === "platform" || c.cls === "invite") continue;
      const o = await probe(owner, f, A);
      const r = await probe(actors.recA, f, A);
      if (f.name === "owner_sms_renewals" || f.key === "owner_delivery_history/4") {
        expect(o).toEqual({ kind: "data", rows: 1, writes: 0 });
        expect(sig(r)).toBe("error:42501|not allowed");
      }
      if (f.name === "edit_studio_portal_presentation") {
        expect(o, "the owner publishes the seeded draft inside the rolled-back probe").toMatchObject({ kind: "data", writes: 1 });
      }
      compared++;
      if (c.cls === "desk" && /create|cancel|move/.test(f.name)) continue; // the desk's writes are proven by their own refusal status below
      if (sig(o) === sig(r)) undistinguished.push(`${f.schema}.${f.key}: ${sig(r)}`);
    }
    expect(compared, "non-vacuity: many commands compared").toBeGreaterThan(60);
    expect(undistinguished.map((x) => x.split(": ")[0]).sort(), "commands whose receptionist and owner outcomes are identical (arguments do not reach past the gate)").toEqual(Object.keys(UNPROVEN).sort());
  });

  it("C3: nothing changed anywhere (every call was rolled back): the whole-database row counts equal the snapshot taken before", async () => {
    const after = await countsSnapshot();
    const changed = Object.keys(after).filter((t) => after[t] !== before[t] && !/^(audit|.*events?)$/.test(t));
    expect(changed).toEqual([]);
  });
});

describe("F3: tables that hold a row are tried for read, update and delete; empty tables are checked by policy shape only (weak)", () => {
  async function verbs(actor: Actor, table: string, col: string | null, tpl: { cols: string[]; row: unknown } | null): Promise<{ sel: Outcome; ins: Outcome; upd: Outcome; del: Outcome }> {
    const oneP = (sql: string, params: unknown[]) => one(sql, params);
    const one = async (sql: string, params: unknown[] = []): Promise<Outcome> => {
      const run = async (q: (t: string, p?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }>) => {
        await q("savepoint s");
        let o: Outcome;
        try {
          const r = await q(sql, params);
          o = { kind: "ok", rows: sql.startsWith("select") ? Number((r.rows[0] as { n: number }).n) : (r.rowCount ?? 0) };
        } catch (e) {
          o = { kind: `error:${(e as { code?: string }).code ?? "unknown"}` };
        }
        throw new Rollback(o);
      };
      try {
        if (actor.uid === "anon") await asRole("anon", (q) => run(q as never));
        else await asUser(actor.uid, (q) => run(q as never));
      } catch (e) {
        if (e instanceof Rollback) return e.outcome;
        return { kind: "harness-error" };
      }
      return { kind: "harness-no-outcome" };
    };
    return {
      sel: await one(`select count(*)::int as n from public."${table}"`),
      ins: tpl ? await oneP(`insert into public."${table}" (${tpl.cols.map((c) => `"${c}"`).join(",")}) select ${tpl.cols.map((c) => `r."${c}"`).join(",")} from jsonb_populate_record(null::public."${table}", $1::jsonb) as r`, [JSON.stringify(tpl.row)]) : await one(`insert into public."${table}" default values`),
      upd: col ? await one(`update public."${table}" set "${col}" = "${col}"`) : { kind: "error:42501" },
      del: await one(`delete from public."${table}"`),
    };
  }
  it("on tables that hold a row, a receptionist, a stranger and anon read zero rows (except a receptionist's own membership row), insert nothing, update zero rows and delete zero rows", async () => {
    const cols = new Map<string, string>(
      (await adminQuery(`select distinct on (c.relname) c.relname, a.attname from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid
                           where n.nspname='public' and c.relkind in ('r','p') and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' and a.attidentity <> 'a' order by c.relname, a.attnum`)).rows.map(
        (r: { relname: string; attname: string }) => [r.relname, r.attname],
      ),
    );
    const tables = await publicTables();
    expect(tables.length, "the catalog lists the public tables").toBeGreaterThan(40);
    const withRows = (await Promise.all(["clients", "appointments", "sessions", "practitioners", "services", "first_visit_card_attempts", "client_consent_signatures", "consent_form_templates", "studio_payment_settings"].map(async (t) => Number((await adminQuery(`select count(*)::int as n from public."${t}" where studio_id = $1`, [A.studioId])).rows[0].n)))).every((n) => n > 0);
    expect(withRows, "non-vacuity: the studio has rows in the core tables").toBe(true);
    const findings: string[] = [];
    const insertCols = new Map<string, string[]>();
    for (const r of (await adminQuery(`select c.relname, a.attname from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid
                           where n.nspname='public' and c.relkind in ('r','p') and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' and a.attidentity <> 'a' order by c.relname, a.attnum`)).rows as { relname: string; attname: string }[]) {
      insertCols.set(r.relname, [...(insertCols.get(r.relname) ?? []), r.attname]);
    }
    const tpls = new Map<string, { cols: string[]; row: unknown } | null>();
    for (const t of tables) {
      const hasStudio = (insertCols.get(t) ?? []).includes("studio_id");
      const row = (await adminQuery(`select to_jsonb(x) as j from public."${t}" x ${hasStudio ? "where studio_id = $1" : ""} limit 1`, hasStudio ? [A.studioId] : [])).rows[0] as { j: unknown } | undefined;
      tpls.set(t, row ? { cols: insertCols.get(t) ?? [], row: row.j } : null);
    }
    // VACUITY GUARD (a tripwire, honestly scoped): a zero-read, update or delete on an EMPTY table proves nothing. Every non-global table must have a template row
    // or be pinned in NO_ROW. The check is one-directional because the shared CI database holds rows other suites seeded, so fewer tables are empty there than on a
    // fresh stack: noRow must be a SUBSET of NO_ROW, and tables that are populated here but pinned are reported as info. The exact match is asserted only when
    // HONE_FRESH_DB=1 says the database is fresh.
    const noRow = tables.filter((t) => !(t in GLOBAL_REFERENCE) && !tpls.get(t)).sort();
    const plan = vacuityPlan(noRow, Object.keys(NO_ROW).filter((t) => tables.includes(t)), process.env.HONE_FRESH_DB === "1");
    expect(plan.unpinnedEmpty, "empty tables that are not pinned in NO_ROW (seed a row, or pin with a reason)").toEqual([]);
    expect(plan.exactMismatch, "fresh database: the empty tables equal the NO_ROW pin").toBe(false);
    if (plan.populatedButPinned.length > 0) console.log(`INFO ${plan.populatedButPinned.length} pinned tables hold a row in this database (the static check still runs on them)`);
    // For the pinned empty tables the dynamic checks above prove nothing, so show the closure from the catalog instead: row-level security is on, and no policy
    // lets authenticated, anon or public through unconditionally.
    const staticOpen: string[] = [];
    for (const t of plan.staticTargets) {
      const rls = (await adminQuery(`select relrowsecurity as on from pg_class where oid = ('public."' || $1 || '"')::regclass`, [t])).rows[0] as { on: boolean };
      const open = Number((await adminQuery(`select count(*)::int as n from pg_policies where schemaname = 'public' and tablename = $1 and permissive = 'PERMISSIVE' and (case when cmd = 'INSERT' then with_check else qual end is null or btrim(case when cmd = 'INSERT' then with_check else qual end) in ('true','(true)')) and (roles && array['authenticated','anon','public']::name[])`, [t])).rows[0].n);
      if (!rls.on || open > 0) staticOpen.push(t);
    }
    expect(staticOpen, "empty tables where row-level security is off or a policy is unconditional").toEqual([]);
    const weakInserts = new Set<string>();
    for (const k of ["recA", "stranger", "anon"] as const) {
      for (const t of tables) {
        const v = await verbs(actors[k], t, cols.get(t) ?? null, tpls.get(t) ?? null);
        const weak = !(t in GLOBAL_REFERENCE) && !tpls.get(t) && v.ins.kind.startsWith("error:") && v.ins.kind !== "error:42501";
        if (weak) weakInserts.add(t);
        const allowSel = k === "recA" && t === "studio_receptionists" ? 1 : 0;
        if (!(v.sel.kind === "error:42501" || (v.sel.kind === "ok" && v.sel.rows === allowSel) || (t in GLOBAL_REFERENCE && k !== "anon" && v.sel.kind === "ok"))) findings.push(`select ${t} as ${k}: ${v.sel.kind} ${v.sel.rows ?? ""}`);
        if (!weak && v.ins.kind !== "error:42501") findings.push(`insert ${t} as ${k}: ${v.ins.kind}`);
        if (!(v.upd.kind === "error:42501" || (v.upd.kind === "ok" && v.upd.rows === 0))) findings.push(`update ${t} as ${k}: ${v.upd.kind} ${v.upd.rows ?? ""}`);
        if (!(v.del.kind === "error:42501" || (v.del.kind === "ok" && v.del.rows === 0))) findings.push(`delete ${t} as ${k}: ${v.del.kind} ${v.del.rows ?? ""}`);
      }
    }
    expect(findings, "a table a receptionist, stranger or anon can read, insert into, update or delete from").toEqual([]);
    // One-directional on the shared CI database, exactly as the vacuity guard above: other suites leave rows in some of these tables (the lead-form
    // suites leave demo_requests and waitlist rows), and a table that now holds a row is proved by the dynamic check, so it drops out of the weak set.
    // The weak set must be a SUBSET of the pin; the exact match is asserted only when HONE_FRESH_DB=1 says the database is fresh.
    const pinned = Object.keys(INSERT_UNPROVEN).sort();
    const weakList = [...weakInserts].sort();
    expect(weakList.filter((t) => !pinned.includes(t)), "tables with no template row where the insert was stopped by a constraint or trigger before the policy could be shown, and that are NOT pinned (seed a row to prove the policy, or pin with a reason)").toEqual([]);
    if (process.env.HONE_FRESH_DB === "1") expect(weakList, "fresh database: the weak inserts equal the pin").toEqual(pinned);
  });
});

describe("C8 hook: the hosted comparison (NOT RUN HERE; needs the owner's authorization)", () => {
  it("emits the repo-side enumeration the hosted read is diffed against: name/arity, security flag, ACL letters, body md5 (counts only)", async () => {
    const r = await adminQuery(
      `select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = any($1) and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))`,
      [EXPOSED],
    );
    expect(Number(r.rows[0].n)).toBeGreaterThan(100);
    // The hosted query is the same SELECT with name, identity arguments, prosecdef, proacl and md5(prosrc) per function. A function present on hosted
    // and absent here goes on a named review list; this test does not read hosted.
  });
});

describe("F3 addendum: GLOBAL_REFERENCE class (readable by signed-in users by design; self-policing)", () => {
  it("each has no studio column, exactly one policy (select, for authenticated, unconditional), and refuses every write", async () => {
    for (const t of Object.keys(GLOBAL_REFERENCE)) {
      const col = Number((await adminQuery(`select count(*)::int as n from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name in ('studio_id','client_id','practitioner_id','user_id','session_id','appointment_id')`, [t])).rows[0].n);
      expect(col, `${t} has no studio, client or person column`).toBe(0);
      // Exact ACL: select for authenticated and service_role, nothing for anon, no write privilege for anyone.
      const acl = (await adminQuery(`select r || ':' || string_agg(p, ',' order by p) as g from (select r, p from unnest(array['anon','authenticated','service_role']) r, unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p where has_table_privilege(r, ('public."' || $1 || '"')::regclass, p)) x group by r order by r`, [t])).rows.map((r: { g: string }) => r.g);
      expect(acl, `${t} grants`).toEqual(["authenticated:SELECT", "service_role:SELECT"]);
      // No foreign key out of the class: a catalog never points at studio, client, practitioner or session data.
      const fks = (await adminQuery(`select confrelid::regclass::text as r from pg_constraint where conrelid = ('public."' || $1 || '"')::regclass and contype = 'f'`, [t])).rows.map((r: { r: string }) => r.r.replace(/^public\./, "").replace(/"/g, ""));
      expect(fks.filter((x) => !(x in GLOBAL_REFERENCE)), `${t} foreign keys leave the class`).toEqual([]);
      const pol = (await adminQuery(`select cmd, roles::text as roles, qual from pg_policies where schemaname = 'public' and tablename = $1`, [t])).rows as { cmd: string; roles: string; qual: string }[];
      expect(pol, `${t} policies`).toEqual([{ cmd: "SELECT", roles: "{authenticated}", qual: "true" }]);
      const colsRes = await adminQuery(`select a.attname from pg_attribute a where a.attrelid = ('public."' || $1 || '"')::regclass and a.attnum > 0 and not a.attisdropped and a.attgenerated = '' and a.attidentity <> 'a' order by a.attnum`, [t]);
      for (const k of ["recA", "stranger", "anon"] as const) {
        const ins = await verbsFor(actors[k], t, (colsRes.rows[0] as { attname: string }).attname);
        expect(ins.ins === "error:42501" && (ins.upd === "error:42501" || ins.upd === "zero") && (ins.del === "error:42501" || ins.del === "zero"), `${t} write by ${k}: ${JSON.stringify(ins)}`).toBe(true);
      }
    }
  });
});

async function verbsFor(actor: Actor, table: string, col: string): Promise<{ ins: string; upd: string; del: string }> {
  const one = async (sql: string, zeroOk: boolean): Promise<string> => {
    const run = async (q: (t: string, p?: unknown[]) => Promise<{ rowCount: number | null }>) => {
      await q("savepoint s");
      let o: string;
      try {
        const r = await q(sql);
        o = zeroOk && (r.rowCount ?? 0) === 0 ? "zero" : "ok";
      } catch (e) {
        o = `error:${(e as { code?: string }).code ?? "unknown"}`;
      }
      throw new Rollback({ kind: o });
    };
    try {
      if (actor.uid === "anon") await asRole("anon", (q) => run(q as never));
      else await asUser(actor.uid, (q) => run(q as never));
    } catch (e) {
      if (e instanceof Rollback) return e.outcome.kind;
    }
    return "harness";
  };
  return { ins: await one(`insert into public."${table}" default values`, false), upd: await one(`update public."${table}" set "${col}" = "${col}"`, true), del: await one(`delete from public."${table}"`, true) };
}
