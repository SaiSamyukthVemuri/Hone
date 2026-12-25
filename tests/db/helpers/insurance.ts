import { randomUUID } from "node:crypto";
import { adminQuery, asUser, resolveLocalDbUrl } from "./harness";

export type Studio = { id: string; owner: string; ownerUser: string; dov: string; dovUser: string; client: string; service: string; payer: string; currency: "usd" | "cad" };
export const studios: string[] = [];
const DAY = 86_400_000;
export const today = new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
export const on = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export async function raw(sql: string, params: unknown[] = []) {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: resolveLocalDbUrl(), max: 1 });
  try { await pool.query("set session_replication_role = replica"); return await pool.query(sql, params); } finally { await pool.end(); }
}
export async function call<T = Record<string, unknown>>(user: string, name: string, args: Record<string, unknown>): Promise<T> {
  const keys = Object.keys(args);
  const { rows } = await asUser(user, (q) => q(`select * from public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`,
    keys.map((k) => (args[k] !== null && typeof args[k] === "object" && !Array.isArray(args[k]) ? JSON.stringify(args[k]) : args[k]))));
  const row = rows[0] as Record<string, unknown>;
  return (row && Object.keys(row).length === 1 && name in row ? row[name] : row) as T;
}
export const save = (s: { id: string }, user: string, kind: string, id: string, revision: number | null, data: object) =>
  call<{ result: string; id: string; revision: number }>(user, "insurance_save", { p_studio_id: s.id, p_kind: kind, p_id: id, p_revision: revision, p_data: data });

export async function studio(currency: "usd" | "cad" = "usd", x: { commissions?: boolean; price?: number; timezone?: string } = {}): Promise<Studio> {
  const id = (await adminQuery(`insert into public.studios (name, slug, owner_email, timezone) values ('Synthetic', $1, 'owner@harness.local', $2) returning id`, [`syn-${randomUUID()}`, x.timezone ?? "America/Toronto"])).rows[0].id as string;
  studios.push(id);
  const person = async (name: string, role: string) => {
    const u = randomUUID();
    await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [u, `${u}@harness.local`]);
    return [(await adminQuery(`insert into public.practitioners (studio_id, user_id, display_name, email, role) values ($1,$2,$3,$4,$5) returning id`, [id, u, name, `${u}@harness.local`, role])).rows[0].id as string, u] as const;
  };
  const [owner, ownerUser] = await person("Ada", "owner");
  const [dov, dovUser] = await person("Dov", "practitioner");
  const s: Studio = {
    id, owner, ownerUser, dov, dovUser, currency, payer: randomUUID(),
    client: (await adminQuery(`insert into public.clients (studio_id, name, date_of_birth, address) values ($1, 'Synthetic Client', '1990-01-02', '1 Example Street') returning id`, [id])).rows[0].id,
    service: (await adminQuery(`insert into public.services (studio_id, name, price_cents, modality) values ($1, 'Electrolysis 60', $2, 'electrolysis') returning id`, [id, x.price ?? 20000])).rows[0].id,
  };
  await raw(`insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference) values ($1,$2,$3,'operator','synthetic')`, [id, currency === "usd" ? "US" : "CA", currency]);
  for (const key of ["insurance", ...(x.commissions ? ["commissions"] : [])]) {
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = $1 and mode = 'off'`, [key]);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ($1, $2) on conflict do nothing`, [key, id]);
  }
  const practice = { business_name: "Synthetic Practice", address: "2 Example Street", ...(currency === "usd" ? { npi: "1234567893", tax_id: "00-0000000" } : {}) };
  await ok(save(s, ownerUser, "settings", id, null, { enabled: true, check_every_days: 30, practice }));
  await ok(save(s, ownerUser, "payer", s.payer, null, { name: "Fictional Health" }));
  await ok(save(s, ownerUser, "practitioner", dov, null, { details: currency === "usd" ? { npi: "1234567893" } : { licence: "EX-100" } }));
  return s;
}
async function ok(r: Promise<{ result: string }>) { const { result } = await r; if (result !== "saved") throw new Error(`setup: ${result}`); }

export async function insure(s: Studio, x: object = {}): Promise<string> {
  const id = randomUUID();
  await ok(save(s, s.ownerUser, "case", id, null, { client_id: s.client, payer_id: s.payer, starts_on: "2020-01-01", details: { member_id: "M1" }, diagnoses: [{ code: "EX00", text: "Recorded elsewhere", by: "Dr Example" }], ...x }));
  return id;
}
let hour = 0;
export async function visit(s: Studio, day: string, x: { status?: string; done?: boolean } = {}): Promise<string> {
  const at = `${day} ${String(6 + 2 * (hour++ % 8)).padStart(2, "0")}:00-05`;
  const id = (await adminQuery(`insert into public.appointments (studio_id, client_id, practitioner_id, service_id, starts_at, ends_at, status, duration_minutes) values ($1,$2,$3,$4,$5::timestamptz,$5::timestamptz + interval '60 minutes',$6,60) returning id`, [s.id, s.client, s.dov, s.service, at, x.status ?? "completed"])).rows[0].id as string;
  const se = (await adminQuery(`insert into public.sessions (studio_id, client_id, practitioner_id, performed_by_practitioner_id, modality, appointment_id) values ($1,$2,$3,$3,'electrolysis',$4) returning id`, [s.id, s.client, s.dov, id])).rows[0].id;
  await adminQuery(`insert into public.session_blocks (studio_id, session_id, sort_order, minutes_performed) values ($1,$2,1,60)`, [s.id, se]);
  if (x.done !== false) await raw(`update public.sessions set chart_completed_at = now(), chart_completed_by = $2 where id = $1`, [se, s.dov]);
  return id;
}
export const LINES = [{ code: "EX175", text: "Electrolysis, 60 minutes", units: "2" }];
export async function claimRow(id: string) {
  return (await adminQuery(`select * from public.insurance_claims where id = $1`, [id])).rows[0] as Record<string, never> & { id: string; status: string; revision: number; missing: string[]; charge_minor: number; client_minor: number | null; version: number; root_id: string; snapshot: Record<string, never>; reason: string | null };
}
export const act = async (s: Studio, claim: string, action: string, data: object = {}, x: { revision?: number; request?: string; user?: string } = {}) =>
  call<{ result: string; claim_id: string }>(x.user ?? s.ownerUser, "insurance_claim_act", { p_studio_id: s.id, p_claim_id: claim, p_revision: x.revision ?? (await claimRow(claim)).revision, p_action: action, p_request_id: x.request ?? randomUUID(), p_data: data });
export const prepare = (s: Studio, v: string, c: string, data: object = { lines: LINES }, request = randomUUID(), user = s.ownerUser) =>
  call<{ result: string; claim_id: string }>(user, "insurance_prepare_claim", { p_studio_id: s.id, p_appointment_id: v, p_case_id: c, p_request_id: request, p_data: data });
export async function sent(s: Studio, v: string, c: string, data: object = { lines: LINES }): Promise<string> {
  const made = await prepare(s, v, c, data);
  if (made.result !== "saved") throw new Error(`prepare: ${made.result}`);
  for (const [a, d] of [["ready", {}], ["submitted", { on: today, by: "insurer_site", reference: "EXT-1" }]] as const) {
    const r = await act(s, made.claim_id, a, d);
    if (r.result !== "saved") throw new Error(`${a}: ${r.result} ${(await claimRow(made.claim_id)).missing}`);
  }
  return made.claim_id;
}
export const pay = (s: Studio, claim: string, x: { paid: number; off?: number; share?: number; ref?: string; id?: string; user?: string }) =>
  call<{ result: string; posted: number; credit: number }>(x.user ?? s.ownerUser, "insurance_record_payment", {
    p_studio_id: s.id, p_claim_id: claim, p_id: x.id ?? randomUUID(), p_livemode: true,
    p_data: { on: today, reference: x.ref ?? randomUUID(), paid_minor: x.paid, written_off_minor: x.off ?? 0, ...(x.share === undefined ? {} : { client_minor: x.share }) },
  });
export async function copay(s: Studio, v: string, cents: number) {
  const bill = await call<{ result: string }>(s.ownerUser, "ensure_visit_bill", { p_studio_id: s.id, p_appointment_id: v, p_final_cents: null, p_fee_adjustment_reason: null, p_livemode: true });
  const got = await call<{ result: string }>(s.ownerUser, "record_visit_external_payment", { p_studio_id: s.id, p_appointment_id: v, p_method: "paid_cash", p_amount_cents: cents, p_submission_id: randomUUID(), p_note: null });
  return [bill.result, got.result];
}
export async function position(s: Studio, v: string) {
  const p = (await adminQuery(`select total_cents, confirmed_cents, refunded_cents, outstanding_cents from public.visit_payment_position($1,$2)`, [s.id, v])).rows[0] as Record<string, number>;
  return { total: p.total_cents, kept: p.confirmed_cents - p.refunded_cents, open: p.outstanding_cents };
}
