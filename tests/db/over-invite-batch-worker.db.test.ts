import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
import { adminQuery, closePool, seedStudio } from "./helpers/harness";
import { admitBatchItem, claimItems, createBatch, previewSelection, replaceInvitation, settleItem, stopBatch } from "@/lib/waitlist/over-invite-port";
import { runBatchChunk, type DeliveryState, type WorkerDeps } from "@/lib/waitlist/over-invite-worker";
import { retryDeliveries } from "@/lib/waitlist/over-invite-retry";
import { runRounds } from "@/lib/waitlist/over-invite-run";
import { checkOpening, type OpeningIo } from "@/lib/waitlist/batch-send-check";
const LIM = { perStudio: 5, total: 5, leaseSeconds: 120 };
const scopedClaim = (batchId: string, actorUserId: string) => claimItems(db, { ...LIM, claim: { mode: "scoped", batchId, actorUserId } });
const bgClaim = () => claimItems(db, { ...LIM, claim: { mode: "background" } });
const q = async <T = any>(text: string, params: unknown[] = []): Promise<T[]> => (await adminQuery(text, params)).rows as T[];
afterAll(async () => {
  await closePool();
});
const db = {
  async rpc(name: string, args: Record<string, unknown>) {
    const vals = Object.values(args);
    try {
      const r = await adminQuery(`select * from public.${name}(${vals.map((_, i) => `$${i + 1}`).join(",")})`, vals as unknown[]);
      const first = r.rows[0] as Record<string, unknown> | undefined;
      const scalar = r.rows.length === 1 && first && Object.keys(first).length === 1 && Object.keys(first)[0] === name;
      const rows = r.rows.map((row: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? ((k === "start_date" || k === "end_date") ? v.toISOString().slice(0, 10) : v.toISOString()) : v])),
      );
      return { data: scalar ? first[name] : rows, error: null };
    } catch (e) {
      return { data: null, error: { code: String((e as { code?: string }).code ?? "unknown") } };
    }
  },
} as never;
async function drainQueue() {
  await q(`update public.waitlist_invitation_batch_items set state='skipped', reason_class='test_cleanup' where state in ('pending','claimed') and invitation_id is null`);
}
async function seed(label: string, o: { openRound?: boolean } = {}) {
  await drainQueue();
  const s = await seedStudio(`ov-${label}`);
  const svc = await q<{ id: string }>(
    `insert into public.services (studio_id,name,default_duration_minutes,active,modality) values ($1,'Consultation',30,true,'consultation') returning id`,
    [s.studioId],
  );
  await q(`update auth.users set email_confirmed_at = now() where id = $1`, [s.userId]);
  if (o.openRound !== false) await q(`select * from public.open_new_client_waitlist_admission_round($1,$2,500)`, [s.studioId, s.userId]);
  return { studioId: s.studioId, userId: s.userId, serviceId: svc[0].id, practitionerId: s.practitionerId };
}
type F = Awaited<ReturnType<typeof seed>>;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
let n = 0;
async function entries(f: F, count: number) {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const e = await q(`select * from public.create_practitioner_waitlist_entry($1,$2,$3,$4,null,null)`, [
      f.studioId,
      f.userId,
      `N ${i}`,
      `ov-${n++}-${f.studioId.slice(0, 8)}@example.com`,
    ]);
    ids.push(e[0].entry_id);
  }
  return ids;
}
const batch = (f: F, ids: string[], o: { key?: string; fit?: number; shown?: number; user?: string } = {}) =>
  createBatch(db, {
    studioId: f.studioId,
    actorUserId: o.user ?? f.userId,
    batchKey: o.key ?? randomUUID(),
    entryIds: ids,
    serviceId: f.serviceId,
    startDate: day(1),
    endDate: day(30),
    allowedWeekdays: null,
    ttlHours: 72,
    fit: o.fit ?? 0,
    shownLiveCount: o.shown ?? 0,
    confirmed: true,
  });
function deps(deliver: (entryId: string) => DeliveryState, log: string[] = []): WorkerDeps {
  return {
    claim: (l, claim) => claimItems(db, { ...l, claim }),
    admit: (item) => admitBatchItem(db, item, null),
    settle: (t, o, r, expected, invitationId) => settleItem(db, t, o, r, expected ?? null, invitationId ?? null),
    deliver: async (_i, entryId) => (log.push(entryId), deliver(entryId)),
    mayStillSend: async () => "sendable" as const,
    sleep: async () => {},
  };
}
async function drain(d: WorkerDeps) {
  const out = [];
  for (let i = 0; i < 60; i++) {
    const r = await runBatchChunk(d, { perStudio: 5, total: 5, leaseSeconds: 120 }, { mode: "background" });
    if (process.env.OV_DEBUG) console.log("CHUNK", JSON.stringify(r));
    if (!r.ok || r.claimed === 0) break;
    out.push(...r.outcomes);
  }
  return out;
}
describe("over-invite worker against the real batch commands", () => {
  // Confirm-time round only: these deps inject "sendable", as that round skips the opening re-check. The background
  // counterpart, with the real check, is "a background run sends 10 beyond a zero estimate while one consultation is bookable".
  it("10 beyond zero capacity are all sent: a confirmed batch is governed by its own confirmation (confirm-time round)", async () => {
    const f = await seed("a");
    const ids = await entries(f, 10);
    expect(await batch(f, ids, { fit: 0 })).toMatchObject({ ok: true, result: "created", quantity: 10 });
    const out = await drain(deps(() => "accepted"));
    expect(out.filter((o) => o.status === "sent")).toHaveLength(10);
  });
  it("60 confirmed are processed in full across rounds, each exactly once", async () => {
    const f = await seed("b");
    const ids = await entries(f, 60);
    await batch(f, ids, { fit: 0 });
    const log: string[] = [];
    const out = await drain(deps(() => "accepted", log));
    expect(out.filter((o) => o.status === "sent")).toHaveLength(60);
    expect(new Set(log).size).toBe(60);
    expect(log).toHaveLength(60);
  });
  it("a duplicate submit (same key and payload) is one batch; the same key with another payload is refused", async () => {
    const f = await seed("c");
    const ids = await entries(f, 3);
    const key = randomUUID();
    expect(await batch(f, ids, { key })).toMatchObject({ result: "created" });
    expect(await batch(f, ids, { key })).toMatchObject({ result: "exists" });
    expect(await batch(f, ids.slice(0, 2), { key })).toMatchObject({ result: "key_reused" });
    expect(await drain(deps(() => "accepted"))).toHaveLength(3);
  });
  it("two workers at once never admit or deliver a recipient twice", async () => {
    const f = await seed("d");
    const ids = await entries(f, 30);
    await batch(f, ids, { fit: 0 });
    const log: string[] = [];
    await Promise.all([drain(deps(() => "accepted", log)), drain(deps(() => "accepted", log))]);
    expect(new Set(log).size).toBe(log.length);
    expect(log).toHaveLength(30);
  });
  it("a refused delivery is retried through replace and never admitted again; the live count is unchanged", async () => {
    const f = await seed("e");
    const ids = await entries(f, 3);
    await batch(f, ids, { fit: 0 });
    const out = await drain(deps((e) => (e === ids[0] ? "refused" : e === ids[1] ? "unknown" : "accepted")));
    const refused = out.find((o) => o.status === "failed" && o.reason === "delivery_refused");
    expect(refused).toBeDefined();
    const retried = await retryDeliveries(
      {
        kind: "refused",
        stillRetryable: async ({ itemId }) => {
          const [row] = await q(`select state, invitation_id from public.waitlist_invitation_batch_items where id=$1`, [itemId]);
          return { state: row.state, invitationId: row.invitation_id };
        },
        replace: (entryId, expectedInvitationId) => replaceInvitation(db, { studioId: f.studioId, actorUserId: f.userId, entryId, expectedInvitationId }),
        deliver: async () => "accepted",
        settle: (t, o, r, expected, invitationId) => settleItem(db, t, o, r, expected ?? null, invitationId ?? null),
        sleep: async () => {},
      },
      [{ entryId: refused!.entryId, itemId: refused!.itemId, studioId: f.studioId }],
    );
    expect(retried[0].status).toBe("sent");
    expect(await q(`select state, reason_class from public.waitlist_invitation_batch_items where id=$1`, [refused!.itemId])).toEqual([{ state: "sent", reason_class: null }]);
    const live = await q(
      `select count(*)::int c from public.new_client_waitlist_invitations where studio_id=$1 and released_at is null and redeemed_at is null`,
      [f.studioId],
    );
    expect(live[0].c).toBe(3);
  });
  it("every retry outcome is recorded by the real commands: sent, refused again and unknown again, from both retry kinds", async () => {
    const f = await seed("rr");
    const ids = await entries(f, 4);
    await batch(f, ids, { fit: 0 });
    const out = await drain(deps((e) => (e === ids[0] || e === ids[1] ? "refused" : "unknown")));
    const item = (entryId: string) => out.find((o) => o.entryId === entryId)!.itemId;
    const retry = (kind: "refused" | "unknown", entryId: string, deliver: DeliveryState) =>
      retryDeliveries(
        {
          kind,
          stillRetryable: async ({ itemId }) => {
            const [row] = await q(`select state, invitation_id from public.waitlist_invitation_batch_items where id=$1`, [itemId]);
            return { state: row.state, invitationId: row.invitation_id };
          },
          replace: (e, expected) => replaceInvitation(db, { studioId: f.studioId, actorUserId: f.userId, entryId: e, expectedInvitationId: expected }),
          deliver: async () => deliver,
          settle: (t, o, r, expected, inv) => settleItem(db, t, o, r, expected ?? null, inv ?? null),
          sleep: async () => {},
        },
        [{ entryId, itemId: item(entryId), studioId: f.studioId }],
      );
    const state = async (entryId: string) => (await q(`select state, reason_class from public.waitlist_invitation_batch_items where id=$1`, [item(entryId)]))[0];
    expect((await retry("refused", ids[0], "accepted"))[0].status).toBe("sent");
    expect(await state(ids[0])).toEqual({ state: "sent", reason_class: null });
    expect((await retry("refused", ids[1], "refused"))[0]).toMatchObject({ status: "failed", reason: "delivery_refused" });
    expect(await state(ids[1])).toEqual({ state: "failed", reason_class: "delivery_refused" });
    expect((await retry("unknown", ids[2], "accepted"))[0].status).toBe("sent");
    expect(await state(ids[2])).toEqual({ state: "sent", reason_class: null });
    expect((await retry("unknown", ids[3], "unknown"))[0]).toMatchObject({ status: "failed", reason: "delivery_unknown" });
    expect(await state(ids[3])).toEqual({ state: "failed", reason_class: "delivery_unknown" });
  });
  it("a studio's owner cannot batch another studio's entries (isolation)", async () => {
    const a = await seed("f1");
    const b = await seed("f2");
    const foreign = await entries(b, 2);
    const r = await batch(a, foreign, { fit: 0 });
    expect(r.ok && r.result).not.toBe("created");
    expect(await q(`select count(*)::int c from public.waitlist_invitation_batch_items where studio_id=$1`, [a.studioId])).toEqual([{ c: 0 }]);
  });
  it("a scoped confirm-time claim leases only its own batch for its owner; a foreign item stays claimable by an unscoped, cron-style call", async () => {
    const a = await seed("n1a");
    const b = await seed("n1b");
    const mine = await batch(a, await entries(a, 3), { fit: 0 });
    const theirs = await batch(b, await entries(b, 3), { fit: 0 });
    const aBatch = (mine as { batchId: string }).batchId;
    const bBatch = (theirs as { batchId: string }).batchId;
    const notOwner = await scopedClaim(aBatch, b.userId);
    expect(notOwner.ok && notOwner.items).toEqual([]);
    const unknown = await scopedClaim("00000000-0000-4000-8000-0000000000ff", a.userId);
    expect(unknown.ok && unknown.items).toEqual([]);
    const scoped = await scopedClaim(aBatch, a.userId);
    expect(scoped.ok && scoped.items.length).toBe(3);
    expect(scoped.ok && scoped.items.every((i) => i.batchId === aBatch && i.studioId === a.studioId)).toBe(true);
    expect(await q(`select state, count(*)::int c from public.waitlist_invitation_batch_items where batch_id=$1 group by 1`, [bBatch])).toEqual([{ state: "pending", c: 3 }]);
    const cron = await bgClaim();
    expect(cron.ok && cron.items.map((i) => i.batchId)).toEqual([bBatch, bBatch, bBatch]);
  });
  describe("a scoped (confirm-time) claim never leases anything of another studio", () => {
    const snapshot = (studioId: string) => q(`select * from public.waitlist_invitation_batch_items where studio_id=$1 order by id`, [studioId]);
    async function twoStudios() {
      const a = await seed("lease-a");
      const b = await seed("lease-b");
      const a1 = (await batch(a, await entries(a, 6), { fit: 0 })) as { batchId: string };
      const a2 = (await batch(a, await entries(a, 6), { fit: 0 })) as { batchId: string };
      const bb = (await batch(b, await entries(b, 4), { fit: 0 })) as { batchId: string };
      return { a, b, a1: a1.batchId, a2: a2.batchId, bb: bb.batchId };
    }
    it("(a) three successive confirm rounds for A leave B's rows byte-equal, and an unscoped cron claim takes B immediately", async () => {
      const { a, b, a1, bb } = await twoStudios();
      const before = await snapshot(b.studioId);
      expect(before).toHaveLength(4);
      for (let n = 0; n < 3; n++) {
        const r = await runBatchChunk(deps(() => "accepted"), LIM, { mode: "scoped", studioId: a.studioId, batchId: a1, actorUserId: a.userId });
        expect(r.ok).toBe(true);
      }
      expect(await snapshot(b.studioId)).toEqual(before);
      expect(before.every((r: any) => r.state === "pending" && r.claimed_at == null)).toBe(true);
      const cron = await claimItems(db, { perStudio: 5, total: 20, leaseSeconds: 120, claim: { mode: "background" } });
      expect(cron.ok && cron.items.filter((i) => i.batchId === bb)).toHaveLength(4);
    });
    it("(b) concurrent scoped claims (A's two batches, a non-owner, an unknown batch) leave B unchanged and claim no A item twice", async () => {
      const { a, b, a1, a2, bb } = await twoStudios();
      const before = await snapshot(b.studioId);
      const results = await Promise.all([
        scopedClaim(a1, a.userId), scopedClaim(a1, a.userId), scopedClaim(a2, a.userId),
        scopedClaim(a1, b.userId), scopedClaim("00000000-0000-4000-8000-0000000000ff", a.userId),
      ]);
      expect(results[3].ok && results[3].items).toEqual([]);
      expect(results[4].ok && results[4].items).toEqual([]);
      const ids = results.flatMap((r) => (r.ok ? r.items.map((i) => i.itemId) : []));
      expect(new Set(ids).size).toBe(ids.length);
      expect(results.flatMap((r) => (r.ok ? r.items : [])).every((i) => i.studioId === a.studioId)).toBe(true);
      expect(await snapshot(b.studioId)).toEqual(before);
      const cron = await claimItems(db, { perStudio: 5, total: 20, leaseSeconds: 120, claim: { mode: "background" } });
      expect(cron.ok && cron.items.filter((i) => i.batchId === bb)).toHaveLength(4);
    });
    it("(c) a batch id with a NULL actor claims nothing at the database, and B is unchanged", async () => {
      const { b, a1 } = await twoStudios();
      const before = await snapshot(b.studioId);
      const rows = await q(`select * from public.claim_waitlist_batch_items(5, 5, 120, $1::uuid, null::uuid)`, [a1]);
      expect(rows).toEqual([]);
      expect(await snapshot(b.studioId)).toEqual(before);
    });
    it("(d) a full confirm-path runRounds through the real port processes A's batch and leaves B unchanged", async () => {
      const { a, b, a1 } = await twoStudios();
      const before = await snapshot(b.studioId);
      const r = await runRounds({ budgetMs: 40_000, mode: { mode: "scoped", studioId: a.studioId, batchId: a1, actorUserId: a.userId }, deps: deps(() => "accepted") });
      expect(r.sent).toBe(6);
      expect(await q(`select state, count(*)::int c from public.waitlist_invitation_batch_items where batch_id=$1 group by 1`, [a1])).toEqual([{ state: "sent", c: 6 }]);
      expect(await snapshot(b.studioId)).toEqual(before);
    });
  });
  it("a late 'sent' for the OLD invitation after a replace is refused (state_changed) and the replacement stays issued; the NEW id settles", async () => {
    const f = await seed("g3");
    const ids = await entries(f, 1);
    await batch(f, ids, { fit: 0 });
    const claimed = await scopedClaim((await q(`select batch_id from public.waitlist_invitation_batch_items where entry_id=$1`, [ids[0]]))[0].batch_id, f.userId);
    expect(claimed.ok && claimed.items.length).toBe(1);
    const item = (claimed as { items: Parameters<typeof admitBatchItem>[1][] }).items[0];
    const admitted = await admitBatchItem(db, item, null);
    expect(admitted.ok && admitted.result).toBe("admitted");
    const oldId = (admitted as { issued: { invitationId: string } }).issued.invitationId;
    const target = { itemId: item.itemId, studioId: item.studioId, entryId: item.entryId };
    const rep = await replaceInvitation(db, { studioId: f.studioId, actorUserId: f.userId, entryId: item.entryId, expectedInvitationId: oldId });
    expect(rep.ok && rep.result).toBe("replaced");
    const newId = (rep as { issued: { invitationId: string } }).issued.invitationId;
    expect(newId).not.toBe(oldId);
    expect(await settleItem(db, target, "sent", null, null, oldId)).toEqual({ ok: true, result: "state_changed" });
    expect(await q(`select state from public.waitlist_invitation_batch_items where id=$1`, [item.itemId])).toEqual([{ state: "issued" }]);
    expect(await settleItem(db, target, "sent", null, null, newId)).toEqual({ ok: true, result: "settled" });
    expect(await q(`select state from public.waitlist_invitation_batch_items where id=$1`, [item.itemId])).toEqual([{ state: "sent" }]);
  });
  it("settle refuses an item named with another studio's id or another entry's id: not_found, and nothing changes", async () => {
    const f = await seed("h1");
    const other = await seed("h2");
    const ids = await entries(f, 2);
    await batch(f, ids, { fit: 0 });
    const claimed = await bgClaim();
    expect(claimed.ok).toBe(true);
    const mine = (claimed as { items: { itemId: string; studioId: string; entryId: string }[] }).items.filter((i) => i.studioId === f.studioId);
    expect(mine).toHaveLength(2);
    const [a, b] = mine;
    const stateOf = async (id: string) => (await q(`select state from public.waitlist_invitation_batch_items where id=$1`, [id]))[0].state;
    const before = await stateOf(a.itemId);
    expect(await settleItem(db, { itemId: a.itemId, studioId: other.studioId, entryId: a.entryId }, "skipped", "test_reason")).toEqual({ ok: true, result: "not_found" });
    expect(await settleItem(db, { itemId: a.itemId, studioId: a.studioId, entryId: b.entryId }, "skipped", "test_reason")).toEqual({ ok: true, result: "not_found" });
    expect(await stateOf(a.itemId)).toBe(before);
    expect(await settleItem(db, a, "skipped", "test_reason")).toEqual({ ok: true, result: "settled" });
    expect(await stateOf(a.itemId)).toBe("skipped");
  });
  it("stop moves the pending items to skipped owner_stopped, nothing more is sent, and a second stop has nothing to stop", async () => {
    const f = await seed("s");
    const ids = await entries(f, 12);
    const b = await batch(f, ids, { fit: 0 });
    expect(b.ok && b.result).toBe("created");
    const batchId = (b as { batchId: string }).batchId;
    const first = await stopBatch(db, { studioId: f.studioId, actorUserId: f.userId, batchId, leaseSeconds: 120 });
    expect(first).toEqual({ ok: true, result: "stopped", cancelled: 12 });
    expect(await drain(deps(() => "accepted"))).toHaveLength(0);
    const states = await q(`select state, reason_class, count(*)::int c from public.waitlist_invitation_batch_items where batch_id=$1 group by 1,2`, [batchId]);
    expect(states).toEqual([{ state: "skipped", reason_class: "owner_stopped", c: 12 }]);
    expect(await stopBatch(db, { studioId: f.studioId, actorUserId: f.userId, batchId, leaseSeconds: 120 })).toMatchObject({ ok: true, result: "nothing_pending" });
  });
  it("an unknown delivery settles to the unknown state; claim never returns it and nothing retries it", async () => {
    const f = await seed("u");
    const ids = await entries(f, 3);
    const b = await batch(f, ids, { fit: 0 });
    const batchId = (b as { batchId: string }).batchId;
    const log: string[] = [];
    await drain(deps((e) => (e === ids[0] ? "unknown" : "accepted"), log));
    const unk = await q(`select entry_id, state, reason_class from public.waitlist_invitation_batch_items where batch_id=$1 and state='unknown'`, [batchId]);
    expect(unk).toEqual([{ entry_id: ids[0], state: "unknown", reason_class: "delivery_unknown" }]);
    const again = await drain(deps(() => "accepted", log));
    expect(again).toHaveLength(0);
    expect(log.filter((e) => e === ids[0])).toHaveLength(1);
  });
  it("preview counts what can be invited, and an entry with no live invitation cannot be replaced", async () => {
    const f = await seed("g");
    const ids = await entries(f, 2);
    expect(await previewSelection(db, { studioId: f.studioId, actorUserId: f.userId, entryIds: ids, startDate: day(1), endDate: day(30), allowedWeekdays: null })).toMatchObject({
      ok: true,
      result: "ok",
      selected: 2,
      admissible: 2,
    });
    await batch(f, ids, { fit: 0 });
    await drain(deps(() => "accepted"));
    const fresh = (await entries(f, 1))[0];
    const r = await replaceInvitation(db, { studioId: f.studioId, actorUserId: f.userId, entryId: fresh, expectedInvitationId: null });
    expect(r.ok && r.result).toBe("no_live_invitation");
  });
});
async function swapInInvitation(f: F, entryId: string, itemId: string, o: { expiresInSeconds?: number; stamp?: "expired_at" | "released_at" | "declined_at" } = {}): Promise<string> {
  expect((await q(`select public.release_new_client_waitlist_entry($1,$2,$3) r`, [f.studioId, entryId, f.userId]))[0].r).toBe("released");
  expect((await q(`select public.requeue_new_client_waitlist_entry($1,$2,$3) r`, [f.studioId, entryId, f.userId]))[0].r).toBe("requeued");
  expect((await q(`select public.claim_new_client_waitlist_entry($1,$2,$3) r`, [f.studioId, entryId, f.userId]))[0].r).toBe("claimed");
  const round = (await q(`select id from public.studio_waitlist_admission_rounds where studio_id=$1 and closed_at is null`, [f.studioId]))[0].id;
  const stampCol = o.stamp ? `, ${o.stamp}` : "";
  const stampVal = o.stamp ? ", now()" : "";
  const inv = await q<{ id: string }>(
    `insert into public.new_client_waitlist_invitations (studio_id, entry_id, token_hash, expires_at, issued_by_practitioner_id, scope_service_id, scope_start_date, scope_end_date, admission_round_id${stampCol})
     values ($1,$2, encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex'), now() + make_interval(secs => $3::int), $4, $5, $6, $7, $8${stampVal}) returning id`,
    [f.studioId, entryId, o.expiresInSeconds ?? 72 * 3600, f.practitionerId, f.serviceId, day(1), day(30), round],
  );
  await q(`update public.new_client_waitlist_entries set status='invited', invited_at=now() where id=$1 and studio_id=$2 and status='claimed'`, [entryId, f.studioId]);
  await q(`update public.waitlist_invitation_batch_items set invitation_id=$1 where id=$2`, [inv[0].id, itemId]);
  return inv[0].id;
}
describe("replace refuses an ended invitation and starts a new attempt", () => {
  async function refusedItem(label: string) {
    const f = await seed(label);
    const ids = await entries(f, 1);
    await batch(f, ids, { fit: 0 });
    const out = await drain(deps(() => "refused"));
    const item = out.find((o) => o.status === "failed" && o.reason === "delivery_refused")!;
    expect(item).toBeDefined();
    return { f, item };
  }
  const row = async (itemId: string) =>
    (await q(`select state, reason_class, invitation_id, attempts, settled_at, issued_at from public.waitlist_invitation_batch_items where id=$1`, [itemId]))[0];
  const invitations = async (entryId: string) => (await q(`select count(*)::int n from public.new_client_waitlist_invitations where entry_id=$1`, [entryId]))[0].n as number;
  it("a replaced failed item starts a new attempt: issued, the old outcome cleared, attempts + 1, the new invitation", async () => {
    const { f, item } = await refusedItem("rpla");
    const before = await row(item.itemId);
    expect(before).toMatchObject({ state: "failed", reason_class: "delivery_refused" });
    const rep = await replaceInvitation(db, { studioId: f.studioId, actorUserId: f.userId, entryId: item.entryId, expectedInvitationId: before.invitation_id });
    expect(rep.ok && rep.result).toBe("replaced");
    const after = await row(item.itemId);
    expect(after).toMatchObject({ state: "issued", reason_class: null, settled_at: null, attempts: before.attempts + 1 });
    expect(after.invitation_id).not.toBe(before.invitation_id);
    expect(new Date(after.issued_at).getTime()).toBeGreaterThan(new Date(before.issued_at).getTime());
    const settled = await settleItem(db, { itemId: item.itemId, studioId: f.studioId, entryId: item.entryId }, "unknown", "delivery_unknown", null, after.invitation_id);
    expect(settled.ok && settled.result).toBe("settled");
    expect(await row(item.itemId)).toMatchObject({ state: "unknown", reason_class: "delivery_unknown" });
  });
  it("an invitation whose time has run out is refused as invitation_expired: nothing is replaced and the item is untouched", async () => {
    const { f, item } = await refusedItem("rplb");
    const inv = await swapInInvitation(f, item.entryId, item.itemId, { expiresInSeconds: 1 });
    const before = await row(item.itemId);
    const count = await invitations(item.entryId);
    // Wait on the DATABASE clock until this invitation's own expiry has passed,
    // instead of a fixed 3s past a 2s window. The append-only guard forbids
    // backdating expires_at, so real time has to pass; this waits only as long
    // as it must.
    await q(`select pg_sleep(greatest(0, extract(epoch from (expires_at - clock_timestamp())) + 0.05)) from public.new_client_waitlist_invitations where id=$1`, [inv]);
    expect((await q(`select clock_timestamp() > expires_at as past from public.new_client_waitlist_invitations where id=$1`, [inv]))[0].past, "the invitation's time has not run out yet").toBe(true);
    const rep = await replaceInvitation(db, { studioId: f.studioId, actorUserId: f.userId, entryId: item.entryId, expectedInvitationId: inv });
    expect(rep.ok && rep.result).toBe("invitation_expired");
    expect(await row(item.itemId)).toMatchObject({ state: "failed", reason_class: "delivery_refused", invitation_id: inv, attempts: before.attempts });
    expect(await invitations(item.entryId)).toBe(count);
    expect((await q(`select status from public.new_client_waitlist_entries where id=$1`, [item.entryId]))[0].status).toBe("invited");
  }, 30_000);
  for (const stamp of ["expired_at", "released_at", "declined_at"] as const) {
    it(`an invitation carrying ${stamp} while the person is still invited is refused as invitation_ended: nothing is replaced`, async () => {
      const { f, item } = await refusedItem(`rpl-${stamp.slice(0, 3)}`);
      const inv = await swapInInvitation(f, item.entryId, item.itemId, { stamp });
      const before = await row(item.itemId);
      const count = await invitations(item.entryId);
      const rep = await replaceInvitation(db, { studioId: f.studioId, actorUserId: f.userId, entryId: item.entryId, expectedInvitationId: inv });
      expect(rep.ok && rep.result).toBe("invitation_ended");
      expect(await row(item.itemId)).toMatchObject({ state: "failed", invitation_id: inv, attempts: before.attempts });
      expect(await invitations(item.entryId)).toBe(count);
    });
  }
  it("a REAL release of the person ends the invitation through the command: replace then answers no_live_invitation and changes nothing", async () => {
    const { f, item } = await refusedItem("rplr");
    const before = await row(item.itemId);
    expect((await q(`select public.release_new_client_waitlist_entry($1,$2,$3) r`, [f.studioId, item.entryId, f.userId]))[0].r).toBe("released");
    const rep = await replaceInvitation(db, { studioId: f.studioId, actorUserId: f.userId, entryId: item.entryId, expectedInvitationId: before.invitation_id });
    expect(rep.ok && rep.result).toBe("no_live_invitation");
    expect(await row(item.itemId)).toMatchObject({ state: "failed", invitation_id: before.invitation_id, attempts: before.attempts });
  });
  it("the owner's retry of an ended invitation delivers nothing, the item is recorded under invitation_ended, and no later retry selects it", async () => {
    const { f, item } = await refusedItem("rpld");
    await swapInInvitation(f, item.entryId, item.itemId, { stamp: "expired_at" });
    let delivered = 0;
    let replaces = 0;
    const retry = () =>
      retryDeliveries(
        {
          kind: "refused",
          stillRetryable: async ({ itemId }) => {
            const [x] = await q(`select state, reason_class, invitation_id from public.waitlist_invitation_batch_items where id=$1`, [itemId]);
            return x.state === "failed" && x.reason_class === "delivery_refused" ? { state: x.state, invitationId: x.invitation_id } : null;
          },
          replace: (entryId, expectedInvitationId) => (replaces++, replaceInvitation(db, { studioId: f.studioId, actorUserId: f.userId, entryId, expectedInvitationId })),
          deliver: async () => (delivered++, "accepted"),
          settle: (t, o, why, expected, invitationId) => settleItem(db, t, o, why, expected ?? null, invitationId ?? null),
          sleep: async () => {},
        },
        [{ entryId: item.entryId, itemId: item.itemId, studioId: f.studioId }],
      );
    expect((await retry())[0]).toMatchObject({ status: "skipped", reason: "invitation_ended" });
    const after = await row(item.itemId);
    expect(after).toMatchObject({ state: "failed", reason_class: "invitation_ended" });
    const { tallyItems } = await import("@/lib/waitlist/over-invite-progress");
    expect(tallyItems([{ state: after.state, reason_class: after.reason_class, issued_at: null }]).ended).toBe(1);
    expect((await retry())[0]).toMatchObject({ status: "skipped", reason: "no_longer_retryable" });
    expect(replaces).toBe(1);
    expect(delivered).toBe(0);
    expect((await bgClaim()).ok).toBe(true);
    expect(await row(item.itemId)).toMatchObject({ state: "failed", reason_class: "invitation_ended" });
  });
});
describe("a studio with no open admission round", () => {
  const rounds = async (studioId: string) =>
    (await q(`select count(*)::int total, count(*) filter (where closed_at is null)::int open from public.studio_waitlist_admission_rounds where studio_id=$1`, [studioId]))[0] as { total: number; open: number };
  const liveInvitations = async (entryId: string) => (await q(`select count(*)::int n from public.new_client_waitlist_invitations where entry_id=$1`, [entryId]))[0].n as number;
  it("a first batch is processed in full: every recipient is admitted, issued and settled sent, none skipped, and exactly one round is opened", async () => {
    const f = await seed("nr1", { openRound: false });
    expect(await rounds(f.studioId)).toEqual({ total: 0, open: 0 });
    const ids = await entries(f, 7);
    expect(await batch(f, ids, { fit: 0 })).toMatchObject({ ok: true, result: "created", quantity: 7 });
    const log: string[] = [];
    const out = await drain(deps(() => "accepted", log));
    expect(out.filter((o) => o.status === "sent")).toHaveLength(7);
    expect(out.filter((o) => o.status === "skipped")).toHaveLength(0);
    expect(new Set(log).size).toBe(7);
    expect(log).toHaveLength(7);
    expect(await rounds(f.studioId)).toEqual({ total: 1, open: 1 });
    const items = await q(`select state, reason_class from public.waitlist_invitation_batch_items bi join public.waitlist_invitation_batches b on b.id = bi.batch_id where b.studio_id=$1`, [f.studioId]);
    expect(items.every((i) => i.state === "sent")).toBe(true);
    for (const id of ids) expect(await liveInvitations(id)).toBe(1);
  });
  it("two first batches processed at the same moment open exactly ONE round, both proceed, and nobody is invited or mailed twice", async () => {
    const f = await seed("nr2", { openRound: false });
    const idsA = await entries(f, 5);
    const idsB = await entries(f, 5);
    expect(await batch(f, idsA, { fit: 0 })).toMatchObject({ ok: true, result: "created" });
    expect(await batch(f, idsB, { fit: 0 })).toMatchObject({ ok: true, result: "created" });
    const log: string[] = [];
    const [outA, outB] = await Promise.all([drain(deps(() => "accepted", log)), drain(deps(() => "accepted", log))]);
    const all = [...outA, ...outB];
    expect(all.filter((o) => o.status === "sent")).toHaveLength(10);
    expect(all.filter((o) => o.status === "skipped")).toHaveLength(0);
    expect(new Set(log).size).toBe(10);
    expect(log).toHaveLength(10);
    expect(await rounds(f.studioId)).toEqual({ total: 1, open: 1 });
    for (const id of [...idsA, ...idsB]) expect(await liveInvitations(id)).toBe(1);
  });
  it("the open command itself, called twice at once for a studio with no round, answers opened once and round_already_open for the other", async () => {
    const f = await seed("nr3", { openRound: false });
    const open = async () => (await q(`select result from public.open_new_client_waitlist_admission_round($1,$2,100)`, [f.studioId, f.userId]))[0].result as string;
    const answers = (await Promise.all([open(), open()])).sort();
    expect(answers).toEqual(["opened", "round_already_open"]);
    expect(await rounds(f.studioId)).toEqual({ total: 1, open: 1 });
  });
  const withOpenFault = (answer: () => unknown) =>
    ({
      rpc: (name: string, args: Record<string, unknown>) => (name === "open_new_client_waitlist_admission_round" ? Promise.resolve(answer()) : (db as { rpc: (n: string, a: Record<string, unknown>) => Promise<unknown> }).rpc(name, args)),
    }) as never;
  const faultyDeps = (faultDb: never, log: string[]): WorkerDeps => ({ ...deps(() => "accepted", log), admit: (item) => admitBatchItem(faultDb, item, null) });
  const FIVE = { perStudio: 5, total: 5, leaseSeconds: 5 };
  async function drainWith(d: WorkerDeps, limits: typeof FIVE) {
    const out = [];
    for (let i = 0; i < 20; i++) {
      const r = await runBatchChunk(d, limits, { mode: "background" });
      if (!r.ok || r.claimed === 0) break;
      out.push(...r.outcomes);
    }
    return out;
  }
  it("(a) a definitive refusal to open the round skips each recipient under the closed reason no_round_open; the entries stay waiting and nothing is mailed", async () => {
    const f = await seed("nr5", { openRound: false });
    const ids = await entries(f, 3);
    await batch(f, ids, { fit: 0 });
    const log: string[] = [];
    const r = await runBatchChunk(faultyDeps(withOpenFault(() => ({ data: [{ result: "not_owner" }], error: null })), log), FIVE, { mode: "background" });
    expect(r.ok && r.outcomes.map((o) => (o.status === "skipped" ? o.reason : o.status))).toEqual(["no_round_open", "no_round_open", "no_round_open"]);
    expect(log).toHaveLength(0);
    const items = await q(`select state, reason_class from public.waitlist_invitation_batch_items bi join public.waitlist_invitation_batches b on b.id = bi.batch_id where b.studio_id=$1`, [f.studioId]);
    expect(items.every((i) => i.state === "skipped" && i.reason_class === "no_round_open")).toBe(true);
    const st = await q(`select status from public.new_client_waitlist_entries where studio_id=$1`, [f.studioId]);
    expect(st.every((e) => e.status === "waiting")).toBe(true);
    expect(await rounds(f.studioId)).toEqual({ total: 0, open: 0 });
  });
  it("(b) a temporary failure while opening the round leaves every recipient CLAIMED; after the lease a recovery round invites and mails each EXACTLY ONCE", async () => {
    const f = await seed("nr6", { openRound: false });
    const ids = await entries(f, 3);
    await batch(f, ids, { fit: 0 });
    const log: string[] = [];
    const lost = faultyDeps(withOpenFault(() => ({ data: null, error: { code: "57014" } })), log);
    const first = await runBatchChunk(lost, FIVE, { mode: "background" });
    expect(first.ok && first.outcomes.every((o) => o.status === "failed" && o.reason === "settle_failed")).toBe(true);
    expect(log).toHaveLength(0);
    const mid = await q(`select state, reason_class, invitation_id from public.waitlist_invitation_batch_items bi join public.waitlist_invitation_batches b on b.id = bi.batch_id where b.studio_id=$1`, [f.studioId]);
    expect(mid.every((i) => i.state === "claimed" && i.reason_class === null && i.invitation_id === null)).toBe(true);
    expect(await rounds(f.studioId)).toEqual({ total: 0, open: 0 });
    expect((await runBatchChunk(deps(() => "accepted", log), FIVE, { mode: "background" })).ok && log.length).toBe(0);
    // THE LEASE RUNS OUT. The claim command treats a claimed item as abandoned
    // once claimed_at < clock_timestamp() - lease, and refuses a lease under 5s,
    // so this used to sleep 5.5s. Moving claimed_at back 6s is the same fact for
    // that predicate, reached at once. The line above already proved the lease
    // holds while it is live.
    const aged = await q(
      `update public.waitlist_invitation_batch_items set claimed_at = claimed_at - interval '6 seconds'
        where studio_id=$1 and state='claimed' and invitation_id is null returning id`,
      [f.studioId],
    );
    expect(aged, "every recipient's claim is aged past its lease").toHaveLength(3);
    const out = await drainWith(deps(() => "accepted", log), FIVE);
    expect(out.filter((o) => o.status === "sent")).toHaveLength(3);
    expect(out.filter((o) => o.status === "skipped")).toHaveLength(0);
    expect(new Set(log).size).toBe(3);
    expect(log).toHaveLength(3);
    for (const id of ids) expect(await liveInvitations(id)).toBe(1);
    expect(await rounds(f.studioId)).toEqual({ total: 1, open: 1 });
    expect((await drainWith(deps(() => "accepted", log), FIVE)).length).toBe(0);
    expect(log).toHaveLength(3);
  }, 40_000);
});
describe("the background round shares its slots across studios", () => {
  it("TWO studios pending: both get items in the FIRST background round, the older one first, and everything is later sent exactly once", async () => {
    const a = await seed("fa", {});
    const b = await seed("fb", {});
    const idsA = await entries(a, 12);
    const idsB = await entries(b, 12);
    expect(await batch(a, idsA, { fit: 0 })).toMatchObject({ ok: true, result: "created" });
    expect(await batch(b, idsB, { fit: 0 })).toMatchObject({ ok: true, result: "created" });
    const log: string[] = [];
    const d = deps(() => "accepted", log);
    const first = await runBatchChunk(d, { perStudio: 5, total: 5, leaseSeconds: 120 }, { mode: "background" });
    expect(first.ok && first.claimed).toBe(5);
    const firstEntries = first.ok ? first.outcomes.map((o) => o.entryId) : [];
    const fromA = firstEntries.filter((e) => idsA.includes(e)).length;
    const fromB = firstEntries.filter((e) => idsB.includes(e)).length;
    expect({ fromA, fromB }).toEqual({ fromA: 3, fromB: 2 });
    expect(first.ok && first.outcomes.every((o) => o.status === "sent")).toBe(true);
    const rest = await drain(d);
    expect(rest.filter((o) => o.status === "sent")).toHaveLength(19);
    expect(new Set(log).size).toBe(24);
    expect(log).toHaveLength(24);
  });
  it("one studio alone still fills the whole round (5 items) and the whole batch is sent", async () => {
    const a = await seed("fc", {});
    const ids = await entries(a, 12);
    await batch(a, ids, { fit: 0 });
    const log: string[] = [];
    const d = deps(() => "accepted", log);
    const first = await runBatchChunk(d, { perStudio: 5, total: 5, leaseSeconds: 120 }, { mode: "background" });
    expect(first.ok && first.claimed).toBe(5);
    expect((await drain(d)).filter((o) => o.status === "sent")).toHaveLength(7);
    expect(new Set(log).size).toBe(12);
  });
});

describe("background runs: overlapping schedules and the send-time opening check (QA-P19-01, PD-P19-01)", () => {
  const openingIo = (slots: Awaited<ReturnType<OpeningIo["slots"]>>): OpeningIo => ({
    now: () => new Date(),
    studio: async (id) => {
      const r = await q<{ slug: string | null; timezone: string; buffer_minutes: number | null }>(`select slug, timezone, buffer_minutes from public.studios where id = $1`, [id]);
      return r[0] ? { slug: r[0].slug, timezone: r[0].timezone, bufferMinutes: Number(r[0].buffer_minutes ?? 0) } : null;
    },
    slots: async () => slots,
  });
  const seedPublic = async (label: string) => {
    const f = await seed(label);
    await q(`update public.studios set slug = $2 where id = $1`, [f.studioId, `ov-${label}-${f.studioId.slice(0, 8)}`]);
    return f;
  };
  const checked = (d: WorkerDeps, io: OpeningIo): WorkerDeps => ({ ...d, mayStillSend: (item) => checkOpening(item, "background", io) });
  const oneSlot = { ok: true as const, slots: [{ start: new Date(Date.now() + 2 * 86_400_000).toISOString(), end: new Date(Date.now() + 2 * 86_400_000 + 1_800_000).toISOString() }], scanned: [day(2)], skippedOutsideHorizon: [] };
  const itemStates = (ids: string[]) =>
    q<{ state: string; reason_class: string | null }>(`select state, reason_class from public.waitlist_invitation_batch_items where entry_id = any($1::uuid[])`, [ids]);
  const invitations = async (ids: string[]) =>
    Number((await q<{ n: string }>(`select count(*)::text as n from public.new_client_waitlist_invitations where entry_id = any($1::uuid[])`, [ids]))[0].n);

  it("two whole background runs at once (the 15-minute job and the daily fallback) admit and mail each recipient exactly once; a third run finds nothing", async () => {
    const f = await seedPublic("ov2");
    const ids = await entries(f, 17);
    await batch(f, ids, { fit: 0 });
    const log: string[] = [];
    const io = openingIo(oneSlot);
    const [a, b] = await Promise.all([
      runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: checked(deps(() => "accepted", log), io) }),
      runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: checked(deps(() => "accepted", log), io) }),
    ]);
    expect(a.sent + b.sent).toBe(17);
    expect(log).toHaveLength(17);
    expect(new Set(log).size).toBe(17);
    expect(await invitations(ids)).toBe(17);
    const c = await runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: checked(deps(() => "accepted", log), io) });
    expect(c).toMatchObject({ claimed: 0, sent: 0 });
    expect(log).toHaveLength(17);
  });
  it("a background run sends 10 beyond a zero estimate while one consultation is bookable: the estimate never blocks, only a filled or ended opening does", async () => {
    const f = await seedPublic("ovz");
    const ids = await entries(f, 10);
    expect(await batch(f, ids, { fit: 0 })).toMatchObject({ ok: true, result: "created", quantity: 10 });
    const log: string[] = [];
    const r = await runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: checked(deps(() => "accepted", log), openingIo(oneSlot)) });
    expect(r.sent).toBe(10);
    expect(new Set(log).size).toBe(10);
    expect(await invitations(ids)).toBe(10);
  });
  it("a batch whose window ended before the run is skipped as opening_expired: nobody is admitted or mailed and every entry stays waiting", async () => {
    const f = await seedPublic("ovx");
    const ids = await entries(f, 4);
    const created = await batch(f, ids, { fit: 0 });
    await q(`update public.waitlist_invitation_batches set start_date = $2, end_date = $3 where id = $1`, [(created as { batchId: string }).batchId, day(-10), day(-3)]);
    const log: string[] = [];
    const r = await runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: checked(deps(() => "accepted", log), openingIo(oneSlot)) });
    expect(r).toMatchObject({ sent: 0, skipped: 4 });
    expect(log).toEqual([]);
    expect(await invitations(ids)).toBe(0);
    expect((await itemStates(ids)).every((s) => s.state === "skipped" && s.reason_class === "opening_expired")).toBe(true);
    const st = await q<{ status: string }>(`select status from public.new_client_waitlist_entries where id = any($1::uuid[])`, [ids]);
    expect(st.every((e) => e.status === "waiting")).toBe(true);
  });
  it("a batch whose remaining window has no bookable consultation is skipped as opening_filled, and a later run never picks it up again", async () => {
    const f = await seedPublic("ovf");
    const ids = await entries(f, 3);
    await batch(f, ids, { fit: 0 });
    const log: string[] = [];
    const full = openingIo({ ok: true, slots: [], scanned: [day(1)], skippedOutsideHorizon: [] });
    const r = await runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: checked(deps(() => "accepted", log), full) });
    expect(r).toMatchObject({ sent: 0, skipped: 3 });
    expect((await itemStates(ids)).every((s) => s.state === "skipped" && s.reason_class === "opening_filled")).toBe(true);
    const again = await runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: checked(deps(() => "accepted", log), openingIo(oneSlot)) });
    expect(again.claimed).toBe(0);
    expect(log).toEqual([]);
    expect(await invitations(ids)).toBe(0);
  });
});
