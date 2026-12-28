import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const STAFF = "33333333-3333-4333-8333-333333333333";
const ROW = "00000000-0000-4000-8000-000000000001";
type Call = [string, ...unknown[]];
let calls: Call[] = [];
let identity: () => Promise<unknown>;
let writeResult: { data: Array<{ id: string }> | null; error: unknown } = { data: [{ id: ROW }], error: null };
const revalidated: unknown[][] = [];
function query() {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "update", "eq", "is", "lte", "not", "or"]) q[m] = (...a: unknown[]) => (calls.push([m, ...a]), q);
  q.then = (resolve: (v: unknown) => unknown) => resolve(writeResult);
  return q;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: (t: string) => (calls.push(["from", t]), query()) }),
}));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: () => identity() }));
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidated.push(a) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
import { markAllNotificationsAsReadAction, markNotificationReadAction } from "@/app/(app)/notifications/actions";
import { OpenNotificationLink } from "@/app/(app)/notifications/OpenNotificationLink";

const ident = (id: string, role: string) => async () => ({ studio: { id: STUDIO }, practitioner: { id, role } });
beforeEach(() => {
  calls = [];
  revalidated.length = 0;
  identity = ident(OWNER, "owner");
  writeResult = { data: [{ id: ROW }], error: null };
});

describe("markNotificationReadAction: opening a notification marks that one row read", () => {
  it("stamps read_at on exactly that unread row in the viewer's studio, with the session client", async () => {
    expect(await markNotificationReadAction(ROW)).toEqual({ ok: true, updated: 1 });
    expect(calls[0]).toEqual(["from", "practitioner_notifications"]);
    const update = calls.find((c) => c[0] === "update");
    expect(Object.keys(update?.[1] as object)).toEqual(["read_at"]);
    expect(Number.isNaN(Date.parse((update?.[1] as { read_at: string }).read_at))).toBe(false);
    expect(calls).toContainEqual(["eq", "id", ROW]);
    expect(calls).toContainEqual(["eq", "studio_id", STUDIO]);
    expect(calls).toContainEqual(["is", "read_at", null]);
  });
  it("touches nothing but read_at: reading is not resolving", async () => {
    await markNotificationReadAction(ROW);
    const update = calls.find((c) => c[0] === "update");
    expect(update?.[1]).not.toHaveProperty("resolved_at");
    expect(Object.keys(update?.[1] as object)).toHaveLength(1);
  });
  it("a non-owner cannot mark an owner-only event read: the write is scoped like the list", async () => {
    identity = ident(STAFF, "practitioner");
    await markNotificationReadAction(ROW);
    expect(calls.some((c) => c[0] === "not" && c[1] === "event_type" && String(c[3]).includes("card_added"))).toBe(true);
    expect(calls.some((c) => c[0] === "or" && String(c[1]).includes(`practitioner_id.eq.${STAFF}`))).toBe(true);
  });
  it("refuses an id that is not a uuid without touching the database", async () => {
    for (const bad of ["", "not-an-id", `${ROW},id.neq.x`, "*"]) {
      expect(await markNotificationReadAction(bad)).toEqual({ ok: false });
    }
    expect(calls).toEqual([]);
  });
  it("a refused write reports failure and revalidates nothing", async () => {
    writeResult = { data: null, error: { code: "42501" } };
    expect(await markNotificationReadAction(ROW)).toEqual({ ok: false });
    expect(revalidated).toEqual([]);
  });
  it("an already-read row is a no-op that still succeeds", async () => {
    writeResult = { data: [], error: null };
    expect(await markNotificationReadAction(ROW)).toEqual({ ok: true, updated: 0 });
  });
  it("a successful mark revalidates the list and the shell badge", async () => {
    await markNotificationReadAction(ROW);
    expect(revalidated).toContainEqual(["/notifications"]);
    expect(revalidated).toContainEqual(["/", "layout"]);
  });
});

describe("markAllNotificationsAsReadAction: only what the person could see", () => {
  it("leaves a notification that arrived after the newest one shown", async () => {
    const newest = "2026-12-24T10:00:00.123456+00:00";
    expect(await markAllNotificationsAsReadAction(newest)).toEqual({ ok: true, updated: 1 });
    expect(calls).toContainEqual(["lte", "created_at", newest]);
    expect(calls).toContainEqual(["eq", "studio_id", STUDIO]);
    expect(calls).toContainEqual(["is", "read_at", null]);
  });
  it("without a valid time nothing is marked", async () => {
    for (const bad of ["", "now()", "2026", undefined as unknown as string]) expect((await markAllNotificationsAsReadAction(bad)).ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("OpenNotificationLink: the row stays a real link", () => {
  it("renders an anchor to the notification's own address, which finds the record on the server", () => {
    const props: ComponentProps<typeof OpenNotificationLink> = { id: ROW, unread: true, className: "block", children: "Row" };
    const html = renderToStaticMarkup(createElement(OpenNotificationLink, props));
    expect(html).toContain(`href="/notifications/${ROW}"`);
    expect(html).toContain("Row");
  });
});
