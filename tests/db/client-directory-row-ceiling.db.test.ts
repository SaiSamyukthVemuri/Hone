import type { DirectorySupabase } from "@/lib/clients/directory-read";
import { randomUUID } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { createClient as createSupabaseClient, type Session } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL, E2E_WEB_SERVER_ENV } from "@/e2e/helpers/local-env";
import { readAllLastVisits, readLastVisits, type LastVisitSupabase } from "@/lib/clients/last-visit";
import { matchesClientSearch } from "@/lib/clients/name-search";
import { adminQuery, seedLegacyRecordStatus, seedStudio, type SeededStudio } from "@/tests/db/helpers/harness";
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const ANON = E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const ACTIVE_EXTRA = 1100;
const ARCHIVED = 1050;
const BEYOND_NAME = "Zulu Beyond-Ceiling";
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
  headers: async () => new Headers(),
}));
async function signIn(practitionerId: string, label: string): Promise<Session> {
  const email = `${label}-${randomUUID().slice(0, 8)}@harness.local`;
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
  await adminQuery("update public.practitioners set user_id = $2, email = $3 where id = $1", [
    practitionerId,
    authUser.id,
    email,
  ]);
  const token = await fetch(`${E2E_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!token.ok) throw new Error(`local sign-in failed: ${token.status}`);
  return (await token.json()) as Session;
}
async function cookiesFor(session: Session): Promise<Map<string, string>> {
  const local = new Map<string, string>();
  const writer = createServerClient(E2E_SUPABASE_URL, ANON, {
    cookies: {
      getAll: () => [...local.entries()].map(([name, value]) => ({ name, value })),
      setAll: (list: Array<{ name: string; value: string }>) =>
        list.forEach(({ name, value }) => local.set(name, value)),
    },
  });
  await writer.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
  if (local.size === 0) throw new Error("no auth cookie was written");
  return local;
}
function signedInClient(accessToken: string) {
  return createSupabaseClient(E2E_SUPABASE_URL, ANON, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
async function waitForToken(accessToken: string): Promise<void> {
  const client = signedInClient(accessToken);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const { error } = await client.from("practitioners").select("id").limit(1);
    if (error?.code !== "PGRST303") return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("token never became valid: PostgREST kept reporting PGRST303");
}
let seeded: SeededStudio;
let neighbour: SeededStudio;
let studioId = "";
let activeIds = new Set<string>();
let archivedIds = new Set<string>();
let neighbourIds = new Set<string>();
let accessToken = "";
beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
  seeded = await seedStudio(`dat001-${randomUUID().slice(0, 6)}`);
  studioId = seeded.studioId;
  await adminQuery(
    `insert into public.clients (studio_id, name)
     select $1, 'Ceiling ' || lpad(g::text, 4, '0') from generate_series(1, $2::int) g`,
    [studioId, ACTIVE_EXTRA],
  );
  await adminQuery("insert into public.clients (studio_id, name) values ($1, $2)", [studioId, BEYOND_NAME]);
  await adminQuery(
    `insert into public.clients (studio_id, name, archived_at)
     select $1, 'Archived ' || lpad(g::text, 4, '0'), now() - (g || ' minutes')::interval
       from generate_series(1, $2::int) g`,
    [studioId, ARCHIVED],
  );
  neighbour = await seedStudio(`dat001-n-${randomUUID().slice(0, 6)}`);
  await adminQuery(
    `insert into public.clients (studio_id, name)
     select $1, 'Ceiling neighbour ' || g from generate_series(1, 5) g`,
    [neighbour.studioId],
  );
  const ids = async (sql: string, params: unknown[]) =>
    new Set((await adminQuery(sql, params)).rows.map((r) => r.id as string));
  activeIds = await ids("select id from public.clients where studio_id = $1 and archived_at is null", [studioId]);
  archivedIds = await ids("select id from public.clients where studio_id = $1 and archived_at is not null", [studioId]);
  neighbourIds = await ids("select id from public.clients where studio_id = $1", [neighbour.studioId]);
  const session = await signIn(seeded.practitionerId, "dat001");
  accessToken = session.access_token;
  await waitForToken(accessToken);
  jar.clear();
  for (const [k, v] of await cookiesFor(session)) jar.set(k, v);
}, 180_000);
describe("DAT-001: the client directory past the real row ceiling", () => {
  it("the ceiling is real on this stack: one unranged response stops at 1000", async () => {
    const client = signedInClient(accessToken);
    const { data, error } = await client.from("clients").select("id").eq("studio_id", studioId).is("archived_at", null);
    expect(error).toBeNull();
    expect(activeIds.size).toBeGreaterThan(1000);
    expect(data).toHaveLength(1000);
  });
  it("reads each client's latest visit past both source ceilings under practitioner RLS", async () => {
    const db = signedInClient(accessToken) as unknown as LastVisitSupabase;
    const now = "2026-06-01T00:00:00Z";
    const ids = [...activeIds].slice(0, 26);
    const [sessionWins, appointmentWins, boundary, oldSession, oldAppointment, none] = ids;

    async function sessions(client: string, start: string, count = 1, studio = seeded, deleted = false) {
      return adminQuery(
        `insert into public.sessions (studio_id, practitioner_id, client_id, modality, started_at, deleted_at)
         select $1, $2, $3, 'electrolysis', $4::timestamptz - g * interval '1 hour', $6::timestamptz
           from generate_series(0, $5::int - 1) g returning id`,
        [studio.studioId, studio.practitionerId, client, start, count, deleted ? now : null],
      );
    }
    async function appointments(client: string, start: string, count = 1, studio = seeded, status = "completed") {
      await adminQuery(
        `insert into public.appointments (studio_id, practitioner_id, client_id, starts_at, ends_at,
                                        duration_minutes, status, buffer_minutes_snapshot, blocked_ends_at)
         select $1, $2, $3, t, t + interval '30 minutes', 30, $6, 0, t + interval '30 minutes'
           from generate_series($4::timestamptz - ($5::int - 1) * interval '1 hour',
                                $4::timestamptz, interval '1 hour') t`,
        [studio.studioId, studio.practitionerId, client, start, count, status],
      );
    }
    await sessions(sessionWins, "2026-05-01T10:00:00Z", 1001);
    await appointments(sessionWins, "2026-01-01T10:00:00Z");
    await appointments(appointmentWins, "2026-04-01T10:00:00Z", 1001);
    await sessions(appointmentWins, "2026-02-01T10:00:00Z");
    await sessions(boundary, "2025-06-01T00:00:00Z");
    await sessions(oldSession, "2024-01-01T10:00:00Z");
    await appointments(oldAppointment, "2024-02-01T10:00:00Z");
    await sessions(none, "2026-06-02T00:00:00Z");
    await appointments(none, "2026-06-02T00:00:00Z");
    await appointments(none, "2026-05-15T10:00:00Z", 1, seeded, "no_show");
    await sessions(none, "2026-05-12T10:00:00Z", 1, seeded, true);
    const voided = await sessions(none, "2026-05-11T10:00:00Z");
    await seedLegacyRecordStatus(voided.rows[0].id, "void");
    await sessions(neighbour.clientId, now, 1, neighbour);
    await appointments(neighbour.clientId, now, 1, neighbour);

    const expected = { ok: true, value: new Map([
      [sessionWins, "2026-05-01T10:00:00+00:00"],
      [appointmentWins, "2026-04-01T10:00:00+00:00"],
      [boundary, "2025-06-01T00:00:00+00:00"],
      [oldSession, "2024-01-01T10:00:00+00:00"],
      [oldAppointment, "2024-02-01T10:00:00+00:00"],
    ]) };
    expect(await readLastVisits(db, studioId, ids, now)).toEqual(expected);
    expect(await readAllLastVisits(db, studioId, now)).toEqual(expected);
    expect(await readLastVisits(db, studioId, [sessionWins, neighbour.clientId], now)).toEqual({ ok: false });
    expect(await readLastVisits(db, neighbour.studioId, [neighbour.clientId], now)).toEqual({ ok: false });
  }, 60_000);
  it("the full active list is complete: every active client exactly once, no archived, no other studio", async () => {
    const { getClientsForStudio } = await import("@/lib/supabase/queries");
    const rows = await getClientsForStudio(studioId);
    const got = rows.map((r) => r.id);
    expect(new Set(got).size).toBe(got.length);
    expect(got.length).toBe(activeIds.size);
    expect(new Set(got)).toEqual(activeIds);
    expect(rows.every((r) => r.archived_at === null)).toBe(true);
    expect(got.some((id) => neighbourIds.has(id))).toBe(false);
    expect(rows.at(-1)?.name).toBe(BEYOND_NAME);
  }, 60_000);
  it("the archived split is complete and disjoint from the active list", async () => {
    const { getArchivedClientsForStudio } = await import("@/lib/supabase/queries");
    const rows = await getArchivedClientsForStudio(studioId);
    const got = rows.map((r) => r.id);
    expect(new Set(got).size).toBe(got.length);
    expect(got.length).toBe(ARCHIVED);
    expect(new Set(got)).toEqual(archivedIds);
    expect(got.some((id) => activeIds.has(id))).toBe(false);
    expect(rows[0]?.name).toBe("Archived 0001");
    expect(rows.at(-1)?.name).toBe(`Archived ${String(ARCHIVED).padStart(4, "0")}`);
  }, 60_000);
  it("the /clients typeahead searches the complete list: a client past row 1000 is found", async () => {
    const { getClientsForStudio } = await import("@/lib/supabase/queries");
    const rows = await getClientsForStudio(studioId);
    const index = rows.findIndex((r) => r.name === BEYOND_NAME);
    expect(index).toBeGreaterThanOrEqual(1000);
    const hits = rows.filter((r) => matchesClientSearch(r, "zulu beyond"));
    expect(hits.map((r) => r.name)).toEqual([BEYOND_NAME]);
    expect(rows.filter((r) => matchesClientSearch(r, "ceiling")).length).toBe(ACTIVE_EXTRA + 1);
  }, 60_000);
  it("global search finds the client past row 1000, and never an archived or neighbouring one", async () => {
    const { globalSearchAction } = await import("@/app/(app)/global-search-actions");
    const res = await globalSearchAction("Zulu Beyond");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const clients = res.results.filter((r) => r.type === "client");
    expect(clients.map((r) => r.title)).toEqual([BEYOND_NAME]);
    const archived = await globalSearchAction("Archived 0001");
    expect(archived.ok).toBe(true);
    if (archived.ok) {
      expect(archived.results.some((r) => r.type === "client")).toBe(false);
    }
  }, 60_000);
  it("reads intake past a full timestamp tie, scoped to the studio and the requested clients", async () => {
    const { readCurrentIntake } = await import("@/lib/clients/directory-read");
    const { createClient } = await import("@/lib/supabase/server");
    const db = (await createClient()) as unknown as DirectorySupabase;
    const [first, beyond, extra] = [...activeIds];
    const [neighbour] = [...neighbourIds];
    if (!first || !beyond || !extra || !neighbour) throw new Error("Missing directory fixtures");
    await adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id, status, created_at)
       select $1, $2, 'in_progress', now() - interval '1 hour' from generate_series(1, 1000)`,
      [studioId, first],
    );
    await adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id, status, created_at, submitted_at)
       select studio_id, id, 'submitted', now() - interval '1 day', now() - interval '1 day'
         from public.clients where id = any($1::uuid[])`,
      [[first, beyond, extra, neighbour]],
    );
    await adminQuery(
      `insert into public.client_intake_forms (studio_id, client_id, status, created_at, deleted_at)
       values ($1, $2, 'in_progress', now(), now())`,
      [studioId, beyond],
    );

    const all = await readCurrentIntake(db, studioId);
    expect(all?.get(first)).toBe("in_progress");
    expect(all?.get(beyond)).toBe("submitted");
    expect(all?.get(extra)).toBe("submitted");
    expect(all?.has(neighbour)).toBe(false);

    const visible = await readCurrentIntake(db, studioId, [first, beyond]);
    expect(visible).toEqual(new Map([[first, "in_progress"], [beyond, "submitted"]]));
  }, 60_000);
});
