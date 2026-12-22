import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/drain-profile-photo-deletions/route";
import { drainProfilePhotos } from "@/lib/portal/profile-photo";

type Row = { path: string; due: number };
type World = {
  queue: Row[];
  files: Set<string>;
  stuck: Set<string>;
  removeCalls: string[];
  slow: ((path: string) => Promise<void> | undefined) | null;
  beforeAck: ((path: string) => void) | null;
};

const h = vi.hoisted(() => ({ world: null as unknown }));
const world = () => h.world as World;

// The queue answers as migration 0375 does: oldest first, at most 100, and a second acknowledgement finds nothing.
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: { p_limit?: number; p_storage_path?: string }) => {
      const w = world();
      if (fn === "pending_client_id_photo_object_deletions") {
        const limit = Math.max(1, Math.min(args.p_limit ?? 20, 100));
        const rows = [...w.queue].sort((a, b) => a.due - b.due).slice(0, limit);
        return { data: rows.map((r) => ({ storage_path: r.path })), error: null };
      }
      if (fn === "ack_client_id_photo_object_deletion") {
        const path = args.p_storage_path as string;
        w.beforeAck?.(path);
        const at = w.queue.findIndex((r) => r.path === path);
        if (at < 0) return { data: false, error: null };
        w.queue.splice(at, 1);
        return { data: true, error: null };
      }
      throw new Error("unexpected call");
    },
    storage: {
      from: () => ({
        remove: async ([path]: string[]) => {
          const w = world();
          w.removeCalls.push(path);
          await w.slow?.(path);
          if (w.stuck.has(path)) return { data: null, error: { message: "storage refused" } };
          w.files.delete(path);
          return { data: [], error: null };
        },
      }),
    },
  }),
}));

const STUDIO_A = "11111111-1111-4111-8111-111111111111";
const STUDIO_B = "22222222-2222-4222-8222-222222222222";
const file = (studio: string, n: number) =>
  `${studio}/33333333-3333-4333-8333-333333333333/${String(n).padStart(8, "0")}-4444-4444-8444-444444444444.webp`;

function queue(studio: string, count: number, from = 0) {
  const paths = Array.from({ length: count }, (_, i) => file(studio, from + i));
  for (const path of paths) {
    world().queue.push({ path, due: world().queue.length });
    world().files.add(path);
  }
  return paths;
}
const waiting = () => world().queue.map((r) => r.path);

async function run() {
  const res = await GET(
    new Request("https://hone.example/api/cron/drain-profile-photo-deletions", { headers: { authorization: "Bearer synthetic" } }),
  );
  return { status: res.status, body: (await res.json()) as { ok: boolean; deleted: number; failed: number; stoppedEarly?: true } };
}

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function runWithin(ms: number) {
  vi.useFakeTimers();
  try {
    let done: Awaited<ReturnType<typeof run>> | null = null;
    void run().then((result) => (done = result));
    await vi.advanceTimersByTimeAsync(ms);
    return done as Awaited<ReturnType<typeof run>> | null;
  } finally {
    vi.useRealTimers();
  }
}

beforeEach(() => {
  h.world = { queue: [], files: new Set(), stuck: new Set(), removeCalls: [], slow: null, beforeAck: null } satisfies World;
  vi.stubEnv("CRON_SECRET", "synthetic");
  vi.stubEnv("HONE_PROFILE_PHOTO_DELETION_SWEEP_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

describe("photo deletion job: two studios", () => {
  it("files that keep failing in one studio never stop another studio's file from being deleted", async () => {
    const stuck = queue(STUDIO_A, 12);
    const [other] = queue(STUDIO_B, 1);
    stuck.forEach((p) => world().stuck.add(p));

    expect(await run()).toEqual({ status: 500, body: { ok: false, deleted: 1, failed: 12 } });
    expect(world().files.has(other)).toBe(false);
    expect(waiting()).toEqual(stuck);
  });

  it("files that each take 4 seconds to fail in one studio never stop another studio's file", async () => {
    const stuck = queue(STUDIO_A, 12);
    const [other] = queue(STUDIO_B, 1);
    world().slow = (path) => (stuck.includes(path) ? after(4_000) : undefined);
    stuck.forEach((p) => world().stuck.add(p));

    expect(await runWithin(60_000)).toEqual({ status: 500, body: { ok: false, deleted: 1, failed: 12 } });
    expect(world().files.has(other)).toBe(false);
    expect(waiting()).toEqual(stuck);
  });

  it("99 deletions that never answer do not stop another studio's file, and the run ends inside the route's 60 seconds", async () => {
    const hung = queue(STUDIO_A, 99);
    const [other] = queue(STUDIO_B, 1);
    world().slow = (path) => (hung.includes(path) ? new Promise<void>(() => undefined) : undefined);

    expect(await runWithin(50_000)).toEqual({ status: 500, body: { ok: false, deleted: 1, failed: 99 } });
    expect(world().files.has(other)).toBe(false);
    expect(waiting()).toEqual(hung);
  });

  it("one run clears a backlog larger than ten across both studios, each file once", async () => {
    const all = [...queue(STUDIO_A, 23), ...queue(STUDIO_B, 12)];

    expect(await run()).toEqual({ status: 200, body: { ok: true, deleted: 35, failed: 0 } });
    expect(world().removeCalls).toEqual(all);
    expect(world().files.size).toBe(0);
    expect(waiting()).toEqual([]);
  });
});

describe("photo deletion job: retry", () => {
  it("tries a failing file once per run, keeps it, and deletes it on the next run that works", async () => {
    const [bad, good] = queue(STUDIO_A, 2);
    world().stuck.add(bad);

    expect((await run()).body).toEqual({ ok: false, deleted: 1, failed: 1 });
    expect(world().removeCalls).toEqual([bad, good]);
    expect(waiting()).toEqual([bad]);

    world().stuck.clear();
    expect((await run()).body).toEqual({ ok: true, deleted: 1, failed: 0 });
    expect(world().files.size).toBe(0);
  });

  it("ends, and says it failed, when every file it can be shown is failing", async () => {
    queue(STUDIO_A, 130).forEach((p) => world().stuck.add(p));

    expect(await run()).toEqual({ status: 500, body: { ok: false, deleted: 0, failed: 100 } });
    expect(new Set(world().removeCalls).size).toBe(world().removeCalls.length);
    expect(waiting()).toHaveLength(130);
  });
});

describe("photo deletion job: crash", () => {
  it("a run that dies after deleting the file but before recording it is finished by the next run", async () => {
    const [first, second] = queue(STUDIO_A, 2);
    world().beforeAck = (path) => {
      if (path === first) throw new Error("connection lost");
    };

    expect(await run()).toEqual({ status: 500, body: { ok: false, deleted: 1, failed: 1 } });
    expect(world().files.has(second)).toBe(false);
    expect(waiting()).toEqual([first]);

    world().beforeAck = null;
    expect((await run()).body).toEqual({ ok: true, deleted: 1, failed: 0 });
    expect(waiting()).toEqual([]);
  });

  it("stops at its time limit, says files are left, and the next run carries on", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const all = queue(STUDIO_A, 300);
    world().slow = () => after(2_000);

    expect(await runWithin(60_000)).toEqual({ status: 200, body: { ok: true, deleted: 200, failed: 0, stoppedEarly: true } });
    expect(waiting()).toEqual(all.slice(200));
    expect(log.mock.calls.map(([line]) => JSON.parse(line as string))).toEqual([
      { event: "profile_photo_deletion_budget_spent", deleted: 200, failed: 0 },
    ]);
    log.mockRestore();

    expect(await runWithin(60_000)).toEqual({ status: 200, body: { ok: true, deleted: 100, failed: 0 } });
    expect(waiting()).toEqual([]);
    expect(world().removeCalls).toEqual(all);
  });
});

describe("photo deletion job: duplicates", () => {
  it("two runs at the same time delete every file and record each one once", async () => {
    queue(STUDIO_A, 15);
    queue(STUDIO_B, 15);

    const both = await Promise.all([run(), run()]);

    expect(both[0].body.deleted + both[1].body.deleted).toBe(30);
    expect(world().files.size).toBe(0);
    expect(waiting()).toEqual([]);
  });

  it("a run with nothing waiting deletes nothing", async () => {
    expect(await run()).toEqual({ status: 200, body: { ok: true, deleted: 0, failed: 0 } });
    expect(world().removeCalls).toEqual([]);
  });
});

describe("a client changing their own photo", () => {
  it("waits for at most ten deletions", async () => {
    queue(STUDIO_A, 35);
    expect(await drainProfilePhotos({ pages: 1 })).toEqual({ ok: true, deleted: 10, failed: 0 });
    expect(waiting()).toHaveLength(25);
  });

  it("does not wait on deletions that never answer", async () => {
    queue(STUDIO_A, 10);
    world().slow = () => new Promise<void>(() => undefined);
    vi.useFakeTimers();
    try {
      let done: unknown = null;
      void drainProfilePhotos({ pages: 1 }).then((result) => (done = result));
      await vi.advanceTimersByTimeAsync(3_000);
      expect(done).toEqual({ ok: false, deleted: 0, failed: 10 });
    } finally {
      vi.useRealTimers();
    }
  });
});
