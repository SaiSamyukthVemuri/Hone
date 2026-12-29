import { beforeEach, describe, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import { readFileSync } from "node:fs";

const S = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | null },
  admins: ["op@example.invalid"],
  rpcResult: { data: "requeued" as unknown, error: null as unknown },
  claimOnce: false,
  rpcCalls: [] as Array<[string, Record<string, unknown>]>,
  scheduled: [] as string[],
  audit: [] as Array<Record<string, unknown>>,
  redirects: [] as string[],
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    S.redirects.push(url);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: S.user } }) } }),
}));
vi.mock("@/lib/admin", () => ({
  isAdmin: (u: { email?: string | null } | null | undefined) => !!u?.email && S.admins.includes(u.email),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      S.rpcCalls.push([fn, args]);
      if (S.claimOnce && S.rpcCalls.length > 1) return { data: "stale_generation", error: null };
      return S.rpcResult;
    },
  }),
}));
vi.mock("@/lib/audit/admin-actions", () => ({
  logAdminAction: async (e: Record<string, unknown>) => {
    S.audit.push(e);
  },
}));
vi.mock("@/lib/platform-leads/alert-delivery", () => ({
  schedulePlatformLeadAlert: (id: string) => {
    S.scheduled.push(id);
    return Promise.resolve();
  },
}));

import { retryLeadAlertAction } from "@/app/admin/actions";

const ALERT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ADMIN = { id: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" };
const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

beforeEach(() => {
  S.user = ADMIN;
  S.rpcResult = { data: "requeued", error: null };
  S.claimOnce = false;
  S.rpcCalls = [];
  S.scheduled = [];
  S.audit = [];
  S.redirects = [];
});

describe("retryLeadAlertAction: only a platform operator may retry", () => {
  it("a signed-in non-operator is refused, logged as blocked, and nothing is requeued or sent", async () => {
    S.user = { id: "22222222-2222-4222-8222-222222222222", email: "someone@example.invalid" };
    await expect(retryLeadAlertAction(form({ id: ALERT, send_generation: "2", decision: "retry" }))).rejects.toThrow("Not authorized.");
    expect(S.rpcCalls).toEqual([]);
    expect(S.scheduled).toEqual([]);
    expect(S.audit.map((a) => a.outcome)).toEqual(["blocked"]);
  });

  it("no session: refused, nothing requeued or sent", async () => {
    S.user = null;
    await expect(retryLeadAlertAction(form({ id: ALERT, send_generation: "2", decision: "retry" }))).rejects.toThrow("Not authorized.");
    expect(S.rpcCalls).toEqual([]);
    expect(S.scheduled).toEqual([]);
  });

  it("an id that is not a plain uuid is refused before the database", async () => {
    for (const id of ["", "not-an-id", `${ALERT}'; drop table x;--`]) {
      await expect(retryLeadAlertAction(form({ id }))).rejects.toThrow();
    }
    await expect(retryLeadAlertAction(new FormData())).rejects.toThrow();
    expect(S.rpcCalls).toEqual([]);
    expect(S.scheduled).toEqual([]);
  });
});

describe("retryLeadAlertAction: the database decides, the action sends at most once", () => {
  it("requeued: asks the database for exactly this alert and schedules ONE send", async () => {
    await retryLeadAlertAction(form({ id: ALERT, send_generation: "2", decision: "retry" }));
    expect(S.rpcCalls).toEqual([
      ["review_platform_lead_alert", { p_alert_id: ALERT, p_generation: 2, p_decision: "retry", p_actor_user_id: ADMIN.id }],
    ]);
    expect(S.scheduled).toEqual([ALERT]);
    expect(S.audit).toHaveLength(0); // Success is audited by the locked database command.
  });

  it("[seed 3107] an old pre-confirmed form cannot authorize another generation", async () => {
    await retryLeadAlertAction(form({ id: ALERT, confirm_possible_duplicate: "yes" }));
    expect(S.rpcCalls).toEqual([]);
    expect(S.scheduled).toEqual([]);
    expect(S.redirects).toEqual(["/admin/leads?leadAlertRetry=invalid_input#lead-alerts"]);
  });

  it("only an explicit decision against one positive generation can reach the database", async () => {
    for (const send_generation of ["", "0", "1.5", "1e2", "2147483648", "-1"]) {
      await retryLeadAlertAction(form({ id: ALERT, decision: "verified_unsent", send_generation }));
    }
    for (const decision of ["", "yes", "received,verified_unsent"]) {
      await retryLeadAlertAction(form({ id: ALERT, decision, send_generation: "1" }));
    }
    const mixed = form({ id: ALERT, decision: "received", send_generation: "1" });
    mixed.append("decision", "verified_unsent");
    await retryLeadAlertAction(mixed);
    expect(S.rpcCalls).toEqual([]);
    expect(S.scheduled).toEqual([]);
  });

  it("receipt confirmation uses the signed-in actor, with no schedule or second audit", async () => {
    S.rpcResult.data = "received";
    await retryLeadAlertAction(form({ id: ALERT, send_generation: "5", decision: "received", actor_user_id: ALERT }));
    expect(S.rpcCalls).toEqual([
      ["review_platform_lead_alert", { p_alert_id: ALERT, p_generation: 5, p_decision: "received", p_actor_user_id: ADMIN.id }],
    ]);
    expect(S.scheduled).toEqual([]);
    expect(S.audit).toEqual([]);
    expect(S.redirects).toEqual(["/admin/leads?leadAlertRetry=received#lead-alerts"]);
  });

  it("records the operator's verification when retrying an ambiguous outcome", async () => {
    await retryLeadAlertAction(form({ id: ALERT, send_generation: "3", decision: "verified_unsent" }));
    expect(S.rpcCalls[0][1].p_decision).toBe("verified_unsent");
    expect(S.scheduled).toEqual([ALERT]);
  });

  it.each(["stale_generation", "not_failed", "possible_duplicate", "not_found", "invalid_input"])(
    "%s: nothing is sent, and the audit row records the database's answer",
    async (result) => {
      S.rpcResult = { data: result, error: null };
      await retryLeadAlertAction(form({ id: ALERT, send_generation: "2", decision: "retry" }));
      expect(S.scheduled).toEqual([]);
      expect(S.audit[0]).toMatchObject({ outcome: "failed", metadata: { result } });
    },
  );

  it("a database error is reported and nothing is sent", async () => {
    S.rpcResult = { data: null, error: { code: "57014", message: "canceling statement" } };
    await expect(retryLeadAlertAction(form({ id: ALERT, send_generation: "2", decision: "retry" }))).rejects.toThrow("Failed to retry the lead alert.");
    expect(S.scheduled).toEqual([]);
    expect(S.audit[0]).toMatchObject({ outcome: "failed" });
  });

  it("a double submit after the first requeue sends once: the second answer is not_failed", async () => {
    await retryLeadAlertAction(form({ id: ALERT, send_generation: "2", decision: "retry" }));
    S.rpcResult = { data: "not_failed", error: null };
    await retryLeadAlertAction(form({ id: ALERT, send_generation: "2", decision: "retry" }));
    expect(S.scheduled).toEqual([ALERT]);
  });
});

describe("retryLeadAlertAction: the operator sees what happened (HON-84 review P3)", () => {
  it.each([
    ["requeued", "requeued"],
    ["not_failed", "not_failed"],
    ["stale_generation", "stale_generation"],
    ["possible_duplicate", "possible_duplicate"],
    ["not_found", "not_found"],
    ["invalid_input", "invalid_input"],
    ["something_new_from_the_database", "refused"],
  ])("%s: returns to the panel with the fixed notice code %s", async (result, code) => {
    S.rpcResult = { data: result, error: null };
    await retryLeadAlertAction(form({ id: ALERT, send_generation: "2", decision: "retry" }));
    expect(S.redirects).toEqual([`/admin/leads?leadAlertRetry=${code}#lead-alerts`]);
  });

  it("a refused retry still sends nothing, and the notice never carries the database's raw text", async () => {
    S.rpcResult = { data: "possible_duplicate<script>", error: null };
    await retryLeadAlertAction(form({ id: ALERT, send_generation: "2", decision: "retry" }));
    expect(S.scheduled).toEqual([]);
    expect(S.redirects).toEqual(["/admin/leads?leadAlertRetry=refused#lead-alerts"]);
  });

  it("an unauthorized caller is refused before any redirect", async () => {
    S.user = null;
    await expect(retryLeadAlertAction(form({ id: ALERT, send_generation: "2", decision: "retry" }))).rejects.toThrow("Not authorized.");
    expect(S.redirects).toEqual([]);
  });
});

describe("retryLeadAlertAction source", () => {
  it("reads only id, send_generation and decision from the form, and the actor only from the session", () => {
    const src = readFileSync("app/admin/actions.ts", "utf8");
    const body = src.slice(src.indexOf("export async function retryLeadAlertAction"));
    expect([...body.matchAll(/formData\.getAll\("(\w+)"\)/g)].map((m) => m[1]).sort()).toEqual([
      "decision",
      "id",
      "send_generation",
    ]);
    expect(body).not.toMatch(/formData\.(entries|keys)|Object\.fromEntries/);
    expect(body.indexOf("isAdmin(user)")).toBeGreaterThan(-1);
    expect(body.indexOf("isAdmin(user)")).toBeLessThan(body.indexOf("review_platform_lead_alert"));
  });
});

it.each(["received", "verified_unsent"] as const)("[seed 3109] competing operator decisions for %s consume one generation", async decision => {
  S.claimOnce = true;
  if (decision === "received") S.rpcResult = { data: "received", error: null };
  await replayPair(() => retryLeadAlertAction(form({ id: ALERT, send_generation: "2", decision })));
  expect(S.rpcCalls).toHaveLength(2);
  expect(S.rpcCalls[0]).toEqual(S.rpcCalls[1]);
  expect(S.scheduled).toEqual(decision === "received" ? [] : [ALERT]);
  expect(S.audit).toMatchObject([{ outcome: "failed", metadata: { result: "stale_generation" } }]);
});
