import { randomUUID } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  E2E_SERVICE_ROLE_KEY,
  E2E_SUPABASE_URL,
  E2E_WEB_SERVER_ENV,
} from "@/e2e/helpers/local-env";
import { addDays, todayInTz, utcInstantFromLocal } from "@/lib/booking/tz";
import { getOwnerCapacityBriefing } from "@/lib/dashboard/owner-capacity";
import type { Studio } from "@/lib/types/database";
import { adminQuery, seedMember, seedStudio } from "@/tests/db/helpers/harness";

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}

const ANON = E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const TZ = "America/Toronto";
const BUFFER_MINUTES = 15;

const jar = vi.hoisted(() => new Map<string, string>());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));

const ALL_REQUESTS: string[] = [];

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
      ALL_REQUESTS.push(
        url.replace(E2E_SUPABASE_URL, "").replace("/rest/v1/", "").split("?")[0],
      );
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
}

const at = (dateStr: string, hhmm: string) => utcInstantFromLocal(dateStr, hhmm, TZ);

async function newClient(studioId: string, name: string, archived = false): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.clients (id, studio_id, name, archived_at)
     values ($1, $2, $3, case when $4 then now() else null end)`,
    [id, studioId, name, archived],
  );
  return id;
}

async function newService(
  studioId: string,
  name: string,
  modality: string | null,
): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.services
       (id, studio_id, name, modality, default_duration_minutes, active)
     values ($1, $2, $3, $4, 60, true)`,
    [id, studioId, name, modality],
  );
  return id;
}

async function openPlan(studioId: string, clientId: string): Promise<void> {
  await adminQuery(
    `insert into public.treatment_plans (studio_id, client_id, name, suggested_visit_count, status)
     values ($1, $2, 'Plan', 6, 'active')`,
    [studioId, clientId],
  );
}

async function seedAppointment(opts: {
  studioId: string;
  clientId: string;
  serviceId: string;
  dateStr: string;
  start: string;
  end: string;
  status: "confirmed" | "completed" | "cancelled";
}): Promise<void> {
  const startsAt = at(opts.dateStr, opts.start);
  const endsAt = at(opts.dateStr, opts.end);
  const minutes = Math.round((endsAt.getTime() - startsAt.getTime()) / 60_000);
  await adminQuery(
    `insert into public.appointments
       (studio_id, client_id, service_id, starts_at, ends_at, duration_minutes,
        buffer_minutes_snapshot, blocked_ends_at, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      opts.studioId,
      opts.clientId,
      opts.serviceId,
      startsAt.toISOString(),
      endsAt.toISOString(),
      minutes,
      BUFFER_MINUTES,
      new Date(endsAt.getTime() + BUFFER_MINUTES * 60_000).toISOString(),
      opts.status,
    ],
  );
}

type Session = { access_token: string; refresh_token: string };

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
  await adminQuery(
    "update public.practitioners set user_id = $2, email = $3 where id = $1",
    [practitionerId, authUser.id, email],
  );
  const token = await fetch(`${E2E_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!token.ok) throw new Error(`local sign-in failed: ${token.status}`);
  return (await token.json()) as Session;
}

async function cookiesFor(
  accessToken: string,
  refreshToken: string,
): Promise<Map<string, string>> {
  const local = new Map<string, string>();
  const writer = createServerClient(E2E_SUPABASE_URL, ANON, {
    cookies: {
      getAll: () => [...local.entries()].map(([name, value]) => ({ name, value })),
      setAll: (list: Array<{ name: string; value: string }>) =>
        list.forEach(({ name, value }) => local.set(name, value)),
    },
  });
  await writer.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
  if (local.size === 0) throw new Error("no auth cookie was written");
  return local;
}

async function authedClient(accessToken: string): Promise<SupabaseClient> {
  const client = createSupabaseClient(E2E_SUPABASE_URL, ANON, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const { error } = await client.from("practitioners").select("id").limit(1);
    if (error?.code !== "PGRST303") return client;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("token never became valid: PostgREST kept reporting PGRST303");
}

const todayLocal = todayInTz(TZ);
const SOON = addDays(todayLocal, 9);

let studio: Studio;
let ownerClient: SupabaseClient;
let ownerCookies: Map<string, string>;
let memberCookies: Map<string, string>;
let planlessStudio: Studio;
let planlessClient: SupabaseClient;
let renderPage: () => Promise<unknown>;

async function loadStudio(studioId: string): Promise<Studio> {
  const { rows } = await adminQuery("select * from public.studios where id = $1", [studioId]);
  return rows[0] as Studio;
}

beforeAll(async () => {
  installCapture();
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
  process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;

  const seeded = await seedStudio(`cap-${randomUUID().slice(0, 6)}`);
  await adminQuery("update public.studios set timezone = $2 where id = $1", [
    seeded.studioId,
    TZ,
  ]);
  studio = await loadStudio(seeded.studioId);

  const treatment = await newService(studio.id, "Laser session", "laser");
  const consult = await newService(studio.id, "Consultation", "consultation");

  const booked = await newClient(studio.id, "Booked");
  await openPlan(studio.id, booked);
  await seedAppointment({
    studioId: studio.id,
    clientId: booked,
    serviceId: treatment,
    dateStr: SOON,
    start: "09:00",
    end: "10:00",
    status: "confirmed",
  });
  await seedAppointment({
    studioId: studio.id,
    clientId: booked,
    serviceId: treatment,
    dateStr: addDays(SOON, 7),
    start: "09:00",
    end: "09:30",
    status: "confirmed",
  });

  const quiet = await newClient(studio.id, "Quiet");
  await openPlan(studio.id, quiet);

  const consulting = await newClient(studio.id, "Consulting");
  await openPlan(studio.id, consulting);
  await seedAppointment({
    studioId: studio.id,
    clientId: consulting,
    serviceId: consult,
    dateStr: SOON,
    start: "11:00",
    end: "12:00",
    status: "confirmed",
  });

  const cancelled = await newClient(studio.id, "Cancelled");
  await openPlan(studio.id, cancelled);
  await seedAppointment({
    studioId: studio.id,
    clientId: cancelled,
    serviceId: treatment,
    dateStr: SOON,
    start: "13:00",
    end: "14:00",
    status: "cancelled",
  });

  await newClient(studio.id, "No plan");

  const archived = await newClient(studio.id, "Archived", true);
  await openPlan(studio.id, archived);

  const ownerSession = await signIn(seeded.practitionerId, "cap-owner");
  ownerCookies = await cookiesFor(ownerSession.access_token, ownerSession.refresh_token);
  ownerClient = await authedClient(ownerSession.access_token);

  const member = await seedMember(seeded, "practitioner");
  const memberSession = await signIn(member.practitionerId, "cap-member");
  memberCookies = await cookiesFor(memberSession.access_token, memberSession.refresh_token);

  const planless = await seedStudio(`cap-noplan-${randomUUID().slice(0, 6)}`);
  await adminQuery("update public.studios set timezone = $2 where id = $1", [
    planless.studioId,
    TZ,
  ]);
  planlessStudio = await loadStudio(planless.studioId);
  await newClient(planlessStudio.id, "Someone");
  const planlessSession = await signIn(planless.practitionerId, "cap-noplan");
  planlessClient = await authedClient(planlessSession.access_token);

  renderPage = async () => {
    const mod = await import("@/app/(app)/dashboard/capacity/page");
    return mod.default();
  };
}, 180_000);

describe("owner capacity briefing", () => {
  it("counts client records and active treatment clients as DIFFERENT numbers", async () => {
    const b = await getOwnerCapacityBriefing(studio, ownerClient);
    expect(b.clients.totalRecords).toEqual({ known: true, value: 6 });
    expect(b.clients.activeTreatment).toEqual({ known: true, value: 4 });
  });

  it("puts the client with no TREATMENT booked in the no-future group, and the booked one outside it", async () => {
    const b = await getOwnerCapacityBriefing(studio, ownerClient);
    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual({
      known: true,
      value: 3,
    });
    expect(b.depth).toEqual({
      known: true,
      value: { zero: 3, oneOrMore: 1, twoOrMore: 1, threeOrMore: 0 },
    });
  });

  it("reports the treatment time already committed, buffers excluded", async () => {
    const b = await getOwnerCapacityBriefing(studio, ownerClient);
    expect(b.futureTreatmentMinutes).toEqual({ known: true, value: 90 });
  });

  it("a studio with no treatment plans reports UNKNOWN active clients, not zero", async () => {
    const b = await getOwnerCapacityBriefing(planlessStudio, planlessClient);
    expect(b.clients.totalRecords).toEqual({ known: true, value: 2 });
    expect(b.clients.activeTreatment.known).toBe(false);
    expect(b.clients.activeTreatmentWithoutFutureBooking.known).toBe(false);
    expect(b.depth.known).toBe(false);
  });

  it("names WHO to rebook, against real rows, and the count is that list's length", async () => {
    const b = await getOwnerCapacityBriefing(studio, ownerClient);
    if (!b.rebookingWorklist.known) throw new Error("expected a known worklist");
    const list = b.rebookingWorklist.value;
    const named = list.map((c) => c.name).sort();

    expect(named).toEqual(["Cancelled", "Consulting", "Quiet"]);
    expect(named).not.toContain("Booked");
    expect(named).not.toContain("Archived");
    expect(named).not.toContain("No plan");

    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual({
      known: true,
      value: list.length,
    });
    if (!b.depth.known) throw new Error("unreachable");
    expect(b.depth.value.zero).toBe(list.length);

    for (const c of list) {
      expect(c.clientId).toMatch(/^[0-9a-f-]{36}$/);
      expect(c.name.length).toBeGreaterThan(0);
    }
  });

  it("a studio with no treatment plans has an UNKNOWN worklist, never an empty one", async () => {
    const b = await getOwnerCapacityBriefing(planlessStudio, planlessClient);
    expect(b.rebookingWorklist.known).toBe(false);
  });

  it("states the basis for the active-treatment figure on the briefing itself", async () => {
    const b = await getOwnerCapacityBriefing(studio, ownerClient);
    expect(b.clients.activeTreatmentBasis).toMatch(/open treatment plan/i);
  });

  it("a studio whose ONLY open plans belong to archived clients reports UNKNOWN, not zero", async () => {
    const s = await seedStudio(`cap-arch-${randomUUID().slice(0, 6)}`);
    await adminQuery("update public.studios set timezone = $2 where id = $1", [
      s.studioId,
      TZ,
    ]);
    const gone = await newClient(s.studioId, "Archived only", true);
    await openPlan(s.studioId, gone);
    const st = await loadStudio(s.studioId);
    const session = await signIn(s.practitionerId, "cap-arch");
    const b = await getOwnerCapacityBriefing(st, await authedClient(session.access_token));

    const plans = await adminQuery(
      "select count(*)::int as n from public.treatment_plans where studio_id = $1 and status = 'active'",
      [s.studioId],
    );
    expect(plans.rows[0].n).toBe(1);

    expect(b.clients.activeTreatment.known).toBe(false);
    expect(b.clients.activeTreatmentWithoutFutureBooking.known).toBe(false);
    expect(b.depth.known).toBe(false);
    expect(b.clients.totalRecords).toEqual({ known: true, value: 1 });
  }, 60_000);

  it("a CLOSED plan is not active-treatment evidence — the embedded filter really binds", async () => {
    const s = await seedStudio(`cap-closed-${randomUUID().slice(0, 6)}`);
    await adminQuery("update public.studios set timezone = $2 where id = $1", [
      s.studioId,
      TZ,
    ]);
    const c = await newClient(s.studioId, "Finished a course");
    await adminQuery(
      `insert into public.treatment_plans
         (studio_id, client_id, name, suggested_visit_count, status, closed_at)
       values ($1, $2, 'Done', 6, 'closed', now())`,
      [s.studioId, c],
    );
    const st = await loadStudio(s.studioId);
    const session = await signIn(s.practitionerId, "cap-closed");
    const b = await getOwnerCapacityBriefing(st, await authedClient(session.access_token));

    const plans = await adminQuery(
      "select status from public.treatment_plans where studio_id = $1",
      [s.studioId],
    );
    expect(plans.rows.map((r) => r.status)).toEqual(["closed"]);

    expect(b.clients.activeTreatment.known).toBe(false);
    expect(b.clients.totalRecords).toEqual({ known: true, value: 2 });
  }, 60_000);

  it("a future booking whose SERVICE WAS DELETED degrades the figures it feeds", async () => {
    const s = await seedStudio(`cap-nosvc-${randomUUID().slice(0, 6)}`);
    await adminQuery("update public.studios set timezone = $2 where id = $1", [
      s.studioId,
      TZ,
    ]);
    const c = await newClient(s.studioId, "Has an orphaned booking");
    await openPlan(s.studioId, c);
    const doomed = await newService(s.studioId, "Doomed", "laser");
    await seedAppointment({
      studioId: s.studioId,
      clientId: c,
      serviceId: doomed,
      dateStr: SOON,
      start: "09:00",
      end: "10:00",
      status: "confirmed",
    });
    await adminQuery("delete from public.services where id = $1", [doomed]);

    const orphan = await adminQuery(
      "select service_id from public.appointments where studio_id = $1",
      [s.studioId],
    );
    expect(orphan.rows).toHaveLength(1);
    expect(orphan.rows[0].service_id).toBeNull();

    const st = await loadStudio(s.studioId);
    const session = await signIn(s.practitionerId, "cap-nosvc");
    const b = await getOwnerCapacityBriefing(st, await authedClient(session.access_token));

    expect(b.futureTreatmentMinutes.known).toBe(false);
    expect(b.depth.known).toBe(false);
    expect(b.clients.activeTreatmentWithoutFutureBooking.known).toBe(false);
    expect(b.clients.activeTreatment).toEqual({ known: true, value: 1 });
  }, 60_000);

  it("renders for the owner", async () => {
    jar.clear();
    for (const [k, v] of ownerCookies) jar.set(k, v);
    const { renderToStaticMarkup } = await import("react-dom/server");
    const markup = renderToStaticMarkup((await renderPage()) as never);
    expect(markup).toContain("Practice capacity");
    expect(markup).toContain("No future treatment booked");

    expect(markup).not.toContain("Treatment time on the calendar");
    expect(markup).toContain("Current clients’ upcoming treatment time");
    expect(markup).toMatch(/Current, non-archived clients only/);
    expect(markup).toMatch(/Treatment appointments only/);
    expect(markup).toMatch(/consultations and buffers are excluded/i);
    expect(markup).toMatch(/Treatment time booked/);

    expect(markup).not.toMatch(/nothing\s+(?:booked|on the calendar)/i);
    expect(markup).not.toContain("every future appointment");
    expect(markup).toMatch(/who has no treatment booked/i);
    expect(markup).toMatch(/Counted cumulatively across future treatment appointments only/);
    expect(markup).toMatch(/Consultations do not count/);
    expect(markup).toContain("No treatment booked");
    expect(markup).toContain("1 or more treatments");
    expect(markup).toContain("2 or more treatments");
    expect(markup).toContain("3 or more treatments");

    const b = await getOwnerCapacityBriefing(studio, ownerClient);
    if (!b.rebookingWorklist.known) throw new Error("expected a known worklist");
    expect(markup).toContain("Who to rebook");
    for (const c of b.rebookingWorklist.value) {
      expect(markup).toContain(`/clients/${c.clientId}`);
      expect(markup).toContain(c.name);
    }
    const rendered = markup.split('href="/clients/').length - 1;
    expect(rendered).toBe(b.rebookingWorklist.value.length);
    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual({
      known: true,
      value: rendered,
    });
  }, 30_000);

  it("refuses an ordinary practitioner, and issues NO studio-wide analytics query for them", async () => {
    jar.clear();
    for (const [k, v] of memberCookies) jar.set(k, v);
    const from = ALL_REQUESTS.length;
    const { renderToStaticMarkup } = await import("react-dom/server");
    const markup = renderToStaticMarkup((await renderPage()) as never);
    expect(markup).toContain("Only studio owners");
    expect(markup).not.toContain("No future treatment booked");
    expect([...new Set(ALL_REQUESTS.slice(from))]).toEqual(["practitioners"]);
  }, 30_000);

  it("keeps the exact TOTAL past the real row ceiling, and refuses every id-dependent figure", async () => {
    const big = await seedStudio(`cap-page-${randomUUID().slice(0, 6)}`);
    await adminQuery("update public.studios set timezone = $2 where id = $1", [
      big.studioId,
      TZ,
    ]);
    await adminQuery(
      `insert into public.clients (studio_id, name)
       select $1, 'Paged ' || g from generate_series(1, 1049) g`,
      [big.studioId],
    );
    const last = await adminQuery(
      "select id from public.clients where studio_id = $1 order by id desc limit 1",
      [big.studioId],
    );
    await openPlan(big.studioId, last.rows[0].id as string);
    const bigStudio = await loadStudio(big.studioId);
    const session = await signIn(big.practitionerId, "cap-page");
    const b = await getOwnerCapacityBriefing(
      bigStudio,
      await authedClient(session.access_token),
    );

    expect(b.clients.totalRecords).toEqual({ known: true, value: 1050 });
    expect(b.clients.activeTreatment.known).toBe(false);
    expect(b.clients.activeTreatmentWithoutFutureBooking.known).toBe(false);
    expect(b.depth.known).toBe(false);
  }, 120_000);

  it("a studio that exactly fills one response still gets real figures", async () => {
    const exact = await seedStudio(`cap-exact-${randomUUID().slice(0, 6)}`);
    await adminQuery("update public.studios set timezone = $2 where id = $1", [
      exact.studioId,
      TZ,
    ]);
    await adminQuery(
      `insert into public.clients (studio_id, name)
       select $1, 'Exact ' || g from generate_series(1, 999) g`,
      [exact.studioId],
    );
    const one = await adminQuery(
      "select id from public.clients where studio_id = $1 order by id limit 1",
      [exact.studioId],
    );
    await openPlan(exact.studioId, one.rows[0].id as string);
    const exactStudio = await loadStudio(exact.studioId);
    const session = await signIn(exact.practitionerId, "cap-exact");
    const b = await getOwnerCapacityBriefing(
      exactStudio,
      await authedClient(session.access_token),
    );

    expect(b.clients.totalRecords).toEqual({ known: true, value: 1000 });
    expect(b.clients.activeTreatment).toEqual({ known: true, value: 1 });
    expect(b.clients.activeTreatmentWithoutFutureBooking).toEqual({
      known: true,
      value: 1,
    });
  }, 120_000);

  it("answers the owner in ONE wave of batched reads, with no per-client query", async () => {
    jar.clear();
    for (const [k, v] of ownerCookies) jar.set(k, v);
    const from = ALL_REQUESTS.length;
    const { renderToStaticMarkup } = await import("react-dom/server");
    renderToStaticMarkup((await renderPage()) as never);
    const taken = ALL_REQUESTS.slice(from);
    const tally: Record<string, number> = {};
    for (const table of taken) tally[table] = (tally[table] ?? 0) + 1;

    expect(tally).toEqual({ practitioners: 1, clients: 1 });
    expect(taken).toHaveLength(2);
  }, 30_000);

  it("detects a CLIPPED embedded rowset against the real Data API", async () => {
    const s = await seedStudio(`cap-embed-${randomUUID().slice(0, 6)}`);
    await adminQuery("update public.studios set timezone = $2 where id = $1", [
      s.studioId,
      TZ,
    ]);
    const c = await newClient(s.studioId, "Very busy");
    await openPlan(s.studioId, c);
    const svc = await newService(s.studioId, "Busy svc", "laser");
    await adminQuery(
      `insert into public.appointments
         (studio_id, client_id, service_id, starts_at, ends_at, duration_minutes,
          buffer_minutes_snapshot, blocked_ends_at, status)
       select $1, $2, $3,
              now() + (g * interval '3 hours') + interval '2 days',
              now() + (g * interval '3 hours') + interval '2 days' + interval '30 minutes',
              30, 15,
              now() + (g * interval '3 hours') + interval '2 days' + interval '45 minutes',
              'confirmed'
       from generate_series(1, 1100) g`,
      [s.studioId, c, svc],
    );
    const seeded = await adminQuery(
      "select count(*)::int as n from public.appointments where studio_id = $1",
      [s.studioId],
    );
    expect(seeded.rows[0].n).toBe(1100);

    const st = await loadStudio(s.studioId);
    const session = await signIn(s.practitionerId, "cap-embed");
    const b = await getOwnerCapacityBriefing(st, await authedClient(session.access_token));

    expect(b.clients.totalRecords).toEqual({ known: true, value: 2 });
    expect(b.clients.activeTreatment).toEqual({ known: true, value: 1 });
    expect(b.futureTreatmentMinutes.known).toBe(false);
    expect(b.depth.known).toBe(false);
    expect(b.clients.activeTreatmentWithoutFutureBooking.known).toBe(false);
  }, 180_000);
});
