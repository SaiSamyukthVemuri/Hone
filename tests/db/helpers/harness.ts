import { randomUUID } from "node:crypto";
import { Pool, type PoolClient, type QueryResult } from "pg";
const DEFAULT_LOCAL_DB_URL =
  "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
// Security: local databases only; a hosted host anywhere in the URL is refused, and no production credential is read.
const BANNED_URL_PATTERNS =
  /supabase\.co|supabase\.com|supabase\.in|pooler\.|amazonaws\.com|rds\.|azure|neon\.tech|render\.com|fly\.io/i;
export function resolveLocalDbUrl(): string {
  const url = process.env.HONE_LOCAL_DB_URL || DEFAULT_LOCAL_DB_URL;
  if (BANNED_URL_PATTERNS.test(url)) {
    throw new Error(
      "tests/db refuses to run: HONE_LOCAL_DB_URL matches a hosted-database host pattern. " +
        "This suite may only target the local Supabase stack (supabase db start).",
    );
  }
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error(
      "tests/db refuses to run: HONE_LOCAL_DB_URL is not a parseable URL.",
    );
  }
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(
      `tests/db refuses to run: database host "${host}" is not localhost. ` +
        "This suite may only target the local Supabase stack (supabase db start).",
    );
  }
  return url;
}
let pool: Pool | null = null;
function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: resolveLocalDbUrl(),
      max: 4,
      connectionTimeoutMillis: 5_000,
    });
  }
  return pool;
}
export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}
// Security: adminQuery connects as postgres with bypassrls; use it for seeding and ground truth only.
export async function adminQuery(
  text: string,
  params: unknown[] = [],
): Promise<QueryResult> {
  return getPool().query(text, params);
}
export type UserQuery = (
  text: string,
  params?: unknown[],
) => Promise<QueryResult>;
export async function adminTx<T>(
  fn: (query: UserQuery) => Promise<T>,
): Promise<T> {
  const client: PoolClient = await getPool().connect();
  try {
    await client.query("begin");
    const result = await fn((text, params = []) => client.query(text, params));
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
export async function asUser<T>(
  userId: string,
  fn: (query: UserQuery) => Promise<T>,
): Promise<T> {
  const client: PoolClient = await getPool().connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    const result = await fn((text, params = []) => client.query(text, params));
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
// Security: `role` is an allow-listed test literal, never user input, and every probe rolls back.
const ROLE_ALLOWLIST = new Set(["anon", "authenticated", "service_role"]);
export async function asRole<T>(
  role: "anon" | "authenticated" | "service_role",
  fn: (query: UserQuery) => Promise<T>,
): Promise<T> {
  if (!ROLE_ALLOWLIST.has(role)) throw new Error(`unsupported role: ${role}`);
  const client: PoolClient = await getPool().connect();
  try {
    await client.query("begin");
    await client.query(`set local role ${role}`);
    const result = await fn((text, params = []) => client.query(text, params));
    await client.query("rollback");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
export async function userQuery(
  userId: string,
  text: string,
  params: unknown[] = [],
): Promise<QueryResult> {
  return asUser(userId, (query) => query(text, params));
}
export type SeededStudio = {
  studioId: string;
  userId: string;
  practitionerId: string;
  clientId: string;
};
export async function seedStudio(
  label: string,
  opts: { verifiedPaymentJurisdiction?: boolean } = {},
): Promise<SeededStudio> {
  const studioId = randomUUID();
  const userId = randomUUID();
  const practitionerId = randomUUID();
  const clientId = randomUUID();
  const email = `${label}-${userId.slice(0, 8)}@harness.local`;
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [
    userId,
    email,
  ]);
  await adminQuery(
    `insert into public.studios (id, name, owner_email) values ($1, $2, $3)`,
    [studioId, `Harness ${label}`, email],
  );
  if (opts.verifiedPaymentJurisdiction !== false) {
    const verified = await adminQuery(
      `select * from public.set_studio_payment_jurisdiction($1,'CA','cad',$2,$3,false,$4)`,
      [studioId, "fixture:db-harness", "Synthetic verified onboarding pair", `fixture:${label}`],
    );
    if (verified.rows[0]?.out_result !== "initialized") throw new Error("synthetic jurisdiction initialization failed");
  }
  await adminQuery(
    `insert into public.practitioners
       (id, studio_id, user_id, display_name, email, role, active)
     values ($1, $2, $3, $4, $5, 'owner', true)`,
    [practitionerId, studioId, userId, `Harness ${label}`, email],
  );
  await adminQuery(
    `insert into public.clients (id, studio_id, name) values ($1, $2, $3)`,
    [clientId, studioId, `Client ${label}`],
  );
  return { studioId, userId, practitionerId, clientId };
}
export async function seedMember(
  studio: SeededStudio,
  label: string,
): Promise<{ userId: string; practitionerId: string }> {
  const userId = randomUUID();
  const practitionerId = randomUUID();
  const email = `${label}-${userId.slice(0, 8)}@harness.local`;
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [
    userId,
    email,
  ]);
  await adminQuery(
    `insert into public.practitioners
       (id, studio_id, user_id, display_name, email, role, active)
     values ($1, $2, $3, $4, $5, 'practitioner', true)`,
    [practitionerId, studio.studioId, userId, `Member ${label}`, email],
  );
  return { userId, practitionerId };
}
// Security: only the table owner can disable this trigger; the shipped schema gives anon, authenticated and service_role no bypass.
export async function seedLegacyRecordStatus(
  sessionId: string,
  status: "finalized" | "void",
): Promise<void> {
  await adminQuery(
    "alter table public.sessions disable trigger sessions_guard_retired_finalization",
  );
  try {
    await adminQuery("update public.sessions set record_status = $2 where id = $1", [
      sessionId,
      status,
    ]);
  } finally {
    await adminQuery(
      "alter table public.sessions enable trigger sessions_guard_retired_finalization",
    );
  }
}
// Security: the audit-trigger bypass is test-only and migration-owner only; never ship it as a SECURITY DEFINER RPC, which would let callers forge audit timestamps.
// Security: never weaken the audit triggers for tests; disable as the owner and re-enable in finally.
const AUDIT_DERIVE_TRG = "appointment_audit_derive_trusted_fields_trg";
const AUDIT_APPEND_ONLY_TRG = "appointment_audit_append_only";
async function withAuditTriggerDisabled<T>(
  trigger: string,
  fn: () => Promise<T>,
): Promise<T> {
  await adminQuery(
    `alter table public.appointment_audit disable trigger ${trigger}`,
  );
  try {
    return await fn();
  } finally {
    await adminQuery(
      `alter table public.appointment_audit enable trigger ${trigger}`,
    );
  }
}
// Security: `createdAtSql` is a trusted expression written by the test, never user input.
export async function seedHistoricalAppointmentAudit(opts: {
  appointmentId: string;
  actorType: "practitioner" | "client" | "system";
  actorId: string | null;
  action: string;
  details?: Record<string, unknown>;
  createdAtSql: string;
  studioId?: string;
}): Promise<void> {
  await withAuditTriggerDisabled(AUDIT_DERIVE_TRG, async () => {
    await adminQuery(
      `insert into public.appointment_audit
         (appointment_id, studio_id, actor_type, actor_id, actor_practitioner_id,
          action, details, created_at)
       values (
         $1,
         coalesce($6::uuid, (select a.studio_id from public.appointments a where a.id = $1)),
         $2, $3,
         case when $2 = 'practitioner' then $3::uuid end,
         $4, $5::jsonb, ${opts.createdAtSql})`,
      [
        opts.appointmentId,
        opts.actorType,
        opts.actorId,
        opts.action,
        JSON.stringify(opts.details ?? {}),
        opts.studioId ?? null,
      ],
    );
  });
}
export async function backdateAppointmentAudit(
  appointmentId: string,
  action: string,
  intervalSql: string,
): Promise<void> {
  await withAuditTriggerDisabled(AUDIT_APPEND_ONLY_TRG, async () => {
    await adminQuery(
      `update public.appointment_audit
          set created_at = now() - ${intervalSql}
        where appointment_id = $1 and action = $2`,
      [appointmentId, action],
    );
  });
}
// Constraint: fixture teardown only; no runtime path may delete an audit row, service_role included.
export async function purgeAppointmentAudit(studioId: string): Promise<void> {
  await withAuditTriggerDisabled(AUDIT_APPEND_ONLY_TRG, async () => {
    await adminQuery(
      `delete from public.appointment_audit where studio_id = $1`,
      [studioId],
    );
  });
}
export const RECORD_GROUP_SQL = `select public.record_treatment_setup_group(
  $1::uuid, $2::uuid, $3,
  (select btrim(c.group_key)
     from public.treatment_setup_captures c
    where c.session_block_id = $1::uuid
      and btrim(c.group_key) = btrim($4)
    limit 1),
  $5::smallint[], $6::jsonb, $7::uuid, $8::uuid,
  case when exists (select 1
                      from public.treatment_setup_captures c
                     where c.session_block_id = $1::uuid
                       and btrim(c.group_key) = btrim($4))
       then null else $4 end
) as n`;
export async function routeFor(
  blockId: string,
): Promise<{ sessionId: string; clientId: string }> {
  const r = await adminQuery(
    `select b.session_id, s.client_id
       from public.session_blocks b
       join public.sessions s on s.id = b.session_id
      where b.id = $1`,
    [blockId],
  );
  const row = r.rows[0] as { session_id: string; client_id: string };
  return { sessionId: row.session_id, clientId: row.client_id };
}
export async function seedSession(
  studio: SeededStudio,
): Promise<{ sessionId: string; blockId: string }> {
  const sessionId = randomUUID();
  const blockId = randomUUID();
  await adminQuery(
    `insert into public.sessions (id, studio_id, client_id, practitioner_id, modality)
     values ($1, $2, $3, $4, 'electrolysis')`,
    [sessionId, studio.studioId, studio.clientId, studio.practitionerId],
  );
  await adminQuery(
    `insert into public.session_blocks (id, studio_id, session_id)
     values ($1, $2, $3)`,
    [blockId, studio.studioId, sessionId],
  );
  return { sessionId, blockId };
}
