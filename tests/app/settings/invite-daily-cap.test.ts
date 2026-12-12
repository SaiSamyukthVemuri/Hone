import { beforeEach, describe, expect, it, vi } from "vitest";

// AUD1878-05 (Sam, 7 Dec): a studio sends at most 50 team invitations per day. An invitation emails an address
// the owner chooses under Hone's sender ("You've been invited to {studio} on Hone"), and revoking one frees its
// seat, so without a cap an owner could invite, revoke and invite again without end. A revoked invitation still
// counts: the cap counts invitations SENT, not invitations open.

const ctx = vi.hoisted(() => ({
  inserted: 0,
  sent: 0,
  studioId: "studio-1",
  windows: [] as Array<{ limit: number; window: string; prefix: string }>,
  counts: new Map<string, number>(),
  backendDown: false,
}));

vi.mock("@upstash/ratelimit", () => {
  class Ratelimit {
    prefix: string;
    max: number;
    constructor(opts: { prefix: string; limiter: { limit: number; window: string } }) {
      this.prefix = opts.prefix;
      this.max = opts.limiter.limit;
      ctx.windows.push({ ...opts.limiter, prefix: opts.prefix });
    }
    static slidingWindow(limit: number, window: string) {
      return { limit, window };
    }
    async limit(key: string) {
      if (ctx.backendDown) throw new Error("upstash down");
      const k = `${this.prefix}|${key}`;
      const n = (ctx.counts.get(k) ?? 0) + 1;
      ctx.counts.set(k, n);
      return { success: n <= this.max, reset: Date.now() + 3_600_000 };
    }
  }
  return { Ratelimit };
});
vi.mock("@upstash/redis", () => ({ Redis: class {} }));
process.env.UPSTASH_REDIS_REST_URL = "https://fake.upstash.io";
process.env.UPSTASH_REDIS_REST_TOKEN = "fake-token";

function builder() {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "ilike"]) b[m] = () => b;
  b.maybeSingle = async () => ({ data: null, error: null });
  b.insert = async () => ((ctx.inserted += 1), { error: null });
  b.update = () => b;
  b.then = (resolve: (v: unknown) => void) => resolve({ error: null });
  return b;
}
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: () => builder() }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "owner-practitioner", role: "owner", display_name: "Owner", email: "owner@example.test" },
    studio: { id: ctx.studioId, name: "Synthetic Studio" },
  }),
}));
vi.mock("@/lib/email/client", () => ({
  getResendTransport: () => ({ emails: { send: async () => ((ctx.sent += 1), { data: { id: "m" }, error: null }) } }),
  FROM_ADDRESS: "Hone <noreply@example.test>",
}));

const { invitePractitionerAction, revokeInvitationAction } = await import("@/app/(app)/settings/team/actions");
const { STUDIO_DAILY_INVITATION_LIMIT } = await import("@/lib/rate-limit/public");

function invite(n: number) {
  const f = new FormData();
  f.set("email", `teammate-${n}@example.test`);
  f.set("role", "practitioner");
  return invitePractitionerAction(f);
}

beforeEach(() => {
  ctx.inserted = 0;
  ctx.sent = 0;
  ctx.studioId = "studio-1";
  ctx.counts.clear();
  ctx.backendDown = false;
});

describe("the per-studio daily invitation cap", () => {
  it("is 50 invitations in a 24-hour window, in its own namespace", async () => {
    await invite(0);
    expect(STUDIO_DAILY_INVITATION_LIMIT).toBe(50);
    expect(ctx.windows).toContainEqual({ limit: 50, window: "24 h", prefix: "rl:studio_invitations" });
  });

  it("sends 50 invitations, then refuses the 51st with a friendly sentence, recording and sending nothing", async () => {
    for (let i = 0; i < 50; i += 1) expect((await invite(i)).ok).toBe(true);
    expect(ctx.sent).toBe(50);
    const r = await invite(50);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/50 invitations today/i) });
    expect(ctx.inserted).toBe(50);
    expect(ctx.sent).toBe(50);
  });

  it("counts revoked invitations: revoking does not give the day's capacity back", async () => {
    for (let i = 0; i < 50; i += 1) {
      expect((await invite(i)).ok).toBe(true);
      const f = new FormData();
      f.set("id", `inv-${i}`);
      await revokeInvitationAction(f);
    }
    expect((await invite(99)).ok).toBe(false);
    expect(ctx.sent).toBe(50);
  });

  it("is per studio: another studio's invitations are not counted", async () => {
    for (let i = 0; i < 50; i += 1) await invite(i);
    ctx.studioId = "studio-2";
    expect((await invite(0)).ok).toBe(true);
  });

  it("fails open, like every other limiter, when the limiter store is unreachable", async () => {
    ctx.backendDown = true;
    expect((await invite(0)).ok).toBe(true);
  });
});
