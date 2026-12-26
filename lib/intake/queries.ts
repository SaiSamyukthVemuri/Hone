import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";
import { generateIntakeToken } from "./tokens";
import type { ClientIntakeForm } from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";
import { openIntake } from "./open-intake";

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

async function openIntakeLink(
  admin: SupabaseClient,
  params: { studioId: string; clientId: string; appOrigin: string },
): Promise<{ id: string; url: string } | null> {

  const { data: existing, error: lookupErr } = await admin
    .from("client_intake_forms")
    .select("id, status")
    .eq("studio_id", params.studioId)
    .eq("client_id", params.clientId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lookupErr) {
    console.error("Failed to look up intake for client:", dbErrorCode(lookupErr));
    return null;
  }
  if (existing && (existing.status === "submitted" || existing.status === "reviewed")) {
    return null;
  }

  let intakeId: string;
  if (existing) {
    intakeId = existing.id;
  } else {
    const opened = await openIntake(admin, { studio_id: params.studioId, client_id: params.clientId });
    if (!opened) return null;
    intakeId = opened.id;
  }

  const expires = new Date(Date.now() + INTAKE_LINK_TTL_DAYS * 24 * 60 * 60 * 1000);
  const token = generateIntakeToken(intakeId, expires);
  return { id: intakeId, url: `${params.appOrigin}/intake/${token}` };
}

export async function createIntakeRequestForClient(params: {
  studioId: string;
  clientId: string;
  requestedBy: string | null;
  appOrigin: string;
}): Promise<{ id: string; url: string } | null> {
  const admin = createAdminClient();
  const requested = { requested_at: new Date().toISOString(), requested_by: params.requestedBy };
  const opened = await openIntake(admin, { studio_id: params.studioId, client_id: params.clientId, ...requested });
  if (!opened) return null;
  if (opened.reused) {
    const { error } = await admin.from("client_intake_forms").update(requested).eq("id", opened.id);
    if (error) {
      console.error("Failed to stamp the intake request:", dbErrorCode(error));
      return null;
    }
  }
  return { id: opened.id, url: generateIntakeLinkUrl(opened.id, params.appOrigin) };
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
): string {
  const expires = new Date(Date.now() + INTAKE_LINK_TTL_DAYS * 24 * 60 * 60 * 1000);
  const token = generateIntakeToken(intakeId, expires);
  return `${appOrigin}/intake/${token}`;
}

export async function stampIntakeLinkEmailed(admin: SupabaseClient, intakeId: string): Promise<void> {
  const { error } = await admin
    .from("client_intake_forms")
    .update({ intake_link_last_sent_at: new Date().toISOString() })
    .eq("id", intakeId);
  if (error) {
    console.error("Failed to stamp intake link email time:", dbErrorCode(error));
  }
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
