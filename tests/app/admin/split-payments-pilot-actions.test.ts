import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { revalidatePath } from "next/cache";
const S = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | null },
  admins: ["op@example.invalid"],
  rpc: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  reply: { data: "added" as unknown, error: null as null | { code?: string } },
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: S.user } }) } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email?: string | null } | null | undefined) => !!u?.email && S.admins.includes(u.email) }));
// The real commands run against this fake service-role client, so the test sees the exact RPC name and key that would reach the database.
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => { S.rpc.push({ fn, args }); return fn === "log_refused_platform_rollout_attempt" ? { data: null, error: null } : S.reply; },
  }),
}));
import { enrolSplitPaymentsStudioAction, unenrolSplitPaymentsStudioAction } from "@/app/admin/rollouts/split-payments/actions";
import { SPLIT_PAYMENTS_ROLLOUT_KEY } from "@/lib/rollouts/admin-commands";
import { CHARTING_ROLLOUT_KEY } from "@/lib/rollouts/charting-rollout";

const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };
const ADMIN = { id: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" };
const OWNER = { id: "22222222-2222-4222-8222-222222222222", email: "owner@example.invalid" };
const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const writes = () => S.rpc.filter((c) => c.fn !== "log_refused_platform_rollout_attempt");

beforeEach(() => {
  S.user = ADMIN;
  S.rpc = [];
  S.reply = { data: "added", error: null };
  vi.mocked(revalidatePath).mockClear();
});

describe("enrol and un-enrol reach the split_payments key, never the charting key", () => {
  it("the key matches the one the split payments read uses", async () => {
    const src = readFileSync("lib/billing/visit-payments.ts", "utf8");
    expect(src).toContain(`SPLIT_PAYMENTS_KEY = "${SPLIT_PAYMENTS_ROLLOUT_KEY}"`);
    expect(SPLIT_PAYMENTS_ROLLOUT_KEY).not.toBe(CHARTING_ROLLOUT_KEY);
  });
  it("enrol calls add_platform_rollout_studio with split_payments, the studio and the SESSION actor", async () => {
    const r = await enrolSplitPaymentsStudioAction(form({ studioId: STUDIO.toUpperCase(), actorEmail: "attacker@example.invalid", userId: "evil" }));
    expect(r).toEqual({ ok: true, message: "Added to the split payments pilot." });
    expect(S.rpc).toEqual([{ fn: "add_platform_rollout_studio", args: { p_key: "split_payments", p_studio: STUDIO, p_actor_user_id: ADMIN.id, p_actor_email: ADMIN.email } }]);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/rollouts/split-payments");
  });
  it("un-enrol calls remove_platform_rollout_studio with split_payments", async () => {
    S.reply = { data: "removed", error: null };
    const r = await unenrolSplitPaymentsStudioAction(form({ studioId: STUDIO }));
    expect(r).toEqual({ ok: true, message: "Removed from the split payments pilot." });
    expect(S.rpc).toEqual([{ fn: "remove_platform_rollout_studio", args: { p_key: "split_payments", p_studio: STUDIO, p_actor_user_id: ADMIN.id, p_actor_email: ADMIN.email } }]);
  });
  it("idempotent replies are reported as such", async () => {
    S.reply = { data: "exists", error: null };
    expect((await enrolSplitPaymentsStudioAction(form({ studioId: STUDIO }))).message).toBe("Already in the split payments pilot.");
    S.reply = { data: "absent", error: null };
    expect((await unenrolSplitPaymentsStudioAction(form({ studioId: STUDIO }))).message).toBe("It was not in the split payments pilot.");
    S.reply = { data: "not_found", error: null };
    expect(await enrolSplitPaymentsStudioAction(form({ studioId: STUDIO }))).toEqual({ ok: false, message: "That studio was not found." });
  });
  it("a database refusal says nothing changed and does not revalidate; an unclassified error is UNKNOWN", async () => {
    S.reply = { data: null, error: { code: "23514" } };
    const refused = await enrolSplitPaymentsStudioAction(form({ studioId: STUDIO }));
    expect(refused).toEqual({ ok: false, message: "That was refused. Nothing changed." });
    expect(revalidatePath).not.toHaveBeenCalled();
    S.reply = { data: null, error: { code: "08006" } };
    const unknown = await unenrolSplitPaymentsStudioAction(form({ studioId: STUDIO }));
    expect(unknown.ok).toBe(false);
    expect(unknown.message).toMatch(/UNKNOWN/);
    expect(revalidatePath).toHaveBeenCalledWith("/admin/rollouts/split-payments");
  });
});

describe("DENIED: only a platform admin can enrol or un-enrol", () => {
  it("a studio OWNER (signed in, not an admin) is refused for both, logged by user id only, and no rollout write runs", async () => {
    S.user = OWNER;
    expect(await enrolSplitPaymentsStudioAction(form({ studioId: STUDIO }))).toEqual({ ok: false, message: "Not authorized." });
    expect(await unenrolSplitPaymentsStudioAction(form({ studioId: STUDIO }))).toEqual({ ok: false, message: "Not authorized." });
    expect(writes()).toEqual([]);
    expect(S.rpc).toEqual([
      { fn: "log_refused_platform_rollout_attempt", args: { p_actor_user_id: OWNER.id, p_action: "platform_rollout_studio_added" } },
      { fn: "log_refused_platform_rollout_attempt", args: { p_actor_user_id: OWNER.id, p_action: "platform_rollout_studio_removed" } },
    ]);
    expect(JSON.stringify(S.rpc)).not.toContain(OWNER.email);
  });
  it("no session: refused, and nothing is written or logged", async () => {
    S.user = null;
    expect(await enrolSplitPaymentsStudioAction(form({ studioId: STUDIO }))).toEqual({ ok: false, message: "Not authorized." });
    expect(await unenrolSplitPaymentsStudioAction(form({ studioId: STUDIO }))).toEqual({ ok: false, message: "Not authorized." });
    expect(S.rpc).toEqual([]);
  });
  it("an admin-listed id with no email on the session is refused (no actor email to audit)", async () => {
    S.user = { id: ADMIN.id, email: null };
    expect((await enrolSplitPaymentsStudioAction(form({ studioId: STUDIO }))).ok).toBe(false);
    expect(writes()).toEqual([]);
  });
  it("a malformed studio id is refused before any command", async () => {
    for (const studioId of ["", "not-an-id", `${STUDIO}'; drop table x;--`, "all"]) {
      expect((await enrolSplitPaymentsStudioAction(form({ studioId }))).ok, studioId).toBe(false);
      expect((await unenrolSplitPaymentsStudioAction(form({ studioId }))).ok, studioId).toBe(false);
    }
    expect(S.rpc).toEqual([]);
  });
});

describe("source: the control cannot change the split payments MODE", () => {
  it("the page and actions never call set_platform_rollout_mode, and the actions read only studioId from the form", () => {
    const actions = readFileSync("app/admin/rollouts/split-payments/actions.ts", "utf8");
    const page = readFileSync("app/admin/rollouts/split-payments/page.tsx", "utf8");
    for (const src of [actions, page]) expect(src).not.toMatch(/setRolloutMode|set_platform_rollout_mode|name="mode"/);
    expect([...actions.matchAll(/formData\.get\("(\w+)"\)/g)].map((m) => m[1])).toEqual(["studioId", "studioId"]);
    expect(actions.match(/isAdmin\(/g)?.length).toBe(1);
    expect(page).toContain("await requirePlatformAdmin()");
    for (const n of ["enrolSplitPaymentsStudioAction", "unenrolSplitPaymentsStudioAction"]) {
      const body = actions.slice(actions.indexOf(`export async function ${n}`));
      expect(body.indexOf("await authorize(")).toBeGreaterThan(-1);
      expect(body.indexOf("await authorize(")).toBeLessThan(body.search(/await (add|remove)SplitPaymentsPilotStudio\(/));
    }
  });
  it("the page shows names only (an id only in a hidden form value)", () => {
    const page = readFileSync("app/admin/rollouts/split-payments/page.tsx", "utf8");
    expect(page).not.toMatch(/owner_email|>\s*\{(p|s)\.(studio_)?id\}/);
    expect(page).toMatch(/\.select\("id, name"\)/);
  });
  it("the removal copy admits what the card paths still finish after un-enrol", () => {
    const page = readFileSync("app/admin/rollouts/split-payments/page.tsx", "utf8");
    const actions = readFileSync("app/(app)/visit-payment-actions.ts", "utf8");
    expect(actions).toContain('row.data.status !== "pending_stripe" && !(await splitPaymentsEnabled(who.studioId))');
    expect(page).toContain("A card payment or card refund already in progress can still complete.");
  });
});
