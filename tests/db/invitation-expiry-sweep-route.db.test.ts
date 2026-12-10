import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, seedStudio } from "./helpers/harness";
import { E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY } from "@/e2e/helpers/local-env";

// HON-210: the daily cron marks pending invitations past their 0447 expiry as expired, through the real PostgREST
// and the real 0447 command. On a stack without 0447 the same route answers "not installed" and changes nothing.

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const SECRET = "expire-invitations-db-secret";
const saved = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL,
  key: process.env.SUPABASE_SERVICE_ROLE_KEY,
  cron: process.env.CRON_SECRET,
};
let GET: (req: Request) => Promise<Response>;
let has0447 = false;

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
  process.env.CRON_SECRET = SECRET;
  ({ GET } = await import("@/app/api/cron/expire-invitations/route"));
  const { rows } = await adminQuery(
    `select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'pending_invitations' and column_name = 'expires_at'`,
  );
  has0447 = rows.length === 1;
});
afterAll(async () => {
  for (const [k, v] of [
    ["NEXT_PUBLIC_SUPABASE_URL", saved.url],
    ["SUPABASE_SERVICE_ROLE_KEY", saved.key],
    ["CRON_SECRET", saved.cron],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await closePool();
});

const sweep = async () => {
  const res = await GET(
    new Request("https://hone.example/api/cron/expire-invitations", { headers: { authorization: `Bearer ${SECRET}` } }),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const freshEmail = () => `sweep210-${randomUUID().slice(0, 8)}@harness.local`;
const statusOf = async (id: string) =>
  ((await adminQuery(`select status from public.pending_invitations where id = $1`, [id])).rows[0] as { status: string }).status;

async function invite(studioId: string, status: string, expiresIn: string | null): Promise<string> {
  const cols = expiresIn === null ? "" : ", expires_at";
  const vals = expiresIn === null ? "" : ", now() + $4::interval";
  const params: unknown[] = [studioId, freshEmail(), status];
  if (expiresIn !== null) params.push(expiresIn);
  const { rows } = await adminQuery(
    `insert into public.pending_invitations (studio_id, email, role, display_name, status, created_at${cols})
     values ($1, $2, 'practitioner', 'Invited', $3, now() - interval '20 days'${vals}) returning id`,
    params,
  );
  return (rows[0] as { id: string }).id;
}

describe("the invitation expiry cron, through PostgREST", () => {
  it("refuses a request without the cron bearer", async () => {
    const res = await GET(new Request("https://hone.example/api/cron/expire-invitations"));
    expect(res.status).toBe(401);
  });

  it("with 0447: a pending invitation past expires_at becomes expired; live, accepted and revoked ones are untouched; a rerun expires nothing more", async (t) => {
    t.skip(!has0447, "this stack has no 0447");
    const s = await seedStudio("sweep210");
    const overdue = await invite(s.studioId, "pending", "-1 minute");
    const live = await invite(s.studioId, "pending", "3 days");
    const accepted = await invite(s.studioId, "accepted", "-1 day");
    const revoked = await invite(s.studioId, "revoked", "-1 day");

    const first = await sweep();
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ ok: true, installed: true });
    expect(first.body.expired).toBeGreaterThanOrEqual(1);
    expect(await statusOf(overdue)).toBe("expired");
    expect(await statusOf(live)).toBe("pending");
    expect(await statusOf(accepted)).toBe("accepted");
    expect(await statusOf(revoked)).toBe("revoked");

    const second = await sweep();
    expect(second.body).toEqual({ ok: true, expired: 0, installed: true });
    expect(await statusOf(overdue)).toBe("expired");
    expect(await statusOf(live)).toBe("pending");
  });

  it("without 0447: the route answers not installed and a 20-day-old pending invitation stays pending", async (t) => {
    t.skip(has0447, "this stack has 0447");
    const s = await seedStudio("sweep210pre");
    const old = await invite(s.studioId, "pending", null);
    const res = await sweep();
    expect(res).toEqual({ status: 200, body: { ok: true, expired: 0, installed: false } });
    expect(await statusOf(old)).toBe("pending");
  });
});
