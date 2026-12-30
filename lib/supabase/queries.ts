import { cache } from "react";
import { SESSION_COLUMNS_WITHOUT_PRICE, type ProfileReadOptions } from "@/lib/clients/profile-pricing";
import { redirect } from "next/navigation";
import { createClient } from "./server";
import { readSelectedStudioId } from "./selected-studio";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { comparePageStudio } from "@/lib/studio/page-studio";
import { readPageStudioStamp } from "@/lib/studio/page-studio-stamp";
import { authorLabel } from "@/lib/attribution";
import type { BlockArea } from "@/lib/sessions/block-areas";
import type {
  ApilusModality,
  Appointment,
  Client,
  ClientPricing,
  ElectrolysisEntry,
  ElectrolysisMode,
  LaserEntry,
  MachineFrequency,
  Modality,
  Practitioner,
  ProbeType,
  Session,
  SessionBlock,
  SessionBlockArea,
  Studio,
} from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";
import { hasChartedContent } from "@/lib/sessions/charted-session";

export {
  IdentityRefusalError,
  type IdentityRefusalKind,
} from "@/lib/supabase/identity-refusal";

export type PractitionerWithStudio = {
  practitioner: Practitioner;
  studio: Studio;
};

type ServerSupabase = Awaited<ReturnType<typeof createClient>>;

export type StudioMembershipOption = {
  studioId: string;
  studioName: string;
  role: string;
};

export type PractitionerMembership =
  | { kind: "none" }
  | { kind: "one"; value: PractitionerWithStudio }
  | { kind: "selected"; value: PractitionerWithStudio }
  | { kind: "choose"; options: StudioMembershipOption[] };

function toValue(
  row: Practitioner & { studio: Studio },
): PractitionerWithStudio {
  const { studio, ...practitioner } = row;
  return { practitioner: practitioner as Practitioner, studio };
}

async function loadActiveMembershipRows(
  supabase: ServerSupabase,
  userId: string,
): Promise<Array<Practitioner & { studio: Studio }>> {
  const { data, error } = await supabase
    .from("practitioners")
    .select("*, studio:studios(*)")
    .eq("user_id", userId)
    .eq("active", true);
  if (error) {
    throw new Error(`Failed to load practitioner: ${dbErrorCode(error)}`);
  }
  return (data ?? []) as Array<Practitioner & { studio: Studio }>;
}

type RequestIdentity =
  | { kind: "anonymous" }
  | {
      kind: "authenticated";
      userId: string;
      email: string | null;
      metadata: Record<string, unknown>;
      rows: Array<Practitioner & { studio: Studio }>;
    };

function unverifiedSubject(accessToken: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof payload?.sub === "string" && payload.sub.length > 0 ? payload.sub : null;
  } catch {
    return null;
  }
}

const loadRequestIdentity = cache(async (): Promise<RequestIdentity> => {
  const supabase = await createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return { kind: "anonymous" };
  // Security: getUser still verifies every request; rows are kept only for the user it returns.
  const claimedUserId = unverifiedSubject(session.access_token);
  const speculative = claimedUserId ? loadActiveMembershipRows(supabase, claimedUserId) : null;
  speculative?.catch(() => undefined);
  const {
    data: { user },
  } = await supabase.auth.getUser(session.access_token);
  if (!user) return { kind: "anonymous" };
  const rows = speculative && user.id === claimedUserId ? await speculative : await loadActiveMembershipRows(supabase, user.id);
  return {
    kind: "authenticated",
    userId: user.id,
    email: user.email ?? null,
    metadata: user.user_metadata ?? {},
    rows,
  };
});

export async function getRequestAuthUser(): Promise<{
  id: string;
  email: string | null;
} | null> {
  const identity = await loadRequestIdentity();
  if (identity.kind === "anonymous") return null;
  return { id: identity.userId, email: identity.email };
}

export async function getRequestUserMetadata(): Promise<Record<string, unknown>> {
  const identity = await loadRequestIdentity();
  return identity.kind === "anonymous" ? {} : identity.metadata;
}

async function resolveActivePractitionerMembership(
  rows: Array<Practitioner & { studio: Studio }>,
  selectedStudioId: string | null,
): Promise<PractitionerMembership> {
  if (rows.length === 0) return { kind: "none" };
  if (rows.length === 1) return { kind: "one", value: toValue(rows[0]) };

  if (selectedStudioId) {
    const match = rows.find((r) => r.studio_id === selectedStudioId);
    if (match) return { kind: "selected", value: toValue(match) };
  }
  return {
    kind: "choose",
    options: rows.map((r) => ({
      studioId: r.studio_id,
      studioName: r.studio.name,
      role: r.role,
    })),
  };
}

export async function listActiveStudioMemberships(): Promise<
  StudioMembershipOption[]
> {
  const identity = await loadRequestIdentity();
  if (identity.kind === "anonymous") return [];
  return identity.rows.map((r) => ({
    studioId: r.studio_id,
    studioName: r.studio.name,
    role: r.role,
  }));
}

export type PageStudioOptions = { pageStudioId?: string | null };

// Security: HON-185 refuses a tab rendered for another studio; the page id is only compared, never written.
async function refuseSwitchedStudio(value: PractitionerWithStudio, options?: PageStudioOptions): Promise<void> {
  const stamp = options && "pageStudioId" in options ? options.pageStudioId ?? null : await readPageStudioStamp();
  if (!comparePageStudio(stamp, value.studio.id).ok) {
    throw new IdentityRefusalError("studio-switched", "The page was opened for a different studio than the one now selected.", value.studio.name);
  }
}

export async function getCurrentPractitionerWithStudio(options?: PageStudioOptions): Promise<PractitionerWithStudio> {
  const identity = await loadRequestIdentity();

  if (identity.kind === "anonymous") {
    redirect("/login");
  }

  const selectedStudioId = await readSelectedStudioId();
  const membership = await resolveActivePractitionerMembership(
    identity.rows,
    selectedStudioId,
  );
  if (membership.kind === "none") {
    throw new IdentityRefusalError(
      "no-active-practitioner",
      "No active practitioner found for the signed-in user.",
    );
  }
  if (membership.kind === "choose") {
    throw new IdentityRefusalError(
      "studio-choice-required",
      `Multiple active studio memberships (${membership.options.length}) with no valid studio selection; choose a studio first.`,
    );
  }
  await refuseSwitchedStudio(membership.value, options);
  return membership.value;
}

export async function requirePractitionerWithStudio(options?: PageStudioOptions): Promise<PractitionerWithStudio> {
  const identity = await loadRequestIdentity();

  if (identity.kind === "anonymous") {
    redirect("/login");
  }

  const selectedStudioId = await readSelectedStudioId();
  const membership = await resolveActivePractitionerMembership(
    identity.rows,
    selectedStudioId,
  );
  if (membership.kind === "none") {
    redirect("/no-access");
  }
  if (membership.kind === "choose") {
    redirect("/no-access?reason=multiple-studios");
  }

  await refuseSwitchedStudio(membership.value, options);
  return membership.value;
}

export async function getPractitionersForStudio(
  studioId: string,
): Promise<Practitioner[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("practitioners")
    .select("*")
    .eq("studio_id", studioId)
    .eq("active", true)
    .order("display_name", { ascending: true });
  if (error) throw new Error(`Failed to load practitioners: ${dbErrorCode(error)}`);
  return (data ?? []) as Practitioner[];
}

const clientFields = {
  directory: ["id", "name", "preferred_name", "pronouns", "email", "phone", "address", "archived_at"],
  calendar: ["id", "name", "preferred_name", "pronouns", "email", "phone"],
  procedures: ["id", "name"],
} as const satisfies Record<string, readonly (keyof Client)[]>;
type ClientProjection = keyof typeof clientFields;
type ClientRow<K> = K extends ClientProjection
  ? Pick<Client, (typeof clientFields)[K][number]>
  : never;
export const CLIENT_DIRECTORY_COLUMNS = clientFields.directory.join(", ");
export type DirectoryClient = ClientRow<"directory">;

// Constraint: page by immutable id so the directory never stops at PostgREST's row ceiling.
async function loadStudioClientDirectory<K extends ClientProjection>(
  studioId: string,
  projection: K,
  archived: K extends "directory" ? boolean : false,
): Promise<ClientRow<K>[]> {
  const supabase = await createClient();
  const columns = projection === "directory"
    ? CLIENT_DIRECTORY_COLUMNS
    : clientFields[projection].join(", ");
  const clients: ClientRow<K>[] = [];
  const seen = new Set<string>();
  let afterId: string | null = null;
  const failure = archived ? "Failed to load archived clients" : "Failed to load clients";
  for (;;) {
    let query = supabase
      .from("clients")
      .select<string, ClientRow<K>>(columns, afterId === null ? { count: "exact" } : undefined)
      .eq("studio_id", studioId);
    query = archived ? query.not("archived_at", "is", null) : query.is("archived_at", null);
    if (afterId !== null) query = query.gt("id", afterId);
    const { data, error, count } = await query
      .order("id", { ascending: true })
      .range(0, 999);
    if (error) throw new Error(failure);
    const rows: ClientRow<K>[] = data ?? [];
    if (rows.length === 0) break;
    for (const row of rows) {
      if (seen.has(row.id)) throw new Error(failure);
      seen.add(row.id);
      clients.push(row);
    }
    // Constraint: stop early only when page one holds its own exact count; else page to empty.
    if (afterId === null && typeof count === "number" && rows.length >= count) break;
    afterId = rows[rows.length - 1].id;
  }
  return clients;
}

function compareClientIds(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function getClientsForStudio(studioId: string): Promise<DirectoryClient[]>;
export function getClientsForStudio<K extends ClientProjection>(
  studioId: string,
  projection: K,
): Promise<ClientRow<K>[]>;
export async function getClientsForStudio(studioId: string, projection: ClientProjection = "directory") {
  const clients = await loadStudioClientDirectory(studioId, projection, false);
  return clients.sort((a, b) => a.name.localeCompare(b.name, "en") || compareClientIds(a.id, b.id));
}

export async function getArchivedClientsForStudio(
  studioId: string,
): Promise<DirectoryClient[]> {
  const clients = await loadStudioClientDirectory(studioId, "directory", true);
  return clients.sort((a, b) =>
    Date.parse(b.archived_at!) - Date.parse(a.archived_at!) || compareClientIds(a.id, b.id)
  );
}

export type SessionWithEntries = Session & {
  electrolysis_entries: ElectrolysisEntry[];
  laser_entries: LaserEntry[];
};

export type ClientCheatSheet = {
  client: Client;
  pricing: ClientPricing[];
  sessions: SessionWithEntries[];
  practitioners: Practitioner[];
  attributionRoster: AttributionPractitioner[];
};

export type AttributionPractitioner = Pick<Practitioner, "id" | "display_name" | "email">;

function attributedName(
  id: string | null,
  roster: ReadonlyArray<AttributionPractitioner>,
): string | null {
  if (!id) return null;
  const match = roster.find((p) => p.id === id);
  return authorLabel(match ? match.display_name?.trim() || match.email : null);
}

export function sessionPerformerName(
  session: Pick<Session, "performed_by_practitioner_id" | "practitioner_id">,
  roster: ReadonlyArray<AttributionPractitioner>,
): string | null {
  return attributedName(session.performed_by_practitioner_id ?? session.practitioner_id, roster);
}

export function sessionRecordedByName(
  session: Pick<Session, "performed_by_practitioner_id" | "practitioner_id">,
  roster: ReadonlyArray<AttributionPractitioner>,
): string | null {
  const performer = session.performed_by_practitioner_id;
  if (!performer || performer === session.practitioner_id) return null;
  return attributedName(session.practitioner_id, roster);
}

async function getStudioRosters(studioId: string): Promise<{
  practitioners: Practitioner[];
  attributionRoster: AttributionPractitioner[];
}> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("practitioners")
    .select("*")
    .eq("studio_id", studioId)
    .order("display_name", { ascending: true });
  if (error) throw new Error(`Failed to load practitioners: ${dbErrorCode(error)}`);
  const rows = (data ?? []) as Practitioner[];
  return {
    practitioners: rows.filter((p) => p.active === true),
    attributionRoster: rows.map((p) => ({ id: p.id, display_name: p.display_name, email: p.email })),
  };
}

// Constraint: a voided pass must never appear in an active view.
function stripDeletedEntries(session: SessionWithEntries): SessionWithEntries {
  return {
    ...session,
    electrolysis_entries: (session.electrolysis_entries ?? []).filter(
      (e) => !e.deleted_at,
    ),
    laser_entries: (session.laser_entries ?? []).filter((e) => !e.deleted_at),
  };
}

async function loadClientRow(
  supabase: ServerSupabase,
  studioId: string,
  clientId: string,
): Promise<Client | null> {
  const { data, error } = await supabase
    .from("clients")
    .select("*")
    .eq("studio_id", studioId)
    .eq("id", clientId)
    .maybeSingle();

  if (error) throw new Error(`Failed to load client: ${dbErrorCode(error)}`);
  return data as Client | null;
}

export async function getClientRowById(
  studioId: string,
  clientId: string,
): Promise<Client | null> {
  return loadClientRow(await createClient(), studioId, clientId);
}

export async function getClientById(
  studioId: string,
  clientId: string,
  options: ProfileReadOptions = {},
): Promise<ClientCheatSheet | null> {
  const includePrices = options.includePrices === true;
  const supabase = await createClient();
  const client = await loadClientRow(supabase, studioId, clientId);
  if (!client) return null;

  const [pricingRes, sessionsRes, { practitioners, attributionRoster }] = await Promise.all([
    includePrices
      ? supabase
          .from("client_pricing")
          .select("*")
          .eq("studio_id", studioId)
          .eq("client_id", clientId)
          .order("effective_from", { ascending: false })
      : Promise.resolve({ data: [] as ClientPricing[], error: null }),
    supabase
      .from("sessions")
      .select(
        `${includePrices ? "*" : SESSION_COLUMNS_WITHOUT_PRICE}, electrolysis_entries(*), laser_entries(*)`,
      )
      .eq("studio_id", studioId)
      .eq("client_id", clientId)
      .is("deleted_at", null)
      .order("started_at", { ascending: false }),
    getStudioRosters(studioId),
  ]);

  if (pricingRes.error)
    throw new Error(`Failed to load pricing: ${dbErrorCode(pricingRes.error)}`);
  if (sessionsRes.error)
    throw new Error(`Failed to load sessions: ${dbErrorCode(sessionsRes.error)}`);

  return {
    client,
    pricing: (pricingRes.data ?? []) as ClientPricing[],
    sessions: ((sessionsRes.data ?? []) as unknown as SessionWithEntries[]).map(
      stripDeletedEntries,
    ),
    practitioners,
    attributionRoster,
  };
}

export type KnownSessionForPastAppointmentDedup = {
  started_at: string;
  appointment_id: string | null;
};
export async function getPastConfirmedAppointmentsForClient(
  studioId: string,
  clientId: string,
  knownSessions: ReadonlyArray<KnownSessionForPastAppointmentDedup>,
): Promise<Appointment[]> {
  const supabase = await createClient();
  const nowIso = new Date().toISOString();
  const { data, error } = await supabase
    .from("appointments")
    .select("*")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("status", "confirmed")
    .lt("starts_at", nowIso)
    .order("starts_at", { ascending: false })
    .limit(50);
  if (error) {
    throw new Error(
      `Failed to load past appointments: ${dbErrorCode(error)}`,
    );
  }
  const rows = (data ?? []) as Appointment[];
  if (rows.length === 0) return rows;

  const linkedAppointmentIds = new Set<string>();
  const unlinkedSessionStartMs: number[] = [];
  for (const s of knownSessions) {
    if (s.appointment_id) {
      linkedAppointmentIds.add(s.appointment_id);
    } else {
      const ms = new Date(s.started_at).getTime();
      if (Number.isFinite(ms)) unlinkedSessionStartMs.push(ms);
    }
  }

  const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
  return rows.filter((a) => {
    if (linkedAppointmentIds.has(a.id)) return false;
    const aMs = new Date(a.starts_at).getTime();
    return !unlinkedSessionStartMs.some(
      (sMs) => Math.abs(sMs - aMs) <= TWO_HOURS_MS,
    );
  });
}

export type ClientAppointmentTimelineRow = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: "confirmed" | "cancelled" | "completed" | "no_show";
  practitioner_id?: string | null;
  service_id: string | null;
  service_name: string | null;
  service_modality: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  postcare_email_sent_at: string | null;
  postcare_email_send_attempts: number;
  linked_session: {
    id: string;
    started_at: string;
    modality: Modality;
    charted?: boolean;
  } | null;
};

const CLIENT_APPOINTMENT_TIMELINE_LIMIT = 100;

export async function getAppointmentsForClientProfile(
  studioId: string,
  clientId: string,
): Promise<ClientAppointmentTimelineRow[]> {
  const supabase = await createClient();
  const { data: rawAppts, error: apptErr } = await supabase
    .from("appointments")
    .select(
      "id, starts_at, ends_at, status, practitioner_id, service_id, cancelled_at, cancellation_reason, postcare_email_sent_at, postcare_email_send_attempts, service:services(name, modality)",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .order("starts_at", { ascending: false })
    .limit(CLIENT_APPOINTMENT_TIMELINE_LIMIT);
  if (apptErr) {
    throw new Error(
      `Failed to load client appointments: ${dbErrorCode(apptErr)}`,
    );
  }
  const appts = (rawAppts ?? []) as Array<{
    id: string;
    starts_at: string;
    ends_at: string;
    status: "confirmed" | "cancelled" | "completed" | "no_show";
    practitioner_id: string | null;
    service_id: string | null;
    cancelled_at: string | null;
    cancellation_reason: string | null;
    postcare_email_sent_at: string | null;
    postcare_email_send_attempts: number | null;
    service:
      | { name: string; modality: string | null }
      | Array<{ name: string; modality: string | null }>
      | null;
  }>;
  if (appts.length === 0) return [];

  const apptIds = appts.map((a) => a.id);
  const { data: rawSessions, error: sessErr } = await supabase
    .from("sessions")
    .select("id, started_at, modality, appointment_id, session_blocks(deleted_at), electrolysis_entries(deleted_at), laser_entries(deleted_at)")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .in("appointment_id", apptIds)
    .is("deleted_at", null)
    .order("started_at", { ascending: false });
  if (sessErr) {
    throw new Error(
      `Failed to load linked sessions: ${dbErrorCode(sessErr)}`,
    );
  }
  const sessions = (rawSessions ?? []) as Array<{
    id: string;
    started_at: string;
    modality: Modality;
    appointment_id: string | null;
    session_blocks?: Array<{ deleted_at: string | null }> | null;
    electrolysis_entries?: Array<{ deleted_at: string | null }> | null;
    laser_entries?: Array<{ deleted_at: string | null }> | null;
  }>;
  const latestByAppointment = new Map<
    string,
    { id: string; started_at: string; modality: Modality; charted: boolean }
  >();
  for (const s of sessions) {
    if (!s.appointment_id) continue;
    if (latestByAppointment.has(s.appointment_id)) continue;
    latestByAppointment.set(s.appointment_id, {
      id: s.id,
      started_at: s.started_at,
      modality: s.modality,
      charted: hasChartedContent(s, new Map([[s.id, s.session_blocks ?? []]])),
    });
  }

  return appts.map((a) => {
    const svc = Array.isArray(a.service) ? (a.service[0] ?? null) : a.service;
    return {
      id: a.id,
      starts_at: a.starts_at,
      ends_at: a.ends_at,
      status: a.status,
      practitioner_id: a.practitioner_id,
      service_id: a.service_id,
      service_name: svc?.name ?? null,
      service_modality: svc?.modality ?? null,
      cancelled_at: a.cancelled_at,
      cancellation_reason: a.cancellation_reason,
      postcare_email_sent_at: a.postcare_email_sent_at,
      postcare_email_send_attempts: a.postcare_email_send_attempts ?? 0,
      linked_session: latestByAppointment.get(a.id) ?? null,
    };
  });
}

export async function getSessionForClient(
  studioId: string,
  clientId: string,
  sessionId: string,
): Promise<SessionWithEntries | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("sessions")
    .select("*, electrolysis_entries(*), laser_entries(*)")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("id", sessionId)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) throw new Error(`Failed to load session: ${dbErrorCode(error)}`);
  return data ? stripDeletedEntries(data as SessionWithEntries) : null;
}

export async function getRecentEntryForClient(
  studioId: string,
  clientId: string,
  modality: Modality,
): Promise<ElectrolysisEntry | LaserEntry | null> {
  const supabase = await createClient();
  const entryTable =
    modality === "electrolysis" ? "electrolysis_entries" : "laser_entries";

  const { data: sessionRows, error: sessErr } = await supabase
    .from("sessions")
    .select(`id, ${entryTable}(*)`)
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("modality", modality)
    .is("deleted_at", null)
    .order("started_at", { ascending: false })
    .limit(10);

  if (sessErr) throw new Error(`Failed to load recent session: ${dbErrorCode(sessErr)}`);

  for (const row of sessionRows ?? []) {
    const entries = (
      (row as unknown as { [k: string]: (ElectrolysisEntry | LaserEntry)[] })[
        entryTable
      ] ?? []
    ).filter((e) => !e.deleted_at);
    if (entries.length > 0) {
      const sorted = [...entries].sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
      return sorted[0];
    }
  }
  return null;
}

export async function getLaserTreatmentCountsForClient(
  studioId: string,
  clientId: string,
): Promise<Record<string, number>> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("sessions")
    .select("id, laser_entries(zone, deleted_at)")
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("modality", "laser")
    .is("deleted_at", null);

  if (error)
    throw new Error(`Failed to load laser treatment counts: ${dbErrorCode(error)}`);

  const counts: Record<string, number> = {};
  for (const row of data ?? []) {
    const entries = (
      row as unknown as {
        laser_entries: { zone: string; deleted_at: string | null }[];
      }
    ).laser_entries;
    for (const e of entries ?? []) {
      if (e.deleted_at) continue;
      counts[e.zone] = (counts[e.zone] ?? 0) + 1;
    }
  }
  return counts;
}

export async function getPriorLaserSessionCount(
  studioId: string,
  clientId: string,
  beforeIso: string,
): Promise<number> {
  const supabase = await createClient();
  const { count, error } = await supabase
    .from("sessions")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .eq("modality", "laser")
    .is("deleted_at", null)
    .lt("started_at", beforeIso);
  if (error) {
    throw new Error(`Failed to count prior laser sessions: ${dbErrorCode(error)}`);
  }
  return count ?? 0;
}

export async function getSessionAudit(
  sessionId: string,
): Promise<import("@/lib/types/database").SessionAudit[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("session_audit")
    .select("*")
    .eq("session_id", sessionId)
    .order("edited_at", { ascending: true });
  if (error) throw new Error(`Failed to load session audit: ${dbErrorCode(error)}`);
  return (data ?? []) as import("@/lib/types/database").SessionAudit[];
}

export type SessionBlockWithEntries = SessionBlock & {
  electrolysis_entries: ElectrolysisEntry[];
  structured_areas: SessionBlockArea[];
};

export type SessionWithBlocks = {
  session: Session;
  blocks: SessionBlockWithEntries[];
  orphan_entries: ElectrolysisEntry[];
};

export const SESSION_BLOCK_AREA_ID_CHUNK = 50;

export const SESSION_BLOCK_AREA_ROW_LIMIT = 1000;

export async function getSessionBlockAreasByBlockIds(
  blockIds: ReadonlyArray<string>,
  studioId?: string,
): Promise<Map<string, SessionBlockArea[]>> {
  const out = new Map<string, SessionBlockArea[]>();
  const ids = [...new Set(blockIds)].filter(Boolean);
  if (ids.length === 0) return out;
  const supabase = await createClient();

  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += SESSION_BLOCK_AREA_ID_CHUNK) {
    chunks.push(ids.slice(i, i + SESSION_BLOCK_AREA_ID_CHUNK));
  }

  const perChunk = await Promise.all(
    chunks.map(async (chunk) => {
      let query = supabase
        .from("session_block_areas")
        .select("*", { count: "exact" })
        .in("session_block_id", chunk);
      // Security: explicit studio filter as defence in depth alongside RLS.
      if (studioId) query = query.eq("studio_id", studioId);
      const { data, count, error } = await query
        .order("display_order", { ascending: true })
        .order("created_at", { ascending: true })
        .limit(SESSION_BLOCK_AREA_ROW_LIMIT);
      if (error) throw new Error(`Failed to load block areas: ${dbErrorCode(error)}`);
      if (!Array.isArray(data)) throw new Error("Failed to load block areas: response missing");
      const rows = data as SessionBlockArea[];
      if (rows.length >= SESSION_BLOCK_AREA_ROW_LIMIT) {
        throw new Error(
          `Failed to load block areas: response reached the ${SESSION_BLOCK_AREA_ROW_LIMIT}-row ceiling for ${chunk.length} blocks, so the area set may be incomplete`,
        );
      }
      if (count != null && count !== rows.length) {
        throw new Error("Failed to load block areas: response may be incomplete");
      }
      return rows;
    }),
  );

  for (const rows of perChunk) {
    for (const a of rows) {
      const bucket = out.get(a.session_block_id) ?? [];
      bucket.push(a);
      out.set(a.session_block_id, bucket);
    }
  }
  return out;
}

export async function attachStructuredAreas<
  T extends { id: string; structured_areas?: ReadonlyArray<BlockArea> | null },
>(blocks: T[], studioId?: string): Promise<T[]> {
  if (blocks.length === 0) return blocks;
  const byBlock = await getSessionBlockAreasByBlockIds(
    blocks.map((b) => b.id),
    studioId,
  );
  for (const block of blocks) {
    block.structured_areas = byBlock.get(block.id) ?? [];
  }
  return blocks;
}

type CountResult = { count: number }[];

type VisitBlock = SessionBlock & {
  structured_areas: SessionBlockArea[];
  area_total: CountResult;
};

type ChartRead = Session & {
  blocks: VisitBlock[];
  block_total: CountResult;
  passes: ElectrolysisEntry[];
  pass_total: CountResult;
};

function requireCompleteRows<T>(rows: T[], total: CountResult, part: string): T[] {
  if (!Array.isArray(rows) || !Array.isArray(total) || total.length !== 1 || total[0]?.count !== rows.length) {
    throw new Error(`Failed to load ${part}: response may be incomplete`);
  }
  return rows;
}

function registerChartId(seen: Set<string>, id: unknown) {
  if (typeof id !== "string" || !id.trim() || seen.has(id)) {
    throw new Error("Failed to load chart: response may be incomplete");
  }
  seen.add(id);
}

export async function getSessionWithBlocks(
  sessionId: string,
): Promise<SessionWithBlocks | null> {
  const supabase = await createClient();

  // Constraint: edits can replace areas and passes between reads without changing counts.
  const { data, error } = await supabase
    .from("sessions")
    .select(`
      *,
      blocks:session_blocks(*, structured_areas:session_block_areas(*), area_total:session_block_areas(count)),
      block_total:session_blocks(count),
      passes:electrolysis_entries(*),
      pass_total:electrolysis_entries(count)
    `)
    .eq("id", sessionId)
    .is("deleted_at", null)
    .is("blocks.deleted_at", null)
    .is("block_total.deleted_at", null)
    .is("passes.deleted_at", null)
    .is("pass_total.deleted_at", null)
    .order("sort_order", { referencedTable: "blocks" })
    .order("id", { referencedTable: "blocks" })
    .order("display_order", { referencedTable: "blocks.structured_areas" })
    .order("created_at", { referencedTable: "blocks.structured_areas" })
    .order("id", { referencedTable: "blocks.structured_areas" })
    .order("created_at", { referencedTable: "passes" })
    .order("id", { referencedTable: "passes" })
    .maybeSingle();

  if (error) throw new Error(`Failed to load session, passes or block areas: ${dbErrorCode(error)}`);
  if (!data) return null;

  const { blocks: liveBlocks, block_total, passes, pass_total, ...session } = data as ChartRead;
  if (session.id !== sessionId || !session.studio_id || session.deleted_at !== null) {
    throw new Error("Failed to load chart: response may be incomplete");
  }
  const blocks = requireCompleteRows(liveBlocks, block_total, "blocks");
  const entries = requireCompleteRows(passes, pass_total, "passes");

  const byBlock = new Map<string, ElectrolysisEntry[]>();
  const orphan: ElectrolysisEntry[] = [];
  const passIds = new Set<string>();
  for (const e of entries) {
    registerChartId(passIds, e?.id);
    if (e.session_id !== sessionId || e.deleted_at !== null) {
      throw new Error("Failed to load chart: pass list may be incomplete");
    }
    if (e.block_id === null) {
      orphan.push(e);
      continue;
    }
    if (typeof e.block_id !== "string" || !e.block_id.trim()) {
      throw new Error("Failed to load chart: pass list may be incomplete");
    }
    const bucket = byBlock.get(e.block_id) ?? [];
    bucket.push(e);
    byBlock.set(e.block_id, bucket);
  }

  const visible = new Set<string>();
  const areaIds = new Set<string>();
  let chunkAreaCount = 0;
  const blocksWithEntries: SessionBlockWithEntries[] = blocks.map((row, i) => {
    registerChartId(visible, row?.id);
    const { structured_areas, area_total, ...block } = row;
    if (block.session_id !== sessionId || block.studio_id !== session.studio_id || block.deleted_at !== null) {
      throw new Error("Failed to load chart: response may be incomplete");
    }
    requireCompleteRows(structured_areas, area_total, "block areas");
    if (i % SESSION_BLOCK_AREA_ID_CHUNK === 0) chunkAreaCount = 0;
    chunkAreaCount += structured_areas.length;
    if (chunkAreaCount >= SESSION_BLOCK_AREA_ROW_LIMIT) {
      throw new Error("Failed to load block areas: response may be incomplete");
    }
    for (const area of structured_areas) {
      registerChartId(areaIds, area?.id);
      if (area.session_block_id !== block.id || area.studio_id !== session.studio_id) {
        throw new Error("Failed to load block areas: response may be incomplete");
      }
    }
    return { ...block, structured_areas, electrolysis_entries: byBlock.get(block.id) ?? [] };
  });

  // Constraint: older area removals could leave passes behind. Only a confirmed removal accounts for a missing block.
  const missing = [...byBlock.keys()].filter((id) => !visible.has(id));
  for (let i = 0; i < missing.length; i += SESSION_BLOCK_AREA_ID_CHUNK) {
    const ids = missing.slice(i, i + SESSION_BLOCK_AREA_ID_CHUNK);
    const removed = await supabase
      .from("session_blocks")
      .select("id, studio_id, session_id, deleted_at", { count: "exact" })
      .eq("studio_id", session.studio_id)
      .eq("session_id", sessionId)
      .in("id", ids)
      .not("deleted_at", "is", null);
    if (removed.error || !Array.isArray(removed.data) || removed.count !== ids.length || removed.data.length !== ids.length) {
      throw new Error("Failed to load chart: pass list may be incomplete");
    }
    const unverified = new Set(ids);
    for (const row of removed.data) {
      if (row?.studio_id !== session.studio_id || row.session_id !== sessionId ||
          !row.deleted_at || !unverified.delete(row.id)) {
        throw new Error("Failed to load chart: pass list may be incomplete");
      }
    }
  }

  return { session, blocks: blocksWithEntries, orphan_entries: orphan };
}

export type TreatmentParams = {
  mode: ElectrolysisMode | null;
  apilus_modality: ApilusModality | null;
  energy_level: number | null;
  minutes_performed: number | null;
  probe_type: ProbeType | null;
  probe_size: string | null;
  machine_frequency: MachineFrequency | null;
};

export async function studioHasLegacyMachineHistory(
  studioId: string,
  legacyProfileId: string,
): Promise<boolean> {
  const supabase = await createClient();
  const liveBlock = () =>
    supabase
      .from("session_blocks")
      .select("studio_id")
      .eq("studio_id", studioId)
      .is("deleted_at", null)
      .limit(1);

  const current = await liveBlock().or(`mode.not.is.null,machine_profile_id.eq.${legacyProfileId}`);
  const matched = ({ data, error, status }: typeof current): boolean | null => {
    // Constraint: a 404 or malformed success without a count must not introduce a machine choice.
    if (status === 404 || (status === 0 && error?.message?.startsWith("SyntaxError:"))) return false;
    if (error) return null;
    return Array.isArray(data) && data.length === 1 && data[0]?.studio_id === studioId;
  };
  return matched(current) ?? matched(await liveBlock().not("mode", "is", null)) ?? true;
}
