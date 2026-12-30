import { randomUUID } from "node:crypto";
import { renderProfile, seedInsuranceTab } from "./helpers/profile-review";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createServerClient } from "@supabase/ssr";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  E2E_SERVICE_ROLE_KEY,
  E2E_SUPABASE_URL,
  E2E_WEB_SERVER_ENV,
} from "@/e2e/helpers/local-env";
import { adminQuery, seedMember, seedSession, seedStudio } from "@/tests/db/helpers/harness";

// ===========================================================================
// PERF2 — what the Client Profile ACTUALLY asks the database, per tab.
//
// This is the proof of record for #612. It replaces a long line of static
// harnesses — source substring checks, AST call walkers, alias/shadow maps,
// binding-purity analysis and a hand-written React renderer — every one of
// which was defeated by how some expression happened to be written, because
// none of them observed the thing the optimization is about.
//
// Here nothing is modelled and nothing is simulated. The REAL page function
// runs against the LOCAL Supabase stack as a REAL signed-in practitioner, and
// every PostgREST request it issues is captured off `fetch`. The assertions are
// on those requests: which tables, how many, in what order, with which
// projection. A read cannot hide from this, however it is spelled, because it
// has to leave the process to reach the database.
//
// WHAT IS AND IS NOT CLAIMED. This proves the SHAPE of the decomposition —
// which reads happen per tab. It does not measure latency. The 584ms p50
// `client-profile.domain` baseline came from production and must be remeasured
// there after merge; nothing here should be read as a speed claim.
// ===========================================================================

// supabase-js requires a global WebSocket at client construction; Node 20 in
// this lane has none and the real Next server does. Profile reads never open a
// realtime channel, so a no-op stub satisfies construction with no dependency
// and no production change. Must be set before any client is built.
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}

const ANON = E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;

// The signed-in session, held as the cookies the app would receive. It is
// written by @supabase/ssr itself rather than hand-rolled, so the format is
// whatever the library actually expects.
const jar = vi.hoisted(() => new Map<string, string>());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));

// The browser half of the App Router, which client components call while the
// returned tree renders. Next supplies these from router context; this process
// has no router mounted, so they are shimmed exactly as `next/headers` is
// above. Only the client hooks are overridden — `notFound()` keeps its real
// implementation, because the unknown-client case below depends on it.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRouter: () => ({
    push: () => {},
    replace: () => {},
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/tab-queries",
  useParams: () => ({}),
  useSelectedLayoutSegment: () => null,
}));

type Captured = { table: string; select: string; url: string };

/**
 * Every PostgREST request this process issues, in order.
 *
 * Installed ONCE and never uninstalled for the lifetime of the suite. An
 * earlier version wrapped each invocation and restored the real fetch in a
 * `finally`, which meant a read the page had detached — an `after()` callback,
 * or a floated helper that awaits `createClient()` first — could reach the
 * database AFTER the page promise resolved and never enter the log, silently
 * satisfying the very boundary this file claims. With capture permanently on,
 * such a read still lands here; it lands in the NEXT window, where it breaks
 * that tab's counts loudly instead of vanishing.
 */
const ALL_REQUESTS: Captured[] = [];

function installCapture(): void {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    if (url.includes("/rest/v1/")) {
      const rel = url.replace(E2E_SUPABASE_URL, "").replace("/rest/v1/", "");
      const [table, query = ""] = rel.split("?");
      const select = decodeURIComponent(
        query.split("&").find((p) => p.startsWith("select="))?.slice("select=".length) ?? "",
      );
      ALL_REQUESTS.push({ table, select, url: rel });
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
}

/** The product's tab vocabulary, read from the ProfileTab contract. */
const ALL_TABS: string[] = (() => {
  const file = path.resolve(__dirname, "../../components/profile-tab.ts");
  const src = readFileSync(file, "utf8");
  const union = src.slice(src.indexOf("export type ProfileTab"));
  const body = union.slice(0, union.indexOf(";"));
  const tabs = [...body.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  if (tabs.length === 0) throw new Error("ProfileTab union not found");
  return tabs;
})();

// The exact tables each tab reads, and how many times. Counts, not a set: the
// two session_blocks reads on Overview are separately gated, and so are the two
// client_intake_forms reads.
const ALWAYS = {
  practitioners: 2, // identity, then the studio's practitioner list
  "rpc/insurance_access": 1, // whether the tab is available, no case details
  clients: 1,
  client_pricing: 1,
  sessions: 1,
  services: 1,
};

// Three stats above every tab: last visit, next appointment and charted sessions.
// Keep the two bounded appointments, both session reads and one area attach
// in the budget. The treatment detail now belongs to Overview.
const STATS = {
  appointments: 2,
  session_blocks: 2,
  session_block_areas: 1,
};

const EXPECTED: Record<string, Record<string, number>> = {
  overview: {
    ...ALWAYS,
    ...STATS,
    // 2 base + 2 for getClinicalNotesSummary attributing the seeded notes to
    // the practitioner who wrote them. With no notes on file that loader
    // returns before its lookup, which is why this used to read 2.
    practitioners: 4,
    client_intake_forms: 2, // latest, and latest submitted-or-reviewed
    // Last visit / Next appointment: two bounded .limit(1) reads (newest completed past appointment,
    // next upcoming). Read-only; the Sessions tab keeps its own full list read.
    appointments: 2,
    client_pinned_notes: 1,
    client_profile_changes: 1,
    "rpc/resolve_approved_studio_sms_sender": 1, // Kappa C8 d5e8c6f0b: readOwnerNoticeSender judges the resolved sender
    "rpc/shared_texting_state": 1, // Kappa 0663: the resolved sender is judged together with the rule of the shared number
    consent_form_templates: 1,
    client_consent_signatures: 1,
    imported_treatment_memories: 1,
    client_clinical_notes: 2,
    session_blocks: 2, // last treatment AND treatment intelligence
    // PERF-02A: ONE attachStructuredAreas call now covers both session_blocks
    // reads. The summary read's block ids were always a strict subset of the
    // intelligence read's, and getSessionBlockAreasByBlockIds de-duplicates ids,
    // so the second call only ever re-fetched rows the first already had.
    session_block_areas: 1,
    // HON-214: the owner's SMS delivery notice. The suite renders as the owner; with no failed text on file the
    // follow-up appointments read is skipped.
    "rpc/owner_delivery_incidents": 1,
  },
  sessions: {
    ...ALWAYS,
    ...STATS,
    // 3 + the second `sessions` request inside getAppointmentsForClientProfile,
    // which resolves the session linked to each appointment. It returns early
    // before that request when the client has no appointments, which is why
    // this used to read 3.
    sessions: 4,
    appointments: 4, // the stats' two bounded reads + the Sessions list + HON-306 booking attribution
    // HON-306 booking attribution: the audit rows, the studio's practitioners and (owner only) its receptionists.
    appointment_audit: 1,
    practitioners: 3,
    studio_receptionists: 1,
    "rpc/appointment_audit_actor_names": 1, // 0519: the staff names stored at the time
    treatment_goals: 1,
    treatment_images: 1,
    payment_charge_attempts: 1,
    appointment_settlements: 1,
    visit_external_payments: 1,
  },
  photos: {
    ...ALWAYS,
    ...STATS,
    treatment_images: 1,
    consent_form_templates: 1,
    sessions: 2, // The shared profile read and the bounded upload chooser.
    session_block_areas: 2, // Shared treatment summary and upload chooser labels.
  },
  // Notes: personal notes and the (shared) pinned notes, plus what the Treatment tab held (Chloe,
  // 6 Dec 2026: one "Notes" tab): plans + consultation / skin-hair notes + budget.
  notes: {
    ...ALWAYS,
    ...STATS,
    // HON-69: the Skin & hair panel shows the self-reported Fitzpatrick estimate from the latest intake.
    client_intake_forms: 1,
    client_personal_notes: 1,
    client_pinned_notes: 1,
    // 2 base + 2 for the note loaders attributing the seeded notes.
    practitioners: 4,
    treatment_plans: 1,
    client_clinical_notes: 4,
    client_budget_context: 1,
  },
  // Messages: portal access, pending tasks (intake + consent + messages), activity.
  messages: {
    ...ALWAYS,
    ...STATS,
    client_portal_magic_links: 1,
    client_portal_sessions: 1,
    client_portal_access_events: 1,
    client_portal_messages: 1,
    client_portal_message_replies: 1,
    client_intake_forms: 1,
    consent_form_templates: 1,
    client_consent_signatures: 1,
  },
  // HON-69: the Health & Forms summary shows the consent status, so Health reads the consent templates and signatures.
  // HON-69 Health tab (approved design): the current intake plus the latest submitted one for Intake history (2 intake
  // reads), and the Consultation and Skin & hair panels from getClinicalNotesSummary (2 notes reads + 2 author lookups).
  health: {
    ...ALWAYS,
    ...STATS,
    client_intake_forms: 2,
    consent_form_templates: 1,
    client_consent_signatures: 1,
    client_clinical_notes: 2,
    practitioners: 4,
  },
  insurance: {
    ...ALWAYS,
    ...STATS,
    "rpc/insurance_visit_facts": 1,
    insurance_settings: 1,
    insurance_payers: 1,
    insurance_cases: 1,
    insurance_authorizations: 1,
    insurance_checks: 1,
    insurance_documents: 1,
    studio_payment_jurisdictions: 1,
  },
  // Billing (owner only): card on file and the card-authorization state.
  billing: {
    ...ALWAYS,
    ...STATS,
    client_payment_methods: 1,
    consent_form_templates: 1,
    client_consent_signatures: 1,
    // HON-90: the card form's publishable key is the key of the platform that owns the studio's account, resolved from the studio's own
    // payment jurisdiction: one read for the card block. HON-69's statement loader below makes the second (counted there).
    // 0402 (Codex P1): the platform that owns the studio's account is RECORDED on its studio_payment_settings row, so resolving the key's platform
    // (resolveStudioPlatform -> readAccountBinding, via studio-publishable-key) reads that table ONCE as well: a studio created before #1821 can be
    // US-stamped with a CA-owned account, and its card form needs the CA key. One bounded read of one studio's rows, Billing only.
    studio_payment_settings: 1,
    // HON-69 Billing metrics and payment history: loadOwnerClientStatement (view=history), the same loader and owner
    // gate as the client statement page. Its reads, counted as that loader makes them:
    appointments: 3,
    clients: 2,
    sessions: 2,
    studio_payment_jurisdictions: 2, // the card block's key read (HON-90, above) + the statement loader's currency read
    // Unified receipts: loadOwnerVisitReceiptLinks puts a Receipt link on each payment-history row. It runs the card and recorded
    // receipt loaders once more for the listed visits (one chunk of up to 100), so each of their three tables is read once more.
    appointment_settlements: 4, // statement, recent recorded receipts (as recorded, and corrected ones by the day received: 0622), and the payment-history receipt links (0501)
    manual_fee_charge_attempts: 1,
    payment_charge_attempts: 5, // three statement reads, one recent card receipt read, and the payment-history receipt links (0501)
    payment_refund_reviews: 1,
    payment_refunds: 1,
    visit_bills: 1,
    visit_external_payments: 3, // statement, recent recorded receipts, and the payment-history receipt links (0501)
  },
};

const TABLE_TABS: Record<string, readonly string[]> = {
  treatment_goals: ["sessions"],
  treatment_plans: ["notes"],
  client_budget_context: ["notes"],
  client_personal_notes: ["notes"],
  client_portal_message_replies: ["messages"],
  client_portal_magic_links: ["messages"],
  client_payment_methods: ["billing"],
  studio_payment_jurisdictions: ["billing", "insurance"],
  "rpc/insurance_visit_facts": ["insurance"],
  insurance_settings: ["insurance"],
  insurance_payers: ["insurance"],
  insurance_cases: ["insurance"],
  insurance_authorizations: ["insurance"],
  insurance_checks: ["insurance"],
  insurance_documents: ["insurance"],
  studio_payment_settings: ["billing"],
  imported_treatment_memories: ["overview"],
  client_profile_changes: ["overview"],
  treatment_images: ["photos", "sessions"],
  appointment_settlements: ["billing", "sessions"],
  manual_fee_charge_attempts: ["billing"],
  payment_charge_attempts: ["billing", "sessions"],
  payment_refund_reviews: ["billing"],
  payment_refunds: ["billing"],
  visit_bills: ["billing"],
  visit_external_payments: ["billing", "sessions"],
};

const SESSION_BLOCK_PROJECTIONS = [
  "id,session_id,sort_order,block_name,primary_area,side,custom_area_detail,mode,apilus_modality,energy_level,minutes_performed,machine_frequency,machine_profile_id,machine_mode_key,studio_machine_id,probe_label,probe_lot_number,tolerance_rating,reaction_type,reaction_notes,caution_for_next_session,caution_note,electrolysis_entries(observation_chips,deleted_at)",
  "id,session_id,primary_area,side,block_name,mode,apilus_modality,energy_level,machine_frequency,machine_profile_id,machine_mode_key,studio_machine_id,probe_label,minutes_performed,tolerance_rating,reaction_type,caution_for_next_session,caution_note,electrolysis_entries(hairs_treated,observation_chips,deleted_at)",
];

let clientId = "";
let studioId = "";
let practitionerId = "";
let sessionId = "";
let sessionBlockId = "";
let appointmentId = "";
let renderPage: (props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) => Promise<unknown>;

/**
 * Run the real page for a tab and return the requests it made.
 *
 * The returned element tree is RENDERED, not discarded. Awaiting the page
 * function alone executes its body but never invokes the components it
 * returns, so a read moved into a child would issue no request here and leave
 * every count below green while the page still paid for it at runtime. Real
 * react-dom/server closes that: whatever the tree does on the way to markup
 * happens inside the window.
 */
async function requestsFor(tab: string, id = clientId): Promise<Captured[]> {
  const from = ALL_REQUESTS.length;
  const el = await renderPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve({ tab }),
  });
  await renderProfile(tab, el);
  await settle();
  return ALL_REQUESTS.slice(from);
}

/** Give anything the page detached a chance to reach fetch before we count. */
async function settle(ms = 50): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const tally = (taken: Captured[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const { table } of taken) counts[table] = (counts[table] ?? 0) + 1;
  return counts;
};

const queryParams = ({ url }: Captured) => new URLSearchParams(url.split("?", 2)[1]);

describe("Client Profile — real per-tab query behaviour", () => {
  let restoreInsurance: (() => Promise<void>) | undefined;
  afterAll(async () => { await restoreInsurance?.(); });

  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
    process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;

    const seed = await seedStudio(`perf2-${randomUUID().slice(0, 6)}`);
    ({ clientId, studioId, practitionerId } = seed);
    restoreInsurance = await seedInsuranceTab(seed);
    // A session with a block, so the gated session_blocks reads are reachable.
    ({ sessionId, blockId: sessionBlockId } = await seedSession(seed));

    // The data-dependent follow-up paths. Several reads below only happen when
    // there is something to follow up on, so an empty client silently pins the
    // SHORT path and lets a change inside the long one pass unnoticed:
    //   * getAppointmentsForClientProfile() returns early, before its second
    //     `sessions` request, when the client has no appointment;
    //   * the clinical-note loaders skip their `practitioners` lookup when
    //     there are no note rows to attribute.
    //   * booking attribution only reads the staff directory when another
    //     staff member created or changed the appointment.
    const colleague = await seedMember(seed, "profile-booking");
    appointmentId = randomUUID();
    await adminQuery(
      `insert into public.appointments
         (id, studio_id, client_id, starts_at, ends_at, duration_minutes,
          buffer_minutes_snapshot, blocked_ends_at, status, created_by_practitioner_id)
       values ($1, $2, $3, now() - interval '7 days', now() - interval '7 days' + interval '60 minutes',
               60, 0, now() - interval '7 days' + interval '60 minutes', 'completed', $4)`,
      [appointmentId, seed.studioId, seed.clientId, colleague.practitionerId],
    );
    await adminQuery("update public.sessions set appointment_id = $2 where id = $1", [
      sessionId,
      appointmentId,
    ]);
    await adminQuery(
      `insert into public.client_clinical_notes (client_id, studio_id, practitioner_id, kind, body)
       values ($1, $2, $3, 'consultation', 'seeded consultation note'),
              ($1, $2, $3, 'skin_hair_analysis', 'seeded skin and hair note')`,
      [seed.clientId, seed.studioId, seed.practitionerId],
    );

    // A REAL local GoTrue user with a password. The DB harness inserts auth
    // rows directly, which GoTrue does not own, so the practitioner is
    // repointed at a user the auth service actually knows about.
    const email = `perf2-${randomUUID().slice(0, 8)}@harness.local`;
    const password = `Pw-${randomUUID()}`;
    const created = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
      method: "POST",
      headers: {
        apikey: E2E_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    if (!created.ok) throw new Error(`local GoTrue createUser failed: ${created.status}`);
    const authUser = (await created.json()) as { id: string };
    await adminQuery(
      "update public.practitioners set user_id = $2, email = $3 where id = $1",
      [seed.practitionerId, authUser.id, email],
    );

    const token = await fetch(`${E2E_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: ANON, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (!token.ok) throw new Error(`local sign-in failed: ${token.status}`);
    const session = (await token.json()) as { access_token: string; refresh_token: string };

    const writer = createServerClient(E2E_SUPABASE_URL, ANON, {
      cookies: {
        getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
        setAll: (list: Array<{ name: string; value: string }>) =>
          list.forEach(({ name, value }) => jar.set(name, value)),
      },
    });
    await writer.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });
    if (jar.size === 0) throw new Error("no auth cookie was written");

    renderPage = (await import("@/app/(app)/clients/[id]/page")).default as typeof renderPage;
    // On for the rest of the suite; see ALL_REQUESTS.
    installCapture();
  }, 60_000);

  it("has an expectation for every tab in the product contract", () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...ALL_TABS].sort());
  });

  for (const tab of Object.keys(EXPECTED)) {
    it(`${tab} reads exactly the tables it needs, exactly as often`, async () => {
      expect(tally(await requestsFor(tab))).toEqual(EXPECTED[tab]);
    }, 30_000);
  }

  it.each([
    { tab: "overview", latest: ["status"], submitted: ["*"] },
    { tab: "messages", latest: ["status"], submitted: [] },
    { tab: "health", latest: ["*"], submitted: ["*"] },
    { tab: "notes", latest: [], submitted: ["*"] },
  ])("keeps the latest and submitted intake reads distinct on $tab", async ({ tab, latest, submitted }) => {
    const reads = (await requestsFor(tab)).filter((read) => read.table === "client_intake_forms");
    const current = reads.filter((read) => !queryParams(read).has("status"));
    const history = reads.filter((read) => queryParams(read).get("status") === "in.(submitted,reviewed)");
    expect(current.map((read) => read.select)).toEqual(latest);
    expect(history.map((read) => read.select)).toEqual(submitted);
    for (const read of reads) {
      const params = queryParams(read);
      expect(params.get("studio_id")).toBe(`eq.${studioId}`);
      expect(params.get("client_id")).toBe(`eq.${clientId}`);
      expect(params.get("deleted_at")).toBe("is.null");
      expect(params.get("order")).toBe("created_at.desc");
      expect(params.get("limit")).toBe("1");
    }
  }, 30_000);

  it("keeps the Photos gallery and upload session chooser scoped and bounded", async () => {
    const reads = await requestsFor("photos");
    const gallery = reads.filter((read) => read.table === "treatment_images");
    const chooser = reads.filter((read) => read.table === "sessions" && read.select.replace(/\s/g, "").startsWith(
      "id,started_at,record_status,session_blocks(",
    ));
    expect(gallery).toHaveLength(1);
    expect(chooser).toHaveLength(1);
    for (const [read, limit] of [[gallery[0], "25"], [chooser[0], "12"]] as const) {
      const params = new URLSearchParams(read.url.split("?")[1]);
      expect(params.get("studio_id")).toBe(`eq.${studioId}`);
      expect(params.get("client_id")).toBe(`eq.${clientId}`);
      expect(params.get("limit")).toBe(limit);
      expect(read.select).not.toMatch(/\*|storage_path|portrait_image_id/);
    }
    expect(new URLSearchParams(gallery[0].url.split("?")[1]).get("deleted_at")).toBe("is.null");
  }, 30_000);

  it("leaves tab-scoped tables untouched on all other tabs", async () => {
    for (const tab of ALL_TABS) {
      const tables = new Set(Object.keys(tally(await requestsFor(tab))));
      for (const [table, allowed] of Object.entries(TABLE_TABS)) {
        if (!allowed.includes(tab)) {
          expect(tables, `${table} was read on ${tab}`).not.toContain(table);
        }
      }
    }
  }, 60_000);

  it("uses scoped photo counts and payment summaries on the Sessions timeline", async () => {
    const reads = await requestsFor("sessions");
    const clientScope = { studio_id: `eq.${studioId}`, client_id: `eq.${clientId}`, session_id: `in.(${sessionId})` };
    const visitScope = { studio_id: `eq.${studioId}`, appointment_id: `in.(${appointmentId})` };
    const summaries = [
      { table: "treatment_images", select: "session_id", filters: { ...clientScope, deleted_at: "is.null" } },
      {
        table: "payment_charge_attempts",
        select: "id,session_id,status,amount_cents,currency,stripe_payment_intent_id,charged_at,refund_status,refund_amount_cents,stripe_refund_status,stripe_refund_id,stripe_charge_refund_event_id",
        filters: { ...clientScope, charge_reason: "eq.session_payment", status: "eq.succeeded" },
      },
      { table: "appointment_settlements", select: "id,appointment_id,method,amount_cents,currency,superseded_at", filters: { ...visitScope, superseded_at: "is.null" } },
      { table: "visit_external_payments", select: "id,appointment_id,method,amount_cents,currency,state", filters: { ...visitScope, state: "eq.confirmed" } },
    ];
    for (const { table, select, filters } of summaries) {
      const matching = reads.filter((read) => read.table === table);
      expect(matching, table).toHaveLength(1);
      const [request] = matching;
      expect(request!.select, table).toBe(select);
      const params = queryParams(request!);
      for (const [field, value] of Object.entries(filters)) expect(params.get(field), `${table}.${field}`).toBe(value);
      if (table === "payment_charge_attempts") expect(params.get("stripe_livemode")).toMatch(/^eq\.(true|false)$/);
    }
  }, 30_000);

  it("scopes the Photos session choices and area labels to this client's history", async () => {
    const reads = await requestsFor("photos");
    const options = reads.filter((read) => read.table === "sessions" && queryParams(read).get("limit") === "12");
    expect(options).toHaveLength(1);
    expect(options[0]!.select).toBe("id,started_at,record_status,session_blocks(id,primary_area,side,custom_area_detail)");
    expect(queryParams(options[0]!).get("studio_id")).toBe(`eq.${studioId}`);
    expect(queryParams(options[0]!).get("client_id")).toBe(`eq.${clientId}`);
    const areas = reads.filter((read) => read.table === "session_block_areas");
    expect(areas).toHaveLength(2);
    for (const read of areas) {
      expect(queryParams(read).get("studio_id")).toBe(`eq.${studioId}`);
      expect(queryParams(read).get("session_block_id")).toBe(`in.(${sessionBlockId})`);
    }
  }, 30_000);

  it("does not fetch timeline payment summaries for a treating practitioner", async () => {
    await adminQuery("update public.practitioners set role = 'practitioner' where id = $1", [practitionerId]);
    try {
      const from = ALL_REQUESTS.length;
      await expect(requestsFor("insurance")).rejects.toThrow("NEXT_REDIRECT");
      await settle();
      const refused = tally(ALL_REQUESTS.slice(from));
      expect(refused["rpc/insurance_access"]).toBe(1);
      expect(Object.keys(refused).filter((table) => TABLE_TABS[table]?.includes("insurance"))).toEqual([]);
      const queries = tally(await requestsFor("sessions"));
      expect(queries.treatment_images).toBe(1);
      for (const table of ["payment_charge_attempts", "appointment_settlements", "visit_external_payments"]) {
        expect(queries[table], table).toBeUndefined();
      }
    } finally {
      await adminQuery("update public.practitioners set role = 'owner' where id = $1", [practitionerId]);
    }
  }, 30_000);

  it("keeps the pending-task inputs on the tabs that render them", async () => {
    // The pending-tasks card moved to Messages (Q3), so Overview no longer reads portal messages.
    // Intake still feeds Overview's own readiness line; Messages reads both for the card.
    // Narrowing a gate below the tab that renders the card would empty it.
    const overview = tally(await requestsFor("overview"));
    expect(overview.client_intake_forms).toBe(2);
    expect(overview.client_portal_messages).toBeUndefined();
    // Health: the current intake plus the latest submitted one for its Intake history panel (HON-69).
    expect(tally(await requestsFor("health")).client_intake_forms).toBe(2);
    expect(tally(await requestsFor("messages")).client_portal_messages).toBe(1);
  }, 30_000);

  it("resolves the client before doing any profile work", async () => {
    const taken = await requestsFor("overview");
    const clientAt = taken.findIndex((r) => r.table === "clients");
    expect(clientAt, "the client was never read").toBeGreaterThanOrEqual(0);
    // Everything gated on the client existing must come after it.
    for (const table of ["client_pinned_notes", "session_blocks", "consent_form_templates"]) {
      const at = taken.findIndex((r) => r.table === table);
      expect(at, `${table} was read before the client was resolved`).toBeGreaterThan(clientAt);
    }
  }, 30_000);

  it("issues no profile query at all when the client does not resolve", async () => {
    // A client id that is not in this studio. The page must stop at the client
    // lookup — observed from real requests, not from where notFound() sits.
    let threw = false;
    const from = ALL_REQUESTS.length;
    try {
      await renderPage({
        params: Promise.resolve({ id: randomUUID() }),
        searchParams: Promise.resolve({ tab: "overview" }),
      });
    } catch {
      threw = true;
    }
    await settle();
    expect(threw, "an unknown client should not render").toBe(true);
    const tables = [...new Set(ALL_REQUESTS.slice(from).map((r) => r.table))].sort();
    expect(tables).toEqual(["clients", "practitioners"]);
    // The per-tab form of this claim — every canonical tab, and an
    // out-of-studio client as well as a nonexistent one — lives in
    // tests/db/client-profile-tab-behaviour.db.test.ts, which renders the real
    // page for each tab. This case stays here because it is what the counts
    // above are measured against.
  }, 30_000);

  it.each(["overview", "billing"])("leaves nothing in flight after %s has resolved", async (tab) => {
    // The counts above are only a boundary if the page has no read that
    // arrives late. Render, let the window settle, then wait a further
    // quarter-second: a detached read would land in this gap.
    await requestsFor(tab);
    const settled = ALL_REQUESTS.length;
    await settle(250);
    expect(
      ALL_REQUESTS.slice(settled).map((r) => r.table),
      "a read reached the database after the page resolved",
    ).toEqual([]);
  }, 30_000);

  it("reads session_blocks exactly twice on every tab, for the stats above the tab row", async () => {
    for (const tab of ALL_TABS) {
      expect(tally(await requestsFor(tab)).session_blocks, `${tab} read session_blocks`).toBe(2);
    }
  }, 60_000);

  it("asks for exactly the pinned session_blocks columns and no others", async () => {
    // Data minimisation, read off the wire. Every previous version of this
    // guard parsed the source and was evaded by an alias, a rebound name, a
    // helper-returned builder, `blocks["select"]` or `Reflect.apply`. None of
    // that matters here: the projection is in the request.
    const projections = (await requestsFor("overview"))
      .filter((r) => r.table === "session_blocks")
      .map((r) => r.select)
      .sort();
    expect(projections).toEqual([...SESSION_BLOCK_PROJECTIONS].sort());
    expect(projections.some((p) => p === "*" || p.includes("*"))).toBe(false);
  }, 30_000);
});
