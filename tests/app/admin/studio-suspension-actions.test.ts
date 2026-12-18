import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

// HON-83. Suspend and Restore on the admin studio detail page. The actions are the
// platform-admin gate (isAdmin on the authenticated session, re-checked here, never
// trusted from the layout), they take the actor ONLY from that session, require a
// reason, pass a caller-generated request id so a retried click is answered with the
// first outcome, and report the SERVER-CONFIRMED result.

const S = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | null },
  admins: ["op@example.invalid"],
  commands: [] as unknown[],
  audits: [] as Array<Record<string, unknown>>,
  result: { kind: "ok", outcome: "suspended", suspendedAt: "2026-12-05T10:00:00.000Z" } as unknown,
  revalidated: [] as string[],
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: (p: string) => { S.revalidated.push(p); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: S.user } }) } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email?: string | null } | null | undefined) => !!u?.email && S.admins.includes(u.email) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ marker: "admin" }) }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: async (e: Record<string, unknown>) => { S.audits.push(e); } }));
vi.mock("@/lib/admin/studio-suspension", async (orig) => {
  const real = await orig<typeof import("@/lib/admin/studio-suspension")>();
  return { ...real, setStudioSuspension: async (_admin: unknown, input: unknown) => { S.commands.push(input); return S.result; } };
});

import { restoreStudioAction, suspendStudioAction } from "@/app/admin/studios/[id]/suspension-actions";

const ADMIN = { id: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" };
const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REQ = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };

beforeEach(() => {
  S.user = ADMIN;
  S.commands = [];
  S.audits = [];
  S.revalidated = [];
  S.result = { kind: "ok", outcome: "suspended", suspendedAt: "2026-12-05T10:00:00.000Z" };
});

describe("only a platform admin may suspend or restore", () => {
  it("no session: refused, no command runs", async () => {
    S.user = null;
    expect(await suspendStudioAction(form({ studioId: STUDIO, reason: "Unpaid invoice", requestId: REQ }))).toEqual({ ok: false, message: "Not authorized." });
    expect(S.commands).toEqual([]);
  });

  it("a signed-in non-admin (e.g. the studio's own owner): refused, logged as blocked, no command runs", async () => {
    S.user = { id: "22222222-2222-4222-8222-222222222222", email: "owner@example.invalid" };
    expect(await restoreStudioAction(form({ studioId: STUDIO, reason: "Paid", requestId: REQ }))).toEqual({ ok: false, message: "Not authorized." });
    expect(S.commands).toEqual([]);
    expect(S.audits).toHaveLength(1);
    expect(S.audits[0]).toMatchObject({ action: "studio_restored", outcome: "blocked", targetId: STUDIO });
  });
});

describe("a reason is required, and the actor comes only from the session", () => {
  it("a blank or too-short reason is refused before any command", async () => {
    for (const reason of ["", "   ", "ab"]) {
      const r = await suspendStudioAction(form({ studioId: STUDIO, reason, requestId: REQ }));
      expect(r.ok).toBe(false);
    }
    expect(S.commands).toEqual([]);
  });

  it("an invalid studio id or request id is refused before any command", async () => {
    expect((await suspendStudioAction(form({ studioId: "nope", reason: "Unpaid invoice", requestId: REQ }))).ok).toBe(false);
    expect((await suspendStudioAction(form({ studioId: STUDIO, reason: "Unpaid invoice", requestId: "x" }))).ok).toBe(false);
    expect(S.commands).toEqual([]);
  });

  it("passes the trimmed reason, the request id and the SESSION's actor; actor-looking form fields are ignored", async () => {
    await suspendStudioAction(form({ studioId: STUDIO, reason: "  Unpaid invoice  ", requestId: REQ, actorEmail: "attacker@example.invalid", userId: "evil" }));
    expect(S.commands).toEqual([
      { studioId: STUDIO, action: "suspend", reason: "Unpaid invoice", requestId: REQ, actor: { userId: ADMIN.id, email: ADMIN.email } },
    ]);
  });

  it("source: the action file reads only studioId, reason and requestId from the form", () => {
    const src = readFileSync("app/admin/studios/[id]/suspension-actions.ts", "utf8").replace(/\/\/.*$/gm, "");
    expect([...new Set([...src.matchAll(/formData\.get\("(\w+)"\)/g)].map((m) => m[1]))].sort()).toEqual(["reason", "requestId", "studioId"]);
    expect(src).not.toMatch(/formData\.(getAll|entries|keys)|Object\.fromEntries/);
  });
});

describe("the outcome shown is the server-confirmed one", () => {
  it("suspend: returns the confirmed state, audits succeeded, revalidates the detail page", async () => {
    const r = await suspendStudioAction(form({ studioId: STUDIO, reason: "Unpaid invoice", requestId: REQ }));
    expect(r).toEqual({ ok: true, outcome: "suspended", suspended: true, suspendedAt: "2026-12-05T10:00:00.000Z" });
    expect(S.audits.at(-1)).toMatchObject({ action: "studio_suspended", outcome: "succeeded", studioId: STUDIO, actorUserId: ADMIN.id });
    expect(S.revalidated).toContain(`/admin/studios/${STUDIO}`);
  });

  it("restore: returns active", async () => {
    S.result = { kind: "ok", outcome: "restored", suspendedAt: null };
    const r = await restoreStudioAction(form({ studioId: STUDIO, reason: "Invoice paid", requestId: REQ }));
    expect(r).toEqual({ ok: true, outcome: "restored", suspended: false, suspendedAt: null });
  });

  it("a retried click (same request id) and an already-applied state are reported truthfully, never as a new change", async () => {
    S.result = { kind: "ok", outcome: "replayed", suspendedAt: "2026-12-05T10:00:00.000Z" };
    expect(await suspendStudioAction(form({ studioId: STUDIO, reason: "Unpaid invoice", requestId: REQ }))).toMatchObject({ ok: true, outcome: "replayed", suspended: true });
    S.result = { kind: "ok", outcome: "already_active", suspendedAt: null };
    expect(await restoreStudioAction(form({ studioId: STUDIO, reason: "Invoice paid", requestId: REQ }))).toMatchObject({ ok: true, outcome: "already_active", suspended: false });
  });

  it("an unknown studio or a failed command is an error, audited as failed, and never claims a change", async () => {
    S.result = { kind: "ok", outcome: "not_found", suspendedAt: null };
    expect(await suspendStudioAction(form({ studioId: STUDIO, reason: "Unpaid invoice", requestId: REQ }))).toEqual({ ok: false, message: "Studio not found." });
    S.result = { kind: "error", code: "unavailable" };
    const r = await suspendStudioAction(form({ studioId: STUDIO, reason: "Unpaid invoice", requestId: REQ }));
    expect(r.ok).toBe(false);
    expect(S.audits.at(-1)).toMatchObject({ outcome: "failed" });
  });
});
