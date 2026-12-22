// Runs the real photo deletion job against the real 0375 queue, with a stand-in for file storage.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, closePool } from "./helpers/harness";
import { drainProfilePhotos } from "@/lib/portal/profile-photo";

const store = vi.hoisted(() => ({
  refuse: new Set<string>(),
  removed: [] as string[],
  recorded: [] as string[],
  dropAckFor: null as string | null,
  rpc: null as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>,
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: (fn: string, args: Record<string, unknown>) => store.rpc(fn, args),
    storage: {
      from: () => ({
        remove: async ([path]: string[]) => {
          if (store.refuse.has(path)) return { data: null, error: { message: "synthetic refusal" } };
          store.removed.push(path);
          return { data: [], error: null };
        },
      }),
    },
  }),
}));

store.rpc = async (fn, args) => {
  if (fn === "ack_client_id_photo_object_deletion" && args.p_storage_path === store.dropAckFor) throw new Error("synthetic crash");
  try {
    const data = await adminTx(async (q) => {
      await q("set local role service_role");
      if (fn === "pending_client_id_photo_object_deletions") {
        return (await q("select * from public.pending_client_id_photo_object_deletions($1)", [args.p_limit])).rows;
      }
      return (await q("select public.ack_client_id_photo_object_deletion($1) a", [args.p_storage_path])).rows[0].a as boolean;
    });
    if (data === true) store.recorded.push(args.p_storage_path as string);
    return { data, error: null };
  } catch (error) {
    return { data: null, error };
  }
};

const seeded: string[] = [];
async function queue(studioId: string, count: number, minutesAgo: number): Promise<string[]> {
  const paths = Array.from({ length: count }, () => `${studioId}/${randomUUID()}/${randomUUID()}.webp`);
  await adminQuery(
    `insert into public.client_id_photo_pending_object_deletions (studio_id, storage_path, delete_after)
     select $1, p, now() - make_interval(mins => $3) from unnest($2::text[]) p`,
    [studioId, paths, minutesAgo],
  );
  seeded.push(...paths);
  return paths;
}
const waiting = async (paths: string[]) =>
  (
    await adminQuery("select storage_path from public.client_id_photo_pending_object_deletions where storage_path = any($1::text[])", [paths])
  ).rows.map((r) => r.storage_path as string);

beforeEach(() => {
  store.refuse.clear();
  store.removed.length = 0;
  store.recorded.length = 0;
  store.dropAckFor = null;
});
afterAll(async () => {
  await adminQuery("delete from public.client_id_photo_pending_object_deletions where storage_path = any($1::text[])", [seeded]);
  await closePool();
});

describe("photo deletion job on the real queue", () => {
  it("two studios: twelve older files that fail in one studio do not stop the other studio's file", async () => {
    const stuck = await queue(randomUUID(), 12, 600);
    const other = await queue(randomUUID(), 1, 5);
    stuck.forEach((p) => store.refuse.add(p));

    expect(await drainProfilePhotos()).toMatchObject({ ok: false, failed: 12 });
    expect(store.removed).toContain(other[0]);
    expect(await waiting(other)).toEqual([]);
    expect((await waiting(stuck)).sort()).toEqual([...stuck].sort());

    store.refuse.clear();
    expect((await drainProfilePhotos()).ok).toBe(true);
    expect(await waiting(stuck)).toEqual([]);
  });

  it("crash: a file deleted but not recorded stays queued and the next run finishes it", async () => {
    const [path] = await queue(randomUUID(), 1, 5);
    store.dropAckFor = path;
    expect((await drainProfilePhotos()).ok).toBe(false);
    expect(await waiting([path])).toEqual([path]);

    store.dropAckFor = null;
    expect((await drainProfilePhotos()).ok).toBe(true);
    expect(await waiting([path])).toEqual([]);
  });

  it("duplicates: two runs at once empty the queue and record each file once", async () => {
    const paths = [...(await queue(randomUUID(), 15, 5)), ...(await queue(randomUUID(), 15, 5))];
    await Promise.all([drainProfilePhotos(), drainProfilePhotos()]);
    expect(new Set(store.removed.filter((p) => paths.includes(p))).size).toBe(paths.length);
    expect(store.recorded.filter((p) => paths.includes(p)).sort()).toEqual([...paths].sort());
    expect(await waiting(paths)).toEqual([]);
  });

  it("a file whose wait has not ended is neither deleted nor taken off the queue", async () => {
    const early = await queue(randomUUID(), 1, -10);
    await drainProfilePhotos();
    expect(store.removed).not.toContain(early[0]);
    expect(await waiting(early)).toEqual(early);
  });
});
