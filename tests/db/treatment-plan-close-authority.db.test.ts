import { randomUUID } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  E2E_SERVICE_ROLE_KEY,
  E2E_SUPABASE_URL,
  E2E_WEB_SERVER_ENV,
} from "@/e2e/helpers/local-env";
import { adminQuery, seedStudio } from "@/tests/db/helpers/harness";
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
// Security: the submitted client id is not authority; a refused close must not revalidate the named client.
const revalidated = vi.hoisted(() => [] as string[]);
vi.mock("next/cache", () => ({
  revalidatePath: (p: string) => {
    revalidated.push(p);
  },
  revalidateTag: () => {},
}));
const interleave = vi.hoisted(() => ({
  armed: false,
  calls: 0,
  fired: 0,
  run: null as null | (() => Promise<void>),
}));
vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createClient: async (...args: unknown[]) => {
      const immediate = (new Error().stack ?? "").split("\n").slice(2)[0] ?? "";
      if (/treatment-plans-actions/.test(immediate)) {
        interleave.calls += 1;
        if (interleave.armed && interleave.calls === 2 && interleave.run) {
          await interleave.run();
          interleave.fired += 1;
        }
      }
      return (actual.createClient as (...a: unknown[]) => Promise<unknown>)(...args);
    },
  };
});
type ActionResult = { ok: true } | { ok: false; error: string };
type CloseAction = (fd: FormData) => Promise<ActionResult>;
let closeTreatmentPlanAction: CloseAction;
const A = { studioId: "", practitionerId: "", clientA: "", clientB: "", planA: "", planB: "" };
const FOREIGN = { studioId: "", clientId: "", planId: "" };
async function seedPlan(studioId: string, clientId: string, practitionerId: string, name: string) {
  const id = randomUUID();
  await adminQuery(
    `insert into public.treatment_plans
       (id, studio_id, client_id, name, status, created_by_practitioner_id)
     values ($1, $2, $3, $4, 'active', $5)`,
    [id, studioId, clientId, name, practitionerId],
  );
  return id;
}
async function planRow(id: string) {
  const { rows } = await adminQuery(
    `select status, closed_at::text as closed_at, closed_by_practitioner_id, client_id
       from public.treatment_plans where id = $1`,
    [id],
  );
  return rows[0] as {
    status: string;
    closed_at: string | null;
    closed_by_practitioner_id: string | null;
    client_id: string;
  };
}
function close(clientId: string, planId: string): Promise<ActionResult> {
  const fd = new FormData();
  fd.set("client_id", clientId);
  fd.set("plan_id", planId);
  return closeTreatmentPlanAction(fd);
}
describe("closeTreatmentPlanAction — object authority", () => {
  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
    process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
    const seed = await seedStudio(`planidor-${randomUUID().slice(0, 6)}`);
    A.studioId = seed.studioId;
    A.practitionerId = seed.practitionerId;
    A.clientA = seed.clientId;
    A.clientB = randomUUID();
    await adminQuery(
      `insert into public.clients (id, studio_id, name) values ($1, $2, 'CLIENT B (same studio)')`,
      [A.clientB, A.studioId],
    );
    A.planA = await seedPlan(A.studioId, A.clientA, A.practitionerId, "PLAN A");
    A.planB = await seedPlan(A.studioId, A.clientB, A.practitionerId, "PLAN B");
    const other = await seedStudio(`planidor-x-${randomUUID().slice(0, 6)}`);
    FOREIGN.studioId = other.studioId;
    FOREIGN.clientId = other.clientId;
    FOREIGN.planId = await seedPlan(
      other.studioId,
      other.clientId,
      other.practitionerId,
      "FOREIGN PLAN",
    );
    const email = `planidor-${randomUUID().slice(0, 8)}@harness.local`;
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
      [A.practitionerId, authUser.id, email],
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
    closeTreatmentPlanAction = (
      await import("@/app/(app)/clients/[id]/treatment-plans-actions")
    ).closeTreatmentPlanAction as CloseAction;
  }, 120_000);
  beforeEach(() => {
    revalidated.length = 0;
  });
  it("fixture: the two plans belong to DIFFERENT clients of the SAME studio", async () => {
    const a = await planRow(A.planA);
    const b = await planRow(A.planB);
    expect(a.client_id).toBe(A.clientA);
    expect(b.client_id).toBe(A.clientB);
    expect(a.status).toBe("active");
    expect(b.status).toBe("active");
    const { rows } = await adminQuery(
      `select count(*)::int c from public.treatment_plans
        where id = any($1::uuid[]) and studio_id = $2`,
      [[A.planA, A.planB], A.studioId],
    );
    expect(rows[0].c).toBe(2);
    const owned = await adminQuery(
      `select count(*)::int c from public.treatment_plans where id = $1 and client_id = $2`,
      [A.planB, A.clientA],
    );
    expect(owned.rows[0].c).toBe(0);
  });
  it("SAME-STUDIO WRONG-CLIENT: client A's form must not close client B's plan", async () => {
    const result = await close(A.clientA, A.planB);
    const after = await planRow(A.planB);
    expect(after.status).toBe("active");
    expect(after.closed_at).toBeNull();
    expect(after.closed_by_practitioner_id).toBeNull();
    expect(result.ok).toBe(false);
  });
  it("a refused close revalidates nothing — the submitted client id is not authority", async () => {
    revalidated.length = 0;
    const result = await close(A.clientA, A.planB);
    expect(result.ok).toBe(false);
    expect(revalidated).toEqual([]);
  });
  it("CROSS-STUDIO: a foreign studio's plan is refused with zero mutation", async () => {
    const result = await close(A.clientA, FOREIGN.planId);
    const after = await planRow(FOREIGN.planId);
    expect(result.ok).toBe(false);
    expect(after.status).toBe("active");
    expect(after.closed_at).toBeNull();
  });
  it("NONEXISTENT: a random plan id fails truthfully and mutates nothing", async () => {
    const before = await adminQuery(
      `select count(*)::int c from public.treatment_plans where status = 'closed'`,
    );
    const result = await close(A.clientA, randomUUID());
    const after = await adminQuery(
      `select count(*)::int c from public.treatment_plans where status = 'closed'`,
    );
    expect(result.ok).toBe(false);
    expect(after.rows[0].c).toBe(before.rows[0].c);
  });
  it("POSITIVE: client A's own active plan closes, exactly once, with attribution", async () => {
    const result = await close(A.clientA, A.planA);
    expect(result.ok).toBe(true);
    const after = await planRow(A.planA);
    expect(after.status).toBe("closed");
    expect(after.closed_at).not.toBeNull();
    expect(after.closed_by_practitioner_id).toBe(A.practitionerId);
    expect(revalidated).toContain(`/clients/${A.clientA}`);
    expect(revalidated).toContain(`/clients/${A.clientA}/sessions`);
  });
  it("ALREADY CLOSED: a second close does not report a fresh successful closure", async () => {
    const first = await planRow(A.planA);
    expect(first.status).toBe("closed");
    const result = await close(A.clientA, A.planA);
    expect(result.ok).toBe(false);
    const after = await planRow(A.planA);
    expect(after.closed_at).toBe(first.closed_at);
    expect(after.closed_by_practitioner_id).toBe(first.closed_by_practitioner_id);
  });
  it("VERIFICATION LAYER: a wrong plan/client pair is refused by the check itself", async () => {
    const planId = await seedPlan(
      A.studioId,
      A.clientB,
      A.practitionerId,
      "LAYER A PLAN",
    );
    interleave.calls = 0;
    interleave.fired = 0;
    const result = await close(A.clientA, planId);
    expect(result).toEqual({
      ok: false,
      error: "Plan does not belong to this client.",
    });
    expect(interleave.calls).toBe(1);
    const after = await planRow(planId);
    expect(after.status).toBe("active");
    expect(after.closed_at).toBeNull();
    expect(revalidated).toEqual([]);
  });
  it("TOCTOU: a plan reassigned after verification is not closed for the stale client", async () => {
    const planId = await seedPlan(
      A.studioId,
      A.clientA,
      A.practitionerId,
      "TOCTOU PLAN",
    );
    interleave.calls = 0;
    interleave.fired = 0;
    interleave.armed = true;
    interleave.run = async () => {
      await adminQuery(
        `update public.treatment_plans set client_id = $2 where id = $1`,
        [planId, A.clientB],
      );
    };
    let result: ActionResult;
    try {
      result = await close(A.clientA, planId);
    } finally {
      interleave.armed = false;
      interleave.run = null;
    }
    expect(interleave.calls).toBe(2);
    expect(interleave.fired).toBe(1);
    const after = await planRow(planId);
    expect(after.client_id).toBe(A.clientB);
    expect(after.status).toBe("active");
    expect(after.closed_at).toBeNull();
    expect(after.closed_by_practitioner_id).toBeNull();
    expect(result.ok).toBe(false);
    expect(revalidated).toEqual([]);
  });
  it("client B's plan is STILL closable by client B's own form", async () => {
    const result = await close(A.clientB, A.planB);
    expect(result.ok).toBe(true);
    const after = await planRow(A.planB);
    expect(after.status).toBe("closed");
    expect(after.client_id).toBe(A.clientB);
  });
});
