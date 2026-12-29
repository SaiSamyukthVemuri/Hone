import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";
import { generateIntakeToken } from "./tokens";
import type { ClientIntakeForm } from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";

export const INTAKE_LINK_TTL_DAYS = 14;

type IntakeStatusRow = Pick<ClientIntakeForm, "status">;

export function getLatestIntakeForClient(
  studioId: string,
  clientId: string,
  columns: "status",
): Promise<IntakeStatusRow | null>;
export function getLatestIntakeForClient(
  studioId: string,
  clientId: string,
): Promise<ClientIntakeForm | null>;
export async function getLatestIntakeForClient(
  studioId: string,
  clientId: string,
  columns: "*" | "status" = "*",
) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("client_intake_forms")
    .select(columns)
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<ClientIntakeForm | IntakeStatusRow>();
  if (error) throw new Error(`Failed to load intake: ${dbErrorCode(error)}`);
  return data ?? null;
}

export async function getLatestSubmittedOrReviewedIntakeForClient(
  studioId: string,
  clientId: string,
): Promise<ClientIntakeForm | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("client_intake_forms")
    .select("*")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .in("status", ["submitted", "reviewed"])
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    throw new Error(
      `Failed to load submitted intake: ${dbErrorCode(error)}`,
    );
  }
  return (data ?? null) as ClientIntakeForm | null;
}

export async function getIntakeById(
  studioId: string,
  intakeId: string,
): Promise<ClientIntakeForm | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("client_intake_forms")
    .select("*")
    .eq("studio_id", studioId)
    .eq("id", intakeId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error(`Failed to load intake: ${dbErrorCode(error)}`);
  return (data ?? null) as ClientIntakeForm | null;
}

export async function ensureIntakeForClient(params: {
  studioId: string;
  clientId: string;
  appOrigin: string;
  emailed?: boolean;
}): Promise<{ id: string; url: string } | null> {
  const admin = createAdminClient();
  const issued = await openIntakeLink(admin, params);
  if (issued) await stampIntakeLinkIssued(admin, issued.id, { emailed: params.emailed ?? true });
  return issued;
}

// Constraint: an inline view sends nothing, so the staff send record (last sent, count, expiry) is untouched.
export async function openIntakeForInlineView(params: {
  studioId: string;
  clientId: string;
  appOrigin: string;
}): Promise<{ id: string; url: string } | null> {
  return openIntakeLink(createAdminClient(), params);
}

const UNIQUE_VIOLATION = "23505";

// Constraint: callers that saw the same forms get the same id, so the primary key lets only one of them add a form.
function nextIntakeId(params: { studioId: string; clientId: string }, seen: string[]): string {
  const h = createHash("sha256").update(["intake", params.studioId, params.clientId, ...seen.sort()].join(":")).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function findOrCreateIntake(
  admin: SupabaseClient,
  params: { studioId: string; clientId: string },
): Promise<{ id: string; status: string } | null> {
  // Constraint: while a page is drawn Next.js answers a repeated GET from memory; one with a signal is always sent.
  const fresh = new AbortController().signal;
  for (let attempt = 0; attempt < 3; attempt++) {
    // Constraint: every index here holds only forms that are not deleted, so the usual look needs this condition.
    const { data: open, error: lookupErr } = await admin
      .from("client_intake_forms")
      .select("id, status")
      .eq("studio_id", params.studioId)
      .eq("client_id", params.clientId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .abortSignal(fresh)
      .maybeSingle();
    if (lookupErr) {
      console.error("Failed to look up intake for client:", dbErrorCode(lookupErr));
      return null;
    }
    if (open) return open;

    const { data: forms, error: allErr } = await admin
      .from("client_intake_forms")
      .select("id, status, deleted_at")
      .eq("studio_id", params.studioId)
      .eq("client_id", params.clientId)
      .order("created_at", { ascending: false })
      .abortSignal(fresh);
    if (allErr) {
      console.error("Failed to look up intake for client:", dbErrorCode(allErr));
      return null;
    }
    const appeared = forms.find((form) => form.deleted_at === null);
    if (appeared) return { id: appeared.id, status: appeared.status };

    const { data: created, error: insertErr } = await admin
      .from("client_intake_forms")
      .insert({
        id: nextIntakeId(params, forms.map((form) => form.id)),
        questionnaire_snapshot: null,
        studio_id: params.studioId,
        client_id: params.clientId,
      })
      .select("id, status")
      .single();
    if (created) return created;
    if (dbErrorCode(insertErr, [UNIQUE_VIOLATION]) !== UNIQUE_VIOLATION) {
      console.error("Failed to create intake:", dbErrorCode(insertErr));
      return null;
    }
  }
  console.error("Failed to create intake:", UNIQUE_VIOLATION);
  return null;
}

async function openIntakeLink(
  admin: SupabaseClient,
  params: { studioId: string; clientId: string; appOrigin: string },
): Promise<{ id: string; url: string } | null> {
  const intake = await findOrCreateIntake(admin, params);
  if (!intake || intake.status === "submitted" || intake.status === "reviewed") return null;

  const expires = new Date(Date.now() + INTAKE_LINK_TTL_DAYS * 24 * 60 * 60 * 1000);
  const token = generateIntakeToken(intake.id, expires);
  return { id: intake.id, url: `${params.appOrigin}/intake/${token}` };
}

export async function createIntakeRequestForClient(params: {
  studioId: string;
  clientId: string;
  requestedBy: string | null;
  appOrigin: string;
  request?: { id: string; assisted: boolean; email: string | null };
}): Promise<{ id: string; url: string; conflict?: never } | { conflict: true; id?: never; url?: never } | null> {
  const admin = createAdminClient();
  if (params.request) {
    const { id, assisted, email } = params.request;
    const { data, error } = await admin.rpc("issue_staff_intake_once", {
      p_studio_id: params.studioId, p_actor_id: params.requestedBy, p_client_id: params.clientId,
      p_request_id: id, p_assisted: assisted,
      p_email_digest: email === null ? null : createHash("sha256").update(email).digest("hex"),
    });
    if (error?.code === "HN409") return { conflict: true };
    if (error || !data?.id || !Number.isFinite(Date.parse(data.issued_at))) return null;
    return { id: data.id, url: generateIntakeLinkUrl(data.id, params.appOrigin, Date.parse(data.issued_at)) };
  }
  const { data: created, error: insertErr } = await admin
    .from("client_intake_forms")
    .insert({
      questionnaire_snapshot: null,
      studio_id: params.studioId,
      client_id: params.clientId,
      requested_at: new Date().toISOString(),
      requested_by: params.requestedBy,
    })
    .select("id")
    .single();
  if (insertErr || !created) {
    console.error(
      "Failed to create intake reissue row:",
      dbErrorCode(insertErr),
    );
    return null;
  }
  const url = generateIntakeLinkUrl(created.id, params.appOrigin);
  return { id: created.id, url };
}

export async function getIntakeHistoryForClient(
  studioId: string,
  clientId: string,
): Promise<ClientIntakeForm[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("client_intake_forms")
    .select("*")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Failed to load intake history: ${dbErrorCode(error)}`);
  return (data ?? []) as ClientIntakeForm[];
}

export function generateIntakeLinkUrl(
  intakeId: string,
  appOrigin: string,
  issuedAt = Date.now(),
): string {
  const expires = new Date(issuedAt + INTAKE_LINK_TTL_DAYS * 24 * 60 * 60 * 1000);
  const token = generateIntakeToken(intakeId, expires);
  return `${appOrigin}/intake/${token}`;
}

export async function stampIntakeLinkIssued(
  admin: SupabaseClient,
  intakeId: string,
  opts: { emailed: boolean },
): Promise<void> {
  const nowMs = Date.now();
  const expiresAt = new Date(
    nowMs + INTAKE_LINK_TTL_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  const { data: current } = await admin
    .from("client_intake_forms")
    .select("intake_link_send_count")
    .eq("id", intakeId)
    .maybeSingle();
  const nextCount =
    ((current?.intake_link_send_count as number | null) ?? 0) + 1;

  const patch: Record<string, unknown> = {
    intake_link_expires_at: expiresAt,
    intake_link_send_count: nextCount,
  };
  if (opts.emailed) {
    patch.intake_link_last_sent_at = new Date(nowMs).toISOString();
  }

  const { error } = await admin
    .from("client_intake_forms")
    .update(patch)
    .eq("id", intakeId);
  if (error) {
    console.error("Failed to stamp intake link metadata:", dbErrorCode(error));
  }
}
