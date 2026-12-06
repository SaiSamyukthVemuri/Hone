import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createServerClient } from "@supabase/ssr";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  E2E_SERVICE_ROLE_KEY,
  E2E_SUPABASE_URL,
  E2E_WEB_SERVER_ENV,
} from "@/e2e/helpers/local-env";
import { adminQuery, seedSession, seedStudio } from "@/tests/db/helpers/harness";

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}

const ANON = E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const jar = vi.hoisted(() => new Map<string, string>());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));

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

const ALL_TABS: string[] = (() => {
  const file = path.resolve(__dirname, "../../components/profile-tab.ts");
  const src = readFileSync(file, "utf8");
  const union = src.slice(src.indexOf("export type ProfileTab"));
  const body = union.slice(0, union.indexOf(";"));
  const tabs = [...body.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  if (tabs.length === 0) throw new Error("ProfileTab union not found");
  return tabs;
})();

const ALWAYS = {
  practitioners: 2, // identity, then the studio's practitioner list
  clients: 1,
  client_pricing: 1,
  sessions: 1,
  services: 1,
};

const EXPECTED: Record<string, Record<string, number>> = {
  overview: {
    ...ALWAYS,
    practitioners: 4,
    client_intake_forms: 2, // latest, and latest submitted-or-reviewed
    appointments: 2,
    client_pinned_notes: 1,
    consent_form_templates: 1,
    client_consent_signatures: 1,
    imported_treatment_memories: 1,
    client_clinical_notes: 2,
    session_blocks: 2, // last treatment AND treatment intelligence
    session_block_areas: 1,
  },
  sessions: {
    ...ALWAYS,
    sessions: 4,
    appointments: 1,
    treatment_goals: 1,
    session_blocks: 1, // last treatment only
    session_block_areas: 1,
  },
  treatment: {
    ...ALWAYS,
    practitioners: 4,
    treatment_plans: 1,
    client_clinical_notes: 4,
    client_budget_context: 1,
  },
  photos: { ...ALWAYS },
  notes: { ...ALWAYS, client_personal_notes: 1, client_pinned_notes: 1 },
  messages: {
    ...ALWAYS,
    client_portal_magic_links: 1,
    client_portal_sessions: 1,
    client_portal_access_events: 1,
    client_portal_messages: 1,
    client_portal_message_replies: 1,
    client_intake_forms: 1,
    consent_form_templates: 1,
    client_consent_signatures: 1,
  },
  health: { ...ALWAYS, client_intake_forms: 1 },
  billing: {
    ...ALWAYS,
    client_payment_methods: 1,
    consent_form_templates: 1,
    client_consent_signatures: 1,
    studio_payment_jurisdictions: 1,
    studio_payment_settings: 1,
  },
};

const TAB_EXCLUSIVE: Record<string, string> = {
  treatment_goals: "sessions",
  treatment_plans: "treatment",
  client_budget_context: "treatment",
  client_personal_notes: "notes",
  client_portal_message_replies: "messages",
  client_portal_magic_links: "messages",
  client_payment_methods: "billing",
  studio_payment_jurisdictions: "billing",
  studio_payment_settings: "billing",
  imported_treatment_memories: "overview",
};

const SESSION_BLOCK_PROJECTIONS = [
  "id,session_id,sort_order,block_name,primary_area,side,custom_area_detail,mode,apilus_modality,energy_level,minutes_performed,probe_label,probe_lot_number,tolerance_rating,reaction_type,reaction_notes,caution_for_next_session,caution_note,electrolysis_entries(observation_chips,deleted_at)",
  "id,session_id,primary_area,side,block_name,mode,apilus_modality,energy_level,machine_frequency,probe_label,minutes_performed,tolerance_rating,reaction_type,caution_for_next_session,caution_note,electrolysis_entries(hairs_treated,observation_chips,deleted_at)",
];

let clientId = "";
let renderPage: (props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) => Promise<unknown>;

async function requestsFor(tab: string, id = clientId): Promise<Captured[]> {
  const from = ALL_REQUESTS.length;
  const el = await renderPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve({ tab }),
  });
  const { renderToStaticMarkup } = await import("react-dom/server");
  renderToStaticMarkup(el as never);
  await settle();
  return ALL_REQUESTS.slice(from);
}

async function settle(ms = 50): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const tally = (taken: Captured[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const { table } of taken) counts[table] = (counts[table] ?? 0) + 1;
  return counts;
};

describe("Client Profile — real per-tab query behaviour", () => {
  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
    process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;

    const seed = await seedStudio(`perf2-${randomUUID().slice(0, 6)}`);
    clientId = seed.clientId;
    const { sessionId } = await seedSession(seed);

    const appointmentId = randomUUID();
    await adminQuery(
      `insert into public.appointments
         (id, studio_id, client_id, starts_at, ends_at, duration_minutes,
          buffer_minutes_snapshot, blocked_ends_at, status)
       values ($1, $2, $3, now() - interval '7 days', now() - interval '7 days' + interval '60 minutes',
               60, 0, now() - interval '7 days' + interval '60 minutes', 'completed')`,
      [appointmentId, seed.studioId, seed.clientId],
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

  it("leaves every tab-exclusive table untouched on other tabs", async () => {
    for (const tab of ALL_TABS) {
      const tables = new Set(Object.keys(tally(await requestsFor(tab))));
      for (const [table, owner] of Object.entries(TAB_EXCLUSIVE)) {
        if (owner !== tab) {
          expect(tables, `${table} was read on ${tab}`).not.toContain(table);
        }
      }
    }
  }, 60_000);

  it("keeps the pending-task inputs on the tabs that render them", async () => {
    const overview = tally(await requestsFor("overview"));
    expect(overview.client_intake_forms).toBe(2);
    expect(overview.client_portal_messages).toBeUndefined();
    expect(tally(await requestsFor("health")).client_intake_forms).toBe(1);
    expect(tally(await requestsFor("messages")).client_portal_messages).toBe(1);
  }, 30_000);

  it("resolves the client before doing any profile work", async () => {
    const taken = await requestsFor("overview");
    const clientAt = taken.findIndex((r) => r.table === "clients");
    expect(clientAt, "the client was never read").toBeGreaterThanOrEqual(0);
    for (const table of ["client_pinned_notes", "session_blocks", "consent_form_templates"]) {
      const at = taken.findIndex((r) => r.table === table);
      expect(at, `${table} was read before the client was resolved`).toBeGreaterThan(clientAt);
    }
  }, 30_000);

  it("issues no profile query at all when the client does not resolve", async () => {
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

  it("leaves nothing in flight once the page has resolved", async () => {
    await requestsFor("overview");
    const settled = ALL_REQUESTS.length;
    await settle(250);
    expect(
      ALL_REQUESTS.slice(settled).map((r) => r.table),
      "a read reached the database after the page resolved",
    ).toEqual([]);
  }, 30_000);

  it("reads session_blocks only on the tabs that render it", async () => {
    expect(tally(await requestsFor("overview")).session_blocks).toBe(2);
    expect(tally(await requestsFor("sessions")).session_blocks).toBe(1);
    for (const tab of ALL_TABS.filter((t) => t !== "overview" && t !== "sessions")) {
      expect(tally(await requestsFor(tab)).session_blocks, `${tab} read session_blocks`).toBe(
        undefined,
      );
    }
  }, 60_000);

  it("asks for exactly the pinned session_blocks columns and no others", async () => {
    const projections = (await requestsFor("overview"))
      .filter((r) => r.table === "session_blocks")
      .map((r) => r.select)
      .sort();
    expect(projections).toEqual([...SESSION_BLOCK_PROJECTIONS].sort());
    expect(projections.some((p) => p === "*" || p.includes("*"))).toBe(false);
  }, 30_000);
});
