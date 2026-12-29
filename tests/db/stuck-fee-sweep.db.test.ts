import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { pairBarrier } from "@/tests/helpers/replay";
import { adminQuery, closePool, seedStudio } from "./helpers/harness";
import { STUCK_FEE_EVENT, sweepStuckFeeAttempts } from "@/lib/billing/stuck-fee-sweep";

const { admin, notify } = vi.hoisted(() => ({ admin: vi.fn(), notify: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: admin }));
vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: notify }));
afterAll(async () => { await closePool(); });

it("preserves the tail of a moving fee queue and claims each operator alert once across overlapping PostgREST sweeps", async () => {
  expect(new URL(E2E_SUPABASE_URL).hostname).toBe("127.0.0.1");
  const studio = await seedStudio("stuck-fee");
  const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
  for (const [i, id] of ids.entries()) {
    const appointment = randomUUID();
    await adminQuery(
      `insert into public.appointments
         (id, studio_id, client_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at)
       values ($1, $2, $3, $4, $5, 60, 0, $5)`,
      [appointment, studio.studioId, studio.clientId, `2031-02-0${i + 1}T10:00:00Z`, `2031-02-0${i + 1}T11:00:00Z`],
    );
    await adminQuery(
      `insert into public.payment_charge_attempts
         (id, studio_id, client_id, appointment_id, charge_reason, created_by_practitioner_id,
          amount_cents, status, stripe_livemode, updated_at)
       values ($1, $2, $3, $4, $5, $6, 3000, 'pending_stripe', false, '2026-01-03T07:00:00.123456Z')`,
      [id, studio.studioId, studio.clientId, appointment, i === 1 ? "late_cancellation_fee" : "no_show_fee", studio.practitionerId],
    );
  }
  const now = new Date("2026-01-03T08:30:00Z");
  const before = await adminQuery("select * from public.payment_charge_attempts where studio_id = $1 order by id", [studio.studioId]);
  const sync = pairBarrier();
  const inserts: number[] = [];
  function client(race: boolean) {
    let page = 0;
    return createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/rest/v1/payment_charge_attempts") {
          expect(init?.method).toBe("GET");
          url.searchParams.set("studio_id", `eq.${studio.studioId}`);
          // Restrict the warm-up to one already-alerted attempt. During the race,
          // simulate that attempt leaving the result after each reader's first page.
          if (!race) url.searchParams.set("id", `eq.${ids[0]}`);
          else if (page++ > 0) url.searchParams.set("id", `neq.${ids[0]}`);
          url.searchParams.set("limit", "2");
          return fetch(url, init);
        }
        expect(url.pathname).toBe("/rest/v1/ops_alerts");
        const response = await fetch(url, init);
        // Both readers must finish looking up existing alerts before either writes.
        if (race && init?.method === "GET") await sync();
        if (race && init?.method === "POST") inserts.push(response.status);
        return response;
      } },
    });
  }

  const warm = client(false);
  admin.mockReturnValue(warm);
  expect(await sweepStuckFeeAttempts({ admin: warm, now })).toMatchObject({ scanned: 1, alerted: 1, alert_failed: 0 });
  notify.mockClear();
  admin.mockReturnValue(client(true));
  const results = await Promise.all([client(true), client(true)].map((db) => sweepStuckFeeAttempts({ admin: db, now })));
  for (const result of results) {
    expect(result).toMatchObject({ scanned: 3, read_failed: false, alert_failed: 0, truncated: false });
  }
  expect(results[0].alerted + results[1].alerted).toBe(2);
  expect(results[0].already_alerted + results[1].already_alerted).toBe(4);
  expect(inserts.sort()).toEqual([201, 201, 409, 409]);
  expect(notify).toHaveBeenCalledTimes(2);
  const alerts = await adminQuery(
    `select safe_details->>'attempt_id' as attempt, studio_id, client_id, manual_fee_attempt_id
       from public.ops_alerts where event = $1 and safe_details->>'attempt_id' = any($2::text[]) order by attempt`,
    [STUCK_FEE_EVENT, ids],
  );
  expect(alerts.rows).toEqual(ids.map((attempt) => ({ attempt, studio_id: null, client_id: null, manual_fee_attempt_id: null })));
  const after = await adminQuery("select * from public.payment_charge_attempts where studio_id = $1 order by id", [studio.studioId]);
  expect(after.rows).toEqual(before.rows);
});
