import { randomUUID } from "node:crypto";
import { PostgrestClient } from "@supabase/postgrest-js";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "../../e2e/helpers/local-env";

const h = vi.hoisted(() => ({ mailed: [] as string[], studioReads: [] as string[] }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () =>
    new PostgrestClient(`${E2E_SUPABASE_URL}/rest/v1`, {
      headers: { apikey: E2E_SERVICE_ROLE_KEY, Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}` },
      fetch: (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/studios")) h.studioReads.push(decodeURIComponent(url.search));
        return fetch(input, init);
      },
    }),
}));
vi.mock("@/lib/waitlist/over-invite-deliver", () => ({
  deliverIssued: async (_studio: string, _issued: unknown, entryId: string) => (h.mailed.push(entryId), "accepted" as const),
}));

import { adminQuery, closePool, seedStudio } from "./helpers/harness";
import { createBatch } from "@/lib/waitlist/over-invite-port";
import { runRounds } from "@/lib/waitlist/over-invite-run";
import { createAdminClient } from "@/lib/supabase/admin-server";

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> => (await adminQuery(text, params)).rows as T[];
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const background = () => runRounds({ budgetMs: 40_000, mode: { mode: "background" } });

async function confirmedBatch(label: string, count: number) {
  const s = await seedStudio(`ol-${label}`);
  await q(`update public.studios set slug = $2, timezone = 'America/Toronto' where id = $1`, [s.studioId, `ol-${label}-${s.studioId.slice(0, 8)}`]);
  await q(`update auth.users set email_confirmed_at = now() where id = $1`, [s.userId]);
  const [svc] = await q<{ id: string }>(
    `insert into public.services (studio_id,name,default_duration_minutes,active,modality) values ($1,'Consultation',30,true,'consultation') returning id`,
    [s.studioId],
  );
  await q(
    `insert into public.studio_availability_default (studio_id, day_of_week, is_open, open_time, close_time) select $1, d, true, '09:00', '17:00' from generate_series(0,6) d`,
    [s.studioId],
  );
  await q(`select * from public.open_new_client_waitlist_admission_round($1,$2,500)`, [s.studioId, s.userId]);
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const [e] = await q<{ entry_id: string }>(`select * from public.create_practitioner_waitlist_entry($1,$2,$3,$4,null,null)`, [
      s.studioId, s.userId, `N ${i}`, `ol-${i}-${s.studioId.slice(0, 8)}@example.com`,
    ]);
    ids.push(e.entry_id);
  }
  const created = await createBatch(createAdminClient() as never, {
    studioId: s.studioId, actorUserId: s.userId, batchKey: randomUUID(), entryIds: ids, serviceId: svc.id,
    startDate: day(1), endDate: day(5), allowedWeekdays: null, ttlHours: 72, fit: 0, shownLiveCount: 0, confirmed: true,
  });
  if (!created.ok || created.result !== "created" || !created.batchId) throw new Error(`batch not created: ${JSON.stringify(created)}`);
  return { studioId: s.studioId, batchId: created.batchId, userId: s.userId, ids };
}
const states = (ids: string[]) =>
  q<{ state: string; reason_class: string | null }>(`select state, reason_class from public.waitlist_invitation_batch_items where entry_id = any($1::uuid[]) order by id`, [ids]);
const block = (studioId: string) => q(`insert into public.studio_blockouts (studio_id, starts_on, ends_on) values ($1,$2,$3)`, [studioId, day(-1), day(7)]);

beforeEach(async () => {
  h.mailed.length = 0;
  h.studioReads.length = 0;
  await q(`update public.waitlist_invitation_batch_items set state='skipped', reason_class='test_cleanup' where state in ('pending','claimed') and invitation_id is null`);
});
afterAll(async () => {
  await closePool();
});

describe("the live send-time opening read, as the real service role", () => {
  it("judges each studio by its own openings: the closed studio's items are skipped, the open studio's are sent", async () => {
    const closed = await confirmedBatch("closed", 2);
    const open = await confirmedBatch("open", 2);
    await block(closed.studioId);
    expect(await background()).toMatchObject({ sent: 2, skipped: 2, failed: 0 });
    expect([...h.mailed].sort()).toEqual([...open.ids].sort());
    expect(await states(closed.ids)).toEqual(Array(2).fill({ state: "skipped", reason_class: "opening_filled" }));
    const own = h.studioReads.filter((s) => s.includes("select=slug,timezone,buffer_minutes"));
    expect(own).toHaveLength(2);
    expect(own.every((s) => s.includes(`id=eq.${closed.studioId}`) || s.includes(`id=eq.${open.studioId}`))).toBe(true);
  });

  it("the owner's confirm-time round reads no opening and still sends when the week is full", async () => {
    const f = await confirmedBatch("confirm", 2);
    await block(f.studioId);
    const r = await runRounds({ budgetMs: 40_000, mode: { mode: "scoped", studioId: f.studioId, batchId: f.batchId, actorUserId: f.userId } });
    expect(r).toMatchObject({ sent: 2, skipped: 0 });
    expect(h.studioReads).toEqual([]);
  });

  it("a studio whose opening cannot be judged is never sent: its item waits for the lease, is tried again, and ends when the window is over", async () => {
    const f = await confirmedBatch("nozone", 1);
    await q(`update public.studios set timezone = null where id = $1`, [f.studioId]);
    const endLease = () => q(`update public.waitlist_invitation_batch_items set claimed_at = now() - interval '5 minutes' where entry_id = any($1::uuid[])`, [f.ids]);
    expect(await background()).toMatchObject({ claimed: 1, sent: 0, failed: 1 });
    expect(await states(f.ids)).toEqual([{ state: "claimed", reason_class: null }]);
    expect(await background()).toMatchObject({ claimed: 0 });
    await endLease();
    expect(await background()).toMatchObject({ claimed: 1, sent: 0, failed: 1 });
    await endLease();
    await q(`update public.waitlist_invitation_batches set start_date = $2, end_date = $3 where id = $1`, [f.batchId, day(-10), day(-3)]);
    expect(await background()).toMatchObject({ claimed: 1, sent: 0, skipped: 1 });
    expect(await states(f.ids)).toEqual([{ state: "skipped", reason_class: "opening_expired" }]);
    expect(h.mailed).toEqual([]);
  });
});
