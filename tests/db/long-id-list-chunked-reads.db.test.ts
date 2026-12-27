import { randomUUID } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  E2E_SERVICE_ROLE_KEY,
  E2E_SUPABASE_URL,
  E2E_WEB_SERVER_ENV,
} from "@/e2e/helpers/local-env";
import { adminQuery, adminTx, seedStudio } from "@/tests/db/helpers/harness";

// ===========================================================================
// Long id lists are read in chunks, completely, studio-scoped on every chunk.
// ===========================================================================
//
// The sibling of session-block-areas-chunking.db.test.ts. Several reads put
// every id into ONE `.in(...)`. PostgREST filters ride in the query string and
// the gateway refuses a request line over ~8 KiB (measured there: 205 uuids
// pass, 206 fail), and several had no row-cap check, so PostgREST's `max_rows`
// (1000) could cut them with HTTP 200 and no error. They now go through
// `readInChunks` (lib/dashboard/in-chunks.ts). Covered here, through the real
// stack:
//
//   1. the client profile's Treatment Intelligence block read
//      (lib/clients/profile-intelligence-blocks.ts), past the 206-id wall;
//   2. a dashboard sibling: the practitioner's own "charted within 24 hours"
//      (lib/dashboard/personal-charting.ts), whose appointment -> session ->
//      block chain carries 210 ids in each of its two chunked reads.
//
// Each asserts a COMPLETE answer, several requests, the caller's studio filter
// on EVERY request, and no second-studio rows.
// ===========================================================================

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

const BLOCKS_PATH = "/rest/v1/session_blocks";
const SESSIONS_PATH = "/rest/v1/sessions";

/** Past the measured 206-id wall, and over two chunk boundaries. */
const PROFILE_SESSIONS = 210;
/** Completed appointments in the charting window: 210 ids per chunked read. */
const WEEK_APPOINTMENTS = 210;
/** Of those, how many are charted LATE (more than 24h after the visit ended). */
const LATE = 10;

let studioA = "";
let studioB = "";
let practitionerA = "";
let profileSessionIds: string[] = [];
let studioBSessionIds: string[] = [];

/** Record every request to `path`; optionally fail the ones containing `failIfContains`. */
function intercept(
  path: string,
  failIfContains: string | null = null,
): { urls: string[]; failed: () => number; restore: () => void } {
  const realFetch = globalThis.fetch;
  const urls: string[] = [];
  let failed = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    if (href.includes(path) && !href.includes(`${path}_`)) {
      urls.push(decodeURIComponent(href));
      if (failIfContains && href.includes(failIfContains)) {
        failed += 1;
        return new Response(
          JSON.stringify({ code: "CHUNK-INJECTED", message: "injected", details: null, hint: null }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        );
      }
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
  return {
    urls,
    failed: () => failed,
    restore: () => void (globalThis.fetch = realFetch),
  };
}

/** `count` sessions for one client, one live block each; ids newest first. */
async function seedSessionsWithBlocks(
  studioId: string,
  clientId: string,
  practitionerId: string,
  count: number,
): Promise<string[]> {
  const rows = await adminQuery(
    `insert into public.sessions (studio_id, client_id, practitioner_id, modality, started_at)
     select $1, $2, $3, 'electrolysis', now() - make_interval(days => g)
       from generate_series(1, $4::int) g
     returning id, started_at`,
    [studioId, clientId, practitionerId, count],
  );
  const ids = (rows.rows as Array<{ id: string; started_at: string }>)
    .sort((a, b) => (a.started_at < b.started_at ? 1 : -1))
    .map((r) => r.id);
  await adminQuery(
    `insert into public.session_blocks (studio_id, session_id, sort_order, primary_area)
     select $1, s, 1, 'Chin' from unnest($2::uuid[]) s`,
    [studioId, ids],
  );
  return ids;
}

describe("long id lists — chunked, complete, studio-scoped", () => {
  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
    process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;

    const a = await seedStudio(`chunk-a-${randomUUID().slice(0, 6)}`);
    const b = await seedStudio(`chunk-b-${randomUUID().slice(0, 6)}`);
    studioA = a.studioId;
    studioB = b.studioId;
    practitionerA = a.practitionerId;

    profileSessionIds = await seedSessionsWithBlocks(
      studioA,
      a.clientId,
      a.practitionerId,
      PROFILE_SESSIONS,
    );
    studioBSessionIds = await seedSessionsWithBlocks(studioB, b.clientId, b.practitionerId, 3);

    // A week of completed appointments for practitioner A, 30 minutes apart and
    // all inside the 7-day window, each with a linked session and one block.
    await adminTx(async (q) => {
      await q(`set local session_replication_role = replica`);
      await q(
        `insert into public.appointments
           (studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status, buffer_minutes_snapshot, blocked_ends_at)
         select $1, $2, $3, ts, ts + interval '25 minutes', 25, 'completed', 0, ts + interval '25 minutes'
           from generate_series(
             date_trunc('minute', now()) - interval '6 days',
             date_trunc('minute', now()) - interval '6 days' + ($4::int - 1) * interval '30 minutes',
             interval '30 minutes') ts`,
        [studioA, a.practitionerId, a.clientId, WEEK_APPOINTMENTS],
      );
    });
    await adminQuery(
      `insert into public.sessions (studio_id, client_id, practitioner_id, modality, appointment_id, started_at)
       select studio_id, client_id, practitioner_id, 'electrolysis', id, starts_at
         from public.appointments
        where studio_id = $1 and practitioner_id = $2 and status = 'completed'`,
      [studioA, a.practitionerId],
    );
    // Charted one hour after the visit ended, except the LATEST `LATE` visits,
    // charted 30 hours after. A dropped chunk would lower the first count.
    await adminQuery(
      `insert into public.session_blocks (studio_id, session_id, sort_order, created_at)
       select s.studio_id, s.id, 1,
              a.ends_at + case when rank() over (order by a.ends_at desc) <= $3 then interval '30 hours' else interval '1 hour' end
         from public.sessions s
         join public.appointments a on a.id = s.appointment_id
        where s.studio_id = $1 and a.practitioner_id = $2`,
      [studioA, a.practitionerId, LATE],
    );

    const email = `chunk-${randomUUID().slice(0, 8)}@harness.local`;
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
      [a.practitionerId, authUser.id, email],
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
  }, 240_000);

  // ------------------------------------------- 1. client profile intelligence
  /** The page's call: its own server client, created AFTER any interceptor. */
  async function readIntel(ids: string[]) {
    const { createClient } = await import("@/lib/supabase/server");
    const { readProfileIntelligenceBlocks } = await import("@/lib/clients/profile-intelligence-blocks");
    return readProfileIntelligenceBlocks<{ id: string; session_id: string }>(
      await createClient(),
      studioA,
      ids,
    );
  }

  it("profile intelligence: 210 sessions plus foreign ids read completely, in >= 3 studio-scoped requests", async () => {
    // ANTI-VACUITY: studio B's sessions really have live blocks.
    const proof = await adminQuery(
      `select count(*)::int n from public.session_blocks
        where studio_id = $1 and session_id = any($2) and deleted_at is null`,
      [studioB, studioBSessionIds],
    );
    expect(proof.rows[0].n).toBe(studioBSessionIds.length);

    const ids = [...profileSessionIds, ...studioBSessionIds];
    expect(ids.length).toBeGreaterThan(206); // past the measured single-request wall
    const seen = intercept(BLOCKS_PATH);
    let out: Awaited<ReturnType<typeof readIntel>>;
    try {
      out = await readIntel(ids);
    } finally {
      seen.restore();
    }
    if (!out.ok) throw new Error("expected a complete read");
    // Complete: one block per studio-A session, every session represented.
    expect(out.rows.length).toBe(PROFILE_SESSIONS);
    expect(new Set(out.rows.map((r) => r.session_id))).toEqual(new Set(profileSessionIds));
    // No studio-B row.
    for (const sid of studioBSessionIds) {
      expect(out.rows.some((r) => r.session_id === sid)).toBe(false);
    }
    // Chunked, and every chunk carries the studio filter.
    expect(seen.urls.length).toBeGreaterThanOrEqual(3);
    for (const url of seen.urls) {
      expect(url).toContain(`studio_id=eq.${studioA}`);
      expect(url).not.toContain(`studio_id=eq.${studioB}`);
    }
  }, 60_000);

  it("profile intelligence: one failed chunk fails the whole read, never a partial history", async () => {
    // A session id in the LAST chunk, so the earlier chunks succeed.
    const gate = intercept(BLOCKS_PATH, profileSessionIds[PROFILE_SESSIONS - 1]);
    let out: Awaited<ReturnType<typeof readIntel>>;
    try {
      out = await readIntel(profileSessionIds);
    } finally {
      gate.restore();
    }
    expect(gate.failed()).toBe(1); // the seam fired on exactly one chunk
    expect(gate.urls.length).toBeGreaterThanOrEqual(3);
    expect(out.ok).toBe(false);
  }, 60_000);

  // -------------------------------------------------- 2. a dashboard sibling
  it("personal charting: 210 completed visits are all counted, through chunked studio-scoped reads", async () => {
    // ANTI-VACUITY: the seed is what the expectation assumes (the block
    // created_at was not rewritten by the database).
    const seeded = await adminQuery(
      `select count(*)::int total,
              count(*) filter (where b.created_at - a.ends_at <= interval '24 hours')::int within_24h
         from public.appointments a
         join public.sessions s on s.appointment_id = a.id
         join public.session_blocks b on b.session_id = s.id
        where a.studio_id = $1 and a.practitioner_id = $2`,
      [studioA, practitionerA],
    );
    expect(seeded.rows[0]).toEqual({ total: WEEK_APPOINTMENTS, within_24h: WEEK_APPOINTMENTS - LATE });

    const sessionsSeen = intercept(SESSIONS_PATH);
    const blocksSeen = intercept(BLOCKS_PATH);
    let out: { completedCount: number; chartedWithin24hCount: number };
    try {
      const { getPersonalChartedWithin24h } = await import("@/lib/dashboard/personal-charting");
      out = await getPersonalChartedWithin24h(studioA, practitionerA, new Date().toISOString());
    } finally {
      blocksSeen.restore();
      sessionsSeen.restore();
    }
    expect(out).toEqual({
      completedCount: WEEK_APPOINTMENTS,
      chartedWithin24hCount: WEEK_APPOINTMENTS - LATE,
    });
    for (const seen of [sessionsSeen, blocksSeen]) {
      expect(seen.urls.length).toBeGreaterThanOrEqual(3);
      for (const url of seen.urls) {
        expect(url).toContain(`studio_id=eq.${studioA}`);
        expect(url).not.toContain(`studio_id=eq.${studioB}`);
      }
    }
  }, 60_000);

  it("a finished visit charted with a laser entry only leaves the missing list and counts within 24 hours", async () => {
    const { getPersonalChartedWithin24h } = await import("@/lib/dashboard/personal-charting");
    const { getMissingRecordsAssistant } = await import("@/lib/dashboard/missing-records-assistant");
    // The newest visit was charted late, with an area. Remove the area: nothing live is left in the chart.
    const visit = (await adminQuery(
      `select a.id, a.ends_at, s.id session_id from public.appointments a join public.sessions s on s.appointment_id = a.id
        where a.studio_id = $1 and a.practitioner_id = $2 order by a.ends_at desc limit 1`,
      [studioA, practitionerA],
    )).rows[0] as { id: string; ends_at: Date; session_id: string };
    const now = new Date().toISOString();
    const read = async () => {
      const missing = await getMissingRecordsAssistant(studioA, now);
      return {
        needsCharting: missing.allItems!.some((i) => i.type === "charting" && i.appointmentId === visit.id),
        within24h: (await getPersonalChartedWithin24h(studioA, practitionerA, now)).chartedWithin24hCount,
      };
    };
    await adminQuery("update public.session_blocks set deleted_at = now() where session_id = $1", [visit.session_id]);
    expect(await read()).toEqual({ needsCharting: true, within24h: WEEK_APPOINTMENTS - LATE });

    await adminQuery(
      "insert into public.laser_entries (session_id, zone, created_at) values ($1, 'Upper lip', $2::timestamptz + interval '1 hour')",
      [visit.session_id, visit.ends_at],
    );
    expect(await read()).toEqual({ needsCharting: false, within24h: WEEK_APPOINTMENTS - LATE + 1 });
  }, 60_000);
});
