import { cache } from "react";
import { SESSION_COLUMNS_WITHOUT_PRICE, type ProfileReadOptions } from "@/lib/clients/profile-pricing";
import { redirect } from "next/navigation";
import { createClient } from "./server";
import { readSelectedStudioId } from "./selected-studio";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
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
  ProbeLot,
  ProbeType,
  Session,
  SessionBlock,
  SessionBlockArea,
  Studio,
} from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";

export {
  IdentityRefusalError,
  type IdentityRefusalKind,
} from "@/lib/supabase/identity-refusal";

export type PractitionerWithStudio = {
  practitioner: Practitioner;
  studio: Studio;
};

type ServerSupabase = Awaited<ReturnType<typeof createClient>>;

// Resolution of a signed-in user's ACTIVE practitioner memberships.
//
// Hone lets a user be an active practitioner in more than one studio: the
// practitioners unique key is (studio_id, user_id) (NOT user_id) so 0, 1, or
// 2+ active rows are all reachable states. (The old resolvers used
// `.maybeSingle()`, which ERRORS on 2+ rows.)
//
// For 2+ memberships the user must CHOOSE a studio; the choice is persisted in
// the httpOnly `hone_selected_studio` cookie (see lib/supabase/selected-studio).
// The cookie is NEVER trusted on its own: this resolver honors it only if it
// matches one of the user's ACTIVE memberships (the rows below are already
// user-scoped + RLS-scoped). A missing/stale/forged value resolves to "choose"
// (the chooser), never to another studio's data, and a studio is NEVER
// auto-picked for a multi-membership user.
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

// ===========================================================================
// PERF-01A. ONE identity resolution per request.
// ===========================================================================
//
// THE MEASURED PROBLEM. Three semantic wrappers sat on top of the same two
// physical calls, and each one made them again. A single authenticated
// navigation resolved identity THREE times inside one render:
//
//   app/(app)/layout.tsx  requirePractitionerWithStudio()   getUser + select
//   app/(app)/layout.tsx  listActiveStudioMemberships()     getUser + select
//   the page itself       getCurrentPractitionerWithStudio() getUser + select
//
// and because the shell awaits before it returns the JSX that contains
// `{children}`, all three ran SERIALLY: six network round trips to Supabase
// before the page's own domain reads could start. `auth.getUser()` is not a
// cookie read — supabase-js calls GoTrue `/auth/v1/user` to validate the
// token, so each one is a real round trip, and the membership select cannot
// start until it returns.
//
// WHAT THIS IS. `cache()` from React memoises for the lifetime of ONE server
// request. It is not a cache in the sense this repository forbids: there is no
// key, no TTL, no revalidation, no `unstable_cache`, no shared store, and
// nothing survives the response. Two requests, even from the same user one
// millisecond apart, resolve independently. `lib/observability/perf-timing.ts`
// already relies on exactly this scoping for its per-request collector.
//
// WHAT IT IS NOT, precisely because identity is what is being deduplicated:
//   * NOT a session cache. The auth token is still validated against GoTrue on
//     every request. A revoked session is refused on the very next navigation.
//   * NOT a tenant cache. Rows are re-read per request and re-checked against
//     the selected-studio cookie every time a wrapper is called.
//   * NOT trusted from the middleware. The middleware's own check stays; this
//     never reads its result. RLS is unchanged: the same user-scoped,
//     active-scoped select runs on the same authenticated (anon-key) client.
//
// The COOKIE is deliberately NOT memoised. `readSelectedStudioId()` is a local
// header read with no network cost, and a server action may change the
// selection mid-request — so every wrapper re-reads it and re-validates it
// against these rows. Memoising the rows can never pin a stale selection.
//
// Outside a request scope — unit tests, scripts — `cache()` neither throws nor
// dedupes; it simply calls through. So the behavioural suites that drive these
// wrappers with per-test fixtures keep resolving fresh, and no test-only back
// door is needed. (Same documented property perf-timing.ts depends on.)
type RequestIdentity =
  | { kind: "anonymous" }
  | {
      kind: "authenticated";
      userId: string;
      email: string | null;
      rows: Array<Practitioner & { studio: Studio }>;
    };

const loadRequestIdentity = cache(async (): Promise<RequestIdentity> => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { kind: "anonymous" };
  // Deliberately NOT wrapped: a failed membership read must reach the caller
  // exactly as it did before, not be swallowed into "no memberships".
  const rows = await loadActiveMembershipRows(supabase, user.id);
  return {
    kind: "authenticated",
    userId: user.id,
    email: user.email ?? null,
    rows,
  };
});

// The verified auth user (id + email) behind this request's identity read,
// for the platform-admin check (lib/admin.ts isAdmin). Comes from the same
// memoised `getUser()` call, so it adds no auth round trip. Never derived
// from a practitioner row.
export async function getRequestAuthUser(): Promise<{
  id: string;
  email: string | null;
} | null> {
  const identity = await loadRequestIdentity();
  if (identity.kind === "anonymous") return null;
  return { id: identity.userId, email: identity.email };
}

async function resolveActivePractitionerMembership(
  rows: Array<Practitioner & { studio: Studio }>,
  selectedStudioId: string | null,
): Promise<PractitionerMembership> {
  if (rows.length === 0) return { kind: "none" };
  if (rows.length === 1) return { kind: "one", value: toValue(rows[0]) };

  // 2+ active memberships: honor a valid selection, otherwise send to chooser.
  if (selectedStudioId) {
    const match = rows.find((r) => r.studio_id === selectedStudioId);
    if (match) return { kind: "selected", value: toValue(match) };
    // else: stale/forged selection: fall through to the chooser (never trust it).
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

// The user's active studio memberships (for the chooser + the "Switch studio"
// affordance). RLS-scoped + user-scoped; safe to expose studio name + role.
export async function listActiveStudioMemberships(): Promise<
  StudioMembershipOption[]
> {
  // PERF-01A: reuses this request's single identity resolution. Behaviour is
  // unchanged — anonymous still yields no options, and the rows are still the
  // RLS-scoped active memberships of the signed-in user.
  const identity = await loadRequestIdentity();
  if (identity.kind === "anonymous") return [];
  return identity.rows.map((r) => ({
    studioId: r.studio_id,
    studioName: r.studio.name,
    role: r.role,
  }));
}

// The SERVER-ACTION backstop. Returns the signed-in user's active practitioner
// row + studio, redirects to /login if there is no auth user, and THROWS when
// there is no usable membership (none, or 2+ with no valid selection), because
// a redirect raised inside an action's try/catch would be swallowed into that
// action's generic denial.
//
// Server actions ONLY. Pages, layouts and server components call
// requirePractitionerWithStudio() below (SENTRY-IDENTITY-01). Next renders a
// route's layouts and its page IN PARALLEL, so the shell layout's redirect does
// not stop a page from running: a page that threw here still reached
// onRequestError (Sentry) on every full load, and on a soft navigation, where
// the shell layout is not re-rendered at all, the throw WAS the screen the
// practitioner saw. The middleware's gate narrows that window but cannot close
// it: a membership deactivated after the middleware admits a request is first
// seen by this read. tests/app/authenticated-pages-identity-sweep.test.ts
// renders every authenticated page and layout in each identity state and
// proves it redirects; tests/source-guards/server-render-identity-guard.test.ts is the
// fast syntactic hint that keeps server-rendered modules off this function.
export async function getCurrentPractitionerWithStudio(): Promise<PractitionerWithStudio> {
  // PERF-01A: same three outcomes, resolved from this request's single
  // identity read instead of a third round trip to GoTrue and Postgres.
  const identity = await loadRequestIdentity();

  if (identity.kind === "anonymous") {
    redirect("/login");
  }

  // Re-read every call: a server action may set the selection mid-request, and
  // it is re-validated against the rows below rather than trusted.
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
    // Controlled (not raw-DB) error, and never an auto-picked studio. Only a
    // server action reaches this branch: a server-rendered module never calls
    // this function, so its multi-membership user is redirected to the chooser
    // instead.
    throw new IdentityRefusalError(
      "studio-choice-required",
      `Multiple active studio memberships (${membership.options.length}) with no valid studio selection; choose a studio first.`,
    );
  }
  return membership.value;
}

// Route-guard variant of getCurrentPractitionerWithStudio for EVERY
// server-rendered module: the authenticated app shell (app/(app)/layout.tsx),
// every page and nested layout, and any server component that needs identity.
// Hone is invite-only (PR #189 / migration 0081 / PR #253): a signed-in user
// with no active practitioner row: e.g. an uninvited Google sign-in, which
// creates an auth.users row but NO studio/practitioner, must not reach the app.
// Instead of throwing a raw 500 (what getCurrentPractitionerWithStudio
// does), this redirects:
//   * no auth user                 -> /login
//   * authed, but no studio        -> /no-access  (the safe invite-only gate)
//   * authed, 2+ studios, no valid selection -> /no-access?reason=multiple-studios (chooser)
// A failed membership read is NOT one of those states: it still throws (from
// loadActiveMembershipRows), so a broken read stays loud instead of becoming a
// quiet "no access".
// The throwing variant stays the backstop for direct server-action POSTs,
// where a surrounding try/catch would swallow a redirect. A redirect is wanted
// everywhere else, and the shell layout alone cannot provide it for its pages:
// see getCurrentPractitionerWithStudio above (SENTRY-IDENTITY-01).
export async function requirePractitionerWithStudio(): Promise<PractitionerWithStudio> {
  // PERF-01A: same three redirect outcomes, resolved from this request's
  // single identity read. The redirects stay OUT of the memoised function so a
  // control-flow signal is never what gets cached.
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
    // Authenticated but no studio membership: invite-only gate.
    redirect("/no-access");
  }
  if (membership.kind === "choose") {
    // Authenticated with 2+ active studios but no valid selection: send to the
    // chooser (never an auto-picked studio). /no-access renders the chooser
    // when the active count is > 1.
    redirect("/no-access?reason=multiple-studios");
  }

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

// DAT-001: a directory must not silently stop at PostgREST's row ceiling.
// Keep user/studio/archive scope on EVERY page. Traverse by immutable id, not
// an offset into mutable membership/name/archive order: a previous-page edit
// must not shift an unread client behind the next page. Sort the collected
// snapshots for display only after traversal. This is not a DB-wide snapshot.
// Continue to empty even with a lower server cap; errors/repeated rows refuse
// the whole directory rather than return a partial list.
//
// DAT-001 minimal returned fields: name the columns. This is the union of
// what the directory's consumers read (/clients, the calendar quick-book
// drawer, records' exposed-person selector, procedure filter and print).
// Clinical, consent and emergency-contact columns never leave the database
// for a list. A consumer that needs another column must add it here.
export const CLIENT_DIRECTORY_COLUMNS =
  "id, name, pronouns, email, phone, address, archived_at";
export type DirectoryClient = Pick<
  Client,
  "id" | "name" | "pronouns" | "email" | "phone" | "address" | "archived_at"
>;

async function loadStudioClientDirectory(studioId: string, archived: boolean): Promise<DirectoryClient[]> {
  const supabase = await createClient();
  const clients: DirectoryClient[] = [];
  const seen = new Set<string>();
  let afterId: string | null = null;
  const failure = archived ? "Failed to load archived clients" : "Failed to load clients";
  for (;;) {
    let query = supabase.from("clients").select(CLIENT_DIRECTORY_COLUMNS).eq("studio_id", studioId);
    query = archived ? query.not("archived_at", "is", null) : query.is("archived_at", null);
    if (afterId !== null) query = query.gt("id", afterId);
    const { data, error } = await query
      .order("id", { ascending: true })
      .range(0, 999);
    // Database messages may contain client data; never expose them here.
    if (error) throw new Error(failure);
    const rows = (data ?? []) as DirectoryClient[];
    if (rows.length === 0) {
      return clients.sort((a, b) => (
        archived
          ? Date.parse(b.archived_at!) - Date.parse(a.archived_at!)
          : a.name.localeCompare(b.name, "en")
      ) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }
    for (const row of rows) {
      if (seen.has(row.id)) throw new Error(failure);
      seen.add(row.id);
      clients.push(row);
    }
    afterId = rows[rows.length - 1].id;
  }
}

export async function getClientsForStudio(studioId: string): Promise<DirectoryClient[]> {
  // PR Willow launch fixes (migration 0050): filter archived clients
  // out of the active list. Archived rows still exist (their
  // appointments, sessions, intake, treatment plans, and audit
  // history all keep working), but the active client list, the
  // calendar quick-book picker, and the dashboard birthday surface
  // should not show the test/duplicate rows the practitioner
  // archived. The detail page (/clients/[id]) intentionally does not
  // filter so the practitioner can navigate to a known archived
  // client to un-archive or to view their history.
  //
  // The dedicated archived view in /clients?view=archived uses the
  // sibling helper getArchivedClientsForStudio below.
  return loadStudioClientDirectory(studioId, false);
}

// Archived clients for the studio's "Archived clients" view. Mirrors
// getClientsForStudio but with the filter inverted: returns rows
// where archived_at is non-null, ordered by most-recently-archived
// first so a practitioner who just archived a row by mistake finds
// it at the top of the list without scrolling. This is the only
// surface that intentionally shows archived clients in a list; the
// calendar quick-book picker, dashboard birthday surface, and active
// client list continue to hide them.
export async function getArchivedClientsForStudio(
  studioId: string,
): Promise<DirectoryClient[]> {
  return loadStudioClientDirectory(studioId, true);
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
  // HON-44 (a): every member of the studio INCLUDING deactivated ones, for
  // naming who recorded or performed a historical session. `practitioners`
  // stays active-only because it feeds pickers.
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

// Resolves the human-readable name of who performed a session,
// preferring performed_by_practitioner_id but falling back to the creator.
// Pass the attribution roster (deactivated members included); an id that
// still cannot be resolved reads "Unknown author" rather than disappearing.
export function sessionPerformerName(
  session: Pick<Session, "performed_by_practitioner_id" | "practitioner_id">,
  roster: ReadonlyArray<AttributionPractitioner>,
): string | null {
  return attributedName(session.performed_by_practitioner_id ?? session.practitioner_id, roster);
}

// The session's ORIGINAL author (its creator), named only when someone else
// is recorded as the performer; otherwise the performer line already says it.
export function sessionRecordedByName(
  session: Pick<Session, "performed_by_practitioner_id" | "practitioner_id">,
  roster: ReadonlyArray<AttributionPractitioner>,
): string | null {
  const performer = session.performed_by_practitioner_id;
  if (!performer || performer === session.practitioner_id) return null;
  return attributedName(session.practitioner_id, roster);
}

// ONE roster read serves both lists, so the profile's per-tab query budget
// (tests/db/client-profile-tab-queries.db.test.ts) is unchanged. Members read
// their whole studio roster under RLS (0001 "practitioners: members read"),
// deactivated rows included; the active list is filtered from it here, in the
// same display_name order getPractitionersForStudio returns.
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

// Migration 0114: a voided pass (deleted_at set) stays in the DB but must never
// appear in an active view. Every loader that embeds entries strips soft-deleted
// rows through this helper so downstream consumers (charting, Last Visit,
// Treatment Intelligence, before-today, exports) only ever see active passes.
function stripDeletedEntries(session: SessionWithEntries): SessionWithEntries {
  return {
    ...session,
    electrolysis_entries: (session.electrolysis_entries ?? []).filter(
      (e) => !e.deleted_at,
    ),
    laser_entries: (session.laser_entries ?? []).filter((e) => !e.deleted_at),
  };
}

export async function getClientById(
  studioId: string,
  clientId: string,
  // Default is the SAFE direction (RBAC G-1): no client pricing row and no
  // `price_paid_cents` is fetched unless the caller passes `{ includePrices: true }`,
  // which only an owner's request may do. Five pages call this loader and four of
  // them never needed a price; the default used to be true, so each of them fetched
  // spend for a practitioner.
  options: ProfileReadOptions = {},
): Promise<ClientCheatSheet | null> {
  const includePrices = options.includePrices === true;
  const supabase = await createClient();

  const { data: client, error: clientErr } = await supabase
    .from("clients")
    .select("*")
    .eq("studio_id", studioId)
    .eq("id", clientId)
    .maybeSingle();

  if (clientErr) throw new Error(`Failed to load client: ${dbErrorCode(clientErr)}`);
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
    client: client as Client,
    pricing: (pricingRes.data ?? []) as ClientPricing[],
    sessions: ((sessionsRes.data ?? []) as unknown as SessionWithEntries[]).map(
      stripDeletedEntries,
    ),
    practitioners,
    attributionRoster,
  };
}

// Past confirmed appointments for the client's Sessions tab. Returns
// rows where starts_at < now AND status = 'confirmed' (i.e. the
// appointment happened or was supposed to happen and was not
// cancelled). The page interleaves these with charted sessions to
// surface visits the practitioner has not yet charted.
//
// Dedup, in order of preference (PR #156, migration 0068):
//
//   1. EXPLICIT LINK. If any session for this client has
//      `appointment_id = a.id`, the appointment is charted and is
//      excluded. This is exact, robust to same-day visits and
//      reschedules, and replaces guessing.
//
//   2. HEURISTIC FALLBACK. For appointments NOT covered by the
//      explicit link, fall back to the +/-2 hour starts_at proximity
//      window against sessions where `appointment_id IS NULL`. These
//      are legacy sessions (pre-0068) and client-scoped sessions
//      that did not run through the appointment-context create
//      flow. The fallback intentionally consults only the unlinked
//      sessions so a linked session does not get counted twice (once
//      explicitly + once via proximity to its own appointment).
//
//   3. The +/-2 hour window is generous because a practitioner who
//      logs the session after the appointment typically does so
//      within minutes; only pathological cases would land outside
//      the window. False negatives (an uncharted visit gets hidden
//      because there happened to be an unrelated unlinked session
//      nearby) are accepted as the lesser harm versus duplicate
//      rows.
//
// no_show appointments are intentionally NOT included: those have
// their own lifecycle handled by no-show-check cron + follow-up.
//
// The function takes the session list as a parameter because the
// caller (the client profile page) already loads the same sessions
// for the timeline render; passing them in avoids a redundant DB
// roundtrip. Each entry carries started_at AND appointment_id so the
// helper can split the explicit set from the heuristic set.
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

  // Split the session list into two buckets so we can prefer the
  // explicit FK lookup and only fall through to the proximity window
  // for legacy / client-scoped rows.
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
    // 1. Explicit link. The appointment has a session pointing at it
    //    via the new appointment_id FK; the practitioner has already
    //    charted this visit.
    if (linkedAppointmentIds.has(a.id)) return false;
    // 2. Heuristic fallback over UNLINKED sessions only. A session
    //    that already has an explicit appointment_id is not consulted
    //    here, so the same visit cannot be counted twice (once via
    //    the explicit set + once via its own +/- 2h window).
    const aMs = new Date(a.starts_at).getTime();
    return !unlinkedSessionStartMs.some(
      (sMs) => Math.abs(sMs - aMs) <= TWO_HOURS_MS,
    );
  });
}

// PR #157. Single appointment timeline read for the client profile.
// Returns the client's appointments across all statuses (confirmed,
// completed, cancelled, no_show) joined with the linked session via
// the PR #156 appointment_id FK. The page groups the result into
// Upcoming / Needs charting / Charted / Cancelled / No-show buckets;
// the query stays a single helper so the page can render the timeline
// from one read.
//
// Linked-session row: at most one per appointment is returned (the
// most recent non-deleted linked session for that appointment id).
// The PR #156 data model does NOT enforce one-to-one and a future
// flow may produce multiple linked sessions per appointment; until
// that ships, surfacing the latest is the correct v1 simplification.
// The client profile's separate session-timeline section below the
// appointments timeline continues to show every session row
// regardless of linkage, so no row is lost to this collapse.
//
// Studio + client scope are enforced at the query layer; the
// underlying tables also carry the studio-membership RLS policies
// from migrations 0001 (sessions) and 0010 (appointments). No
// service-role.
export type ClientAppointmentTimelineRow = {
  id: string;
  starts_at: string;
  ends_at: string;
  status: "confirmed" | "cancelled" | "completed" | "no_show";
  service_id: string | null;
  service_name: string | null;
  service_modality: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  // Postcare send visibility (read-only, existing columns from migration
  // 0043). `postcare_email_sent_at` is the timestamp of the last successful
  // send (never a delivery/receipt confirmation); attempts counts recorded
  // send attempts. Surfaced so a practitioner can see postcare was sent.
  postcare_email_sent_at: string | null;
  postcare_email_send_attempts: number;
  linked_session: {
    id: string;
    started_at: string;
    modality: Modality;
  } | null;
};

// Bound the timeline at 100 rows ordered newest-first. A studio that
// books 2-3 appointments per client per month hits this only after
// roughly 3 years of relationship; older rows can be surfaced via a
// future "Show older" expansion if the operator asks for it.
const CLIENT_APPOINTMENT_TIMELINE_LIMIT = 100;

export async function getAppointmentsForClientProfile(
  studioId: string,
  clientId: string,
): Promise<ClientAppointmentTimelineRow[]> {
  const supabase = await createClient();
  const { data: rawAppts, error: apptErr } = await supabase
    .from("appointments")
    .select(
      "id, starts_at, ends_at, status, service_id, cancelled_at, cancellation_reason, postcare_email_sent_at, postcare_email_send_attempts, service:services(name, modality)",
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

  // Second roundtrip for linked sessions. We could do a single Postgres
  // LEFT JOIN via PostgREST but the resource-name embed would not let
  // us LIMIT the linked session per appointment, and a session can
  // appear in multiple appointment-context flows (rare today, but
  // possible). Two queries + an in-memory map keeps the dedup
  // deterministic: latest session wins per appointment id.
  const apptIds = appts.map((a) => a.id);
  const { data: rawSessions, error: sessErr } = await supabase
    .from("sessions")
    .select("id, started_at, modality, appointment_id")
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
  }>;
  const latestByAppointment = new Map<
    string,
    { id: string; started_at: string; modality: Modality }
  >();
  for (const s of sessions) {
    if (!s.appointment_id) continue;
    if (latestByAppointment.has(s.appointment_id)) continue; // newest wins (order DESC)
    latestByAppointment.set(s.appointment_id, {
      id: s.id,
      started_at: s.started_at,
      modality: s.modality,
    });
  }

  return appts.map((a) => {
    const svc = Array.isArray(a.service) ? (a.service[0] ?? null) : a.service;
    return {
      id: a.id,
      starts_at: a.starts_at,
      ends_at: a.ends_at,
      status: a.status,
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

  // Find the most recent session for this client/modality and pull its latest entry.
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
    // Migration 0114: never suggest defaults from a voided pass.
    const entries = (
      (row as unknown as { [k: string]: (ElectrolysisEntry | LaserEntry)[] })[
        entryTable
      ] ?? []
    ).filter((e) => !e.deleted_at);
    if (entries.length > 0) {
      // Sessions return entries in insertion order; take the latest.
      const sorted = [...entries].sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
      return sorted[0];
    }
  }
  return null;
}

// Counts past laser entries for this client grouped by zone, across all sessions
// (including any in-progress one). Used to auto-suggest the next "Treatment #".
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
      // Migration 0114: a voided pass does not count toward "Treatment #".
      if (e.deleted_at) continue;
      counts[e.zone] = (counts[e.zone] ?? 0) + 1;
    }
  }
  return counts;
}

// Read-only: count of the client's non-deleted LASER sessions that
// started before `beforeIso` (the current session's start). Used only to
// add modality context to the electrolysis session heading
// ("· N laser sessions previously"). Does not touch treatment-time
// calculations: it's a plain session count, separate from TTT.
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

export async function getActiveProbeLots(studioId: string): Promise<ProbeLot[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("probe_lots")
    .select("*")
    .eq("studio_id", studioId)
    .eq("active", true)
    .order("probe_size", { ascending: true });

  if (error) throw new Error(`Failed to load probe lots: ${dbErrorCode(error)}`);
  return (data ?? []) as ProbeLot[];
}

// Returns clients with a session that started today (in the studio's timezone, naive: server time).
export async function getTodayRosterForStudio(studioId: string): Promise<
  Array<{ client: Client; sessions: Session[] }>
> {
  const supabase = await createClient();
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date();
  end.setHours(23, 59, 59, 999);

  const { data, error } = await supabase
    .from("sessions")
    .select("*, client:clients(*)")
    .eq("studio_id", studioId)
    .is("deleted_at", null)
    .gte("started_at", start.toISOString())
    .lte("started_at", end.toISOString())
    .order("started_at", { ascending: true });

  if (error) throw new Error(`Failed to load today's roster: ${dbErrorCode(error)}`);

  const grouped = new Map<string, { client: Client; sessions: Session[] }>();
  for (const row of data ?? []) {
    const { client, ...session } = row as Session & { client: Client };
    if (!client) continue;
    const existing = grouped.get(client.id);
    if (existing) {
      existing.sessions.push(session as Session);
    } else {
      grouped.set(client.id, { client, sessions: [session as Session] });
    }
  }
  return Array.from(grouped.values());
}

// Migration 0019: session block helpers.
// 17.5b.2 will use these to render blocks in the UI. They exist now so the
// query layer is complete and the new shape is reviewable in isolation.

export type SessionBlockWithEntries = SessionBlock & {
  electrolysis_entries: ElectrolysisEntry[];
  // Migration 0128: structured treated areas + per-area laterality. Empty for
  // legacy blocks; the read path (lib/sessions/block-areas.ts) falls back to
  // primary_area + side when this is empty.
  structured_areas: SessionBlockArea[];
};

export type SessionWithBlocks = {
  session: Session;
  blocks: SessionBlockWithEntries[];
  // Entries that somehow don't have a block_id, returned separately so the
  // UI can flag them. Expected to be empty after 0020 backfills and new
  // inserts go through ensureEntryHasBlock().
  orphan_entries: ElectrolysisEntry[];
};

// Returns all non-deleted blocks for a session, ordered by sort_order.
export async function getSessionBlocks(
  sessionId: string,
): Promise<SessionBlock[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("session_blocks")
    .select("*")
    .eq("session_id", sessionId)
    .is("deleted_at", null)
    .order("sort_order", { ascending: true });
  if (error) throw new Error(`Failed to load session blocks: ${dbErrorCode(error)}`);
  return (data ?? []) as SessionBlock[];
}

export async function getSessionBlockById(
  blockId: string,
): Promise<SessionBlock | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("session_blocks")
    .select("*")
    .eq("id", blockId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error(`Failed to load block: ${dbErrorCode(error)}`);
  return (data ?? null) as SessionBlock | null;
}

// Fetches a session plus all its non-deleted blocks and the electrolysis
// entries grouped under each block. Laser entries are out of scope for the
// blocks restructure (blocks model electrolysis treatment-level params).
// Batch loader (migration 0128): the structured areas for a set of already-loaded
// session-block IDs, grouped by block id. ONE bounded, RLS-scoped query, no N+1.
// Used by every list/history/summary/print/export surface so multi-area blocks
// display every treated area + laterality. Studio isolation is enforced by RLS
// (session_block_areas member policy); the caller passes block ids it already
// read under its own studio scope, and rows for other studios are invisible.
/**
 * How many block ids may travel in ONE `.in(...)` filter.
 *
 * PostgREST filters ride in the query string, so an `.in()` over N uuids puts
 * ~39 bytes per id on the GET request line, and the gateway in front of
 * PostgREST refuses a request line over ~8 KiB with **HTTP 414**. Measured
 * against the local stack through this exact function: **205 block ids is the
 * last that succeeds and 206 fails**, surfacing as
 * `Failed to load block areas: URI too long`.
 *
 * That was reachable, not theoretical. This loader is called with one id per
 * live block across a client's whole read window — 200 sessions on the client
 * profile — and blocks-per-session is unbounded, so the id list grows with a
 * client's history until the profile stops opening.
 *
 * 50 is a ~2.1 KB request line, a ~4x margin. The margin is deliberately larger
 * than the arithmetic needs because this query selects `*`: a column added to
 * `session_block_areas` lengthens every request without anyone thinking about
 * this ceiling.
 */
export const SESSION_BLOCK_AREA_ID_CHUNK = 50;

/**
 * How many area rows ONE chunk may return.
 *
 * A SECOND silent defect lived in this function's absence of any `.limit()`:
 * PostgREST applies its own `max_rows` (1000 on this stack) and truncates
 * **with HTTP 200 and no error** — measured, `content-range: 0-999/*`. A
 * truncated area set does not fail, it renders a clinical record that
 * understates which areas were treated.
 *
 * So the limit is explicit and reaching it is treated as a FAILED read rather
 * than a complete one. Sized against real data: production's busiest block
 * holds 6 areas and its busiest studio 273 area rows in total, so a 50-block
 * chunk carries ~300 rows at the observed maximum — a 3x margin under this
 * ceiling, which keeps saturation unreachable in practice while leaving it
 * detectable if that ever stops being true.
 *
 * NOTE: detection assumes the provider's own `max_rows` is not BELOW this
 * number, or the provider would truncate first and return fewer rows than this
 * limit. `tests/db/session-block-areas-chunking.db.test.ts` pins the stack's
 * cap so a change to it fails there rather than here.
 */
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

  // ALL OR NOTHING, by construction. `Promise.all` rejects on the first chunk
  // that fails, so a caller can never receive a map that is missing one chunk's
  // areas while looking complete — which on a procedure record would silently
  // understate which areas were treated. Rejecting is also what this function
  // did before chunking, so no caller's failure handling changes.
  //
  // Parallel, not a serial loop: this loader sits in the client profile's read
  // path and a serial chunk loop would reintroduce the waterfall PERF-02C
  // removed. `Promise.all` subscribes to every chunk immediately, so a second
  // failing chunk cannot become an unhandled rejection.
  const perChunk = await Promise.all(
    chunks.map(async (chunk) => {
      let query = supabase
        .from("session_block_areas")
        .select("*")
        .in("session_block_id", chunk);
      // RLS already scopes to the caller's studio; when the caller already knows
      // its studio id we add an explicit filter as defence-in-depth so a
      // cross-studio block id (should one ever be passed) can never surface a
      // foreign area row. It is applied to EVERY chunk: splitting the id list
      // must change how many requests are made, never what one may see.
      if (studioId) query = query.eq("studio_id", studioId);
      const { data, error } = await query
        .order("display_order", { ascending: true })
        .order("created_at", { ascending: true })
        .limit(SESSION_BLOCK_AREA_ROW_LIMIT);
      if (error) throw new Error(`Failed to load block areas: ${dbErrorCode(error)}`);
      const rows = (data ?? []) as SessionBlockArea[];
      if (rows.length >= SESSION_BLOCK_AREA_ROW_LIMIT) {
        // Complete-result semantics: a response at the ceiling may have been
        // cut, and the areas it dropped are indistinguishable from areas that
        // were never recorded. Refusing is the only truthful answer.
        throw new Error(
          `Failed to load block areas: response reached the ${SESSION_BLOCK_AREA_ROW_LIMIT}-row ceiling for ${chunk.length} blocks, so the area set may be incomplete`,
        );
      }
      return rows;
    }),
  );

  // Grouping order is preserved exactly: every area of a given block comes from
  // ONE chunk's response — a block id sits in exactly one chunk — and that
  // response is ordered by display_order then created_at, so each block's
  // bucket keeps the order it had before chunking.
  for (const rows of perChunk) {
    for (const a of rows) {
      const bucket = out.get(a.session_block_id) ?? [];
      bucket.push(a);
      out.set(a.session_block_id, bucket);
    }
  }
  return out;
}

// Attaches the structured area rows onto a set of already-loaded blocks (each
// carrying its own `id`). Mutates in place so every clinical summary/history/
// print/export surface can render EVERY treated area + laterality via the shared
// resolver, with a single bounded query. Studio-scoped when studioId is given.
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

export async function getSessionWithBlocks(
  sessionId: string,
): Promise<SessionWithBlocks | null> {
  const supabase = await createClient();

  const [sessionRes, blocksRes, entriesRes] = await Promise.all([
    supabase
      .from("sessions")
      .select("*")
      .eq("id", sessionId)
      .is("deleted_at", null)
      .maybeSingle(),
    supabase
      .from("session_blocks")
      .select("*")
      .eq("session_id", sessionId)
      .is("deleted_at", null)
      .order("sort_order", { ascending: true }),
    supabase
      .from("electrolysis_entries")
      .select("*")
      .eq("session_id", sessionId)
      .is("deleted_at", null) // Migration 0114: exclude voided passes.
      .order("created_at", { ascending: true }),
  ]);

  if (sessionRes.error)
    throw new Error(`Failed to load session: ${dbErrorCode(sessionRes.error)}`);
  if (blocksRes.error)
    throw new Error(`Failed to load blocks: ${dbErrorCode(blocksRes.error)}`);
  if (entriesRes.error)
    throw new Error(`Failed to load entries: ${dbErrorCode(entriesRes.error)}`);
  if (!sessionRes.data) return null;

  const session = sessionRes.data as Session;
  const blocks = (blocksRes.data ?? []) as SessionBlock[];
  const entries = (entriesRes.data ?? []) as ElectrolysisEntry[];

  // Migration 0128: structured treated areas for these blocks (RLS-scoped).
  const blockIds = blocks.map((b) => b.id);
  const areasByBlock = new Map<string, SessionBlockArea[]>();
  if (blockIds.length > 0) {
    const areasRes = await supabase
      .from("session_block_areas")
      .select("*")
      .in("session_block_id", blockIds)
      .order("display_order", { ascending: true })
      .order("created_at", { ascending: true });
    if (areasRes.error)
      throw new Error(`Failed to load block areas: ${dbErrorCode(areasRes.error)}`);
    for (const a of (areasRes.data ?? []) as SessionBlockArea[]) {
      const bucket = areasByBlock.get(a.session_block_id) ?? [];
      bucket.push(a);
      areasByBlock.set(a.session_block_id, bucket);
    }
  }

  const byBlock = new Map<string, ElectrolysisEntry[]>();
  const orphan: ElectrolysisEntry[] = [];
  for (const e of entries) {
    if (e.block_id) {
      const bucket = byBlock.get(e.block_id) ?? [];
      bucket.push(e);
      byBlock.set(e.block_id, bucket);
    } else {
      orphan.push(e);
    }
  }

  const blocksWithEntries: SessionBlockWithEntries[] = blocks.map((b) => ({
    ...b,
    electrolysis_entries: byBlock.get(b.id) ?? [],
    structured_areas: areasByBlock.get(b.id) ?? [],
  }));

  return { session, blocks: blocksWithEntries, orphan_entries: orphan };
}

// Block params are the working template (current grouping and defaults for
// new entries in this block). Entry params are the historical snapshot
// (what was actually done at the moment of treatment). They are not
// duplicates pending cleanup; they capture different things.
//
// When rendering a block-grouped view, prefer block params for the GROUPED
// display (block header treatment params line) and entry params for the
// per-entry detail. The "Override" badge fires when entry.mode and
// block.mode differ.
//
// The resolver below is for "best available" rendering when the caller
// hasn't been passed the block context separately. Prefer the explicit
// prop pattern where the parent computes resolved params once and passes
// them down (see session-blocks-view.tsx).
export type TreatmentParams = {
  mode: ElectrolysisMode | null;
  apilus_modality: ApilusModality | null;
  energy_level: number | null;
  minutes_performed: number | null;
  probe_type: ProbeType | null;
  probe_size: string | null;
  machine_frequency: MachineFrequency | null;
};

export function resolveTreatmentParams(
  entry: ElectrolysisEntry,
  block: SessionBlock | null,
): TreatmentParams {
  return {
    mode: block?.mode ?? entry.mode,
    apilus_modality: block?.apilus_modality ?? entry.apilus_modality,
    energy_level: block?.energy_level ?? entry.energy_level,
    minutes_performed: block?.minutes_performed ?? entry.minutes_performed,
    probe_type: block?.probe_type ?? entry.probe_type,
    probe_size: block?.probe_size ?? entry.probe_size,
    machine_frequency: block?.machine_frequency ?? entry.machine_frequency,
  };
}


/**
 * Whether this studio has charted with the existing (legacy) workflow: a
 * treatment area with a legacy mode, or one already saved as that model.
 * Read under the caller's session, so row security decides what is visible;
 * a failed read answers false. Used only to decide whether the one machine
 * selector offers that workflow as a choice.
 */
export async function studioHasLegacyMachineHistory(
  studioId: string,
  legacyProfileId: string,
): Promise<boolean> {
  const supabase = await createClient();
  const { count, error } = await supabase
    .from("session_blocks")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studioId)
    .is("deleted_at", null)
    .or(`mode.not.is.null,machine_profile_id.eq.${legacyProfileId}`);
  if (!error) return (count ?? 0) > 0;
  // THE IDENTITY COLUMN MAY NOT EXIST YET (0301 is migration-first and the
  // order can slip), which fails the whole query. Ask the question the old
  // schema can answer: has this studio ever charted in the existing workflow?
  const legacy = await supabase
    .from("session_blocks")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studioId)
    .is("deleted_at", null)
    .not("mode", "is", null);
  // STILL FAILING: offer the existing workflow rather than hide it. It is
  // the studio's own default, and withholding it is the worse error.
  if (legacy.error) return true;
  return (legacy.count ?? 0) > 0;
}
