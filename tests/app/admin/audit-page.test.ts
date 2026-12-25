// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const H = vi.hoisted(() => ({ calls: [] as [string, string, unknown[]][], answers: {} as Record<string, { data: unknown; error: unknown; count?: number | null }[]> }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const chain: object = new Proxy({}, { get: (_, name: string) => name === "then"
        ? (done: (v: unknown) => void) => done(H.answers[table]?.shift() ?? { data: [], error: null, count: 0 })
        : (...args: unknown[]) => { H.calls.push([table, name, args]); return chain; } });
      return chain;
    },
  }),
}));
const { AREAS, auditFilter, auditHref, auditQuery, detailRows, whoText } = await import("@/lib/admin/audit-list");
const { readAdminActionEvents } = await import("@/lib/audit/admin-actions");
const { AuditView } = await import("@/app/admin/audit/audit-view");

const STUDIO = "22222222-2222-4222-8222-222222222222";
const row = (over: object = {}) => ({ id: "e1", created_at: "2026-12-24T20:00:00Z", actor_email: "op@example.test", actor_user_id: "u", actor_role: "admin", studio_id: STUDIO, target_type: "studio", target_id: STUDIO, action: "studio_suspended", outcome: "succeeded", source: "admin", metadata: { billing_result: "keep_running", has_note: true }, ...over });
const called = (name: string) => H.calls.filter(([table, n]) => table === "admin_action_events" && n === name).map(([, , args]) => args);
const page = (found: Awaited<ReturnType<typeof readAdminActionEvents>>, params = {}) => new DOMParser().parseFromString(renderToStaticMarkup(createElement(AuditView, { query: auditQuery(params), found, sample: false })), "text/html").body.textContent!;
beforeEach(() => { H.calls = []; H.answers = {}; });

describe("the audit history", () => {
  it("searches and filters in the database, so an old change is found too", async () => {
    H.answers = { studios: [{ data: [{ id: STUDIO }], error: null }, { data: [{ id: STUDIO, name: "Linden Studio" }], error: null }], admin_action_events: [{ data: [row()], error: null, count: 120 }] };
    const found = await readAdminActionEvents(auditQuery({ q: "suspended", area: "access", outcome: "succeeded", from: "2026-12-01", to: "2026-12-24", studio: STUDIO, page: "2" }));
    expect(called("range")).toEqual([[50, 99]]);
    expect(called("in")[0]![1]).toContain("studio_suspended");
    expect(called("eq")).toEqual([["outcome", "succeeded"], ["studio_id", STUDIO]]);
    expect(called("gte")).toEqual([["created_at", "2026-12-01T05:00:00.000Z"]]);
    expect(called("lt")).toEqual([["created_at", "2026-12-25T05:00:00.000Z"]]);
    expect(called("or")[0]![0]).toBe(`actor_email.ilike."*suspended*",action.ilike."*suspended*",action.in.(studio_suspended),studio_id.in.(${STUDIO})`);
    expect(found).toMatchObject({ total: 120, page: 2 });
    const text = page(found, { q: "suspended", page: "2" });
    for (const part of ["120 changes found", "Suspended a studio", "Linden Studio", "Done", "op@example.test", "Billing result", "Keep running", "Has note", "Yes", "Page 2 of 3"]) expect(text, part).toContain(part);
  });
  it("a search text can never add its own filter", () => {
    const { any } = auditFilter(auditQuery({ q: 'a"),id.not.is.null,(b*%' }), []);
    expect(any).toBe('actor_email.ilike."*aid.not.is.nullb*",action.ilike."*aid.not.is.nullb*"');
    expect(auditFilter(auditQuery({ q: '",()' }), []).any).toBe("id.is.null");
  });
  it("says when the history could not be read, and never calls that empty", async () => {
    H.answers = { admin_action_events: [{ data: null, error: { code: "57014" }, count: null }] };
    const text = page(await readAdminActionEvents(auditQuery({})));
    expect(text).toContain("The audit history could not be read.");
    expect(text).not.toContain("No changes yet");
  });
  it("a page past the end shows the first page", async () => {
    H.answers = { admin_action_events: [{ data: null, error: { code: "PGRST103" }, count: null }, { data: [row({ studio_id: null })], error: null, count: 1 }] };
    expect(await readAdminActionEvents(auditQuery({ page: "9" }))).toMatchObject({ page: 1, total: 1 });
  });
  it("keeps the shown name honest when the studio names could not be read", async () => {
    H.answers = { studios: [{ data: null, error: { code: "57014" } }], admin_action_events: [{ data: [row()], error: null, count: 1 }] };
    expect(page(await readAdminActionEvents(auditQuery({})))).toContain(STUDIO.slice(0, 8));
  });
  it("ignores a broken address and keeps a good one", () => {
    expect(auditHref(auditQuery({ area: "constructor", outcome: "x", from: "2026-02-31", studio: "1 or 1", page: "-4" }))).toBe("/admin/audit");
    expect(auditHref(auditQuery({ area: "taxes", from: "2026-02-01", page: "3" }))).toBe("/admin/audit?area=taxes&from=2026-02-01&page=3");
  });
  it("names the owner and Hone's own jobs apart from an administrator", () => {
    expect(whoText({ actorEmail: "owner@example.test", actorRole: "owner" })).toBe("Studio owner");
    expect(whoText({ actorEmail: "hone-billing", actorRole: "billing" })).toBe("Hone billing");
    expect(whoText({ actorEmail: null, actorRole: "admin" })).toBe("Not recorded");
    expect(detailRows({ reason: "command_failed", list: [1] })).toEqual([["Reason", "The database did not answer"]]);
  });
  it("every action that Admin writes has a plain name and an area", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
    const root = path.resolve(__dirname, "../../..");
    const text = files(path.join(root, "app/admin")).map((f) => readFileSync(f, "utf8")).join("\n");
    const written = new Set([...text.matchAll(/(?:commercialOperator\(|action: )"([a-z]+(?:_[a-z]+)+)"/g)].map((m) => m[1]!));
    const named = new Set(Object.keys(AREAS).flatMap((area) => auditFilter(auditQuery({ area }), []).actions!));
    expect(written.size).toBeGreaterThan(25);
    expect([...written].filter((action) => !named.has(action))).toEqual([]);
  });
});
