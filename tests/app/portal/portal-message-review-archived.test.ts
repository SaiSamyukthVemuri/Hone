import { beforeEach, describe, expect, it, vi } from "vitest";

// OBS-P24-01 (Sam, 17 Dec 2026): a client must not mark an archived message as reviewed, server-side,
// and the historical record must stay as it was. Two archived states exist: the message itself and the client.

type Filter = { op: string; column: string; value: unknown };
const h = vi.hoisted(() => ({
  session: null as null | { id: string; studioId: string; clientId: string; expiresAt: string },
  updates: [] as { table: string; values: Record<string, unknown>; filters: Filter[] }[],
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/portal/session", () => ({ getCurrentPortalSession: async () => h.session }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      update: (values: Record<string, unknown>) => {
        const entry = { table, values, filters: [] as Filter[] };
        h.updates.push(entry);
        const chain = {
          eq: (column: string, value: unknown) => (entry.filters.push({ op: "eq", column, value }), chain),
          is: (column: string, value: unknown) => (entry.filters.push({ op: "is", column, value }), chain),
          then: (resolve: (v: { error: null }) => unknown) => resolve({ error: null }),
        };
        return chain;
      },
    }),
  }),
}));

const { markPortalMessageReviewedAction } = await import("@/app/portal/portal-message-actions");
const form = (id: string) => {
  const f = new FormData();
  f.set("message_id", id);
  return f;
};

beforeEach(() => {
  h.updates.length = 0;
  h.session = { id: "sess", studioId: "studio-1", clientId: "client-1", expiresAt: "2099-01-01T00:00:00Z" };
});

describe("OBS-P24-01: an archived message cannot be marked reviewed by the client", () => {
  it("the only write is scoped to a published, unarchived, not-yet-reviewed message of the session's own client", async () => {
    const result = await markPortalMessageReviewedAction(form("message-1"));
    expect(result).toMatchObject({ ok: true });
    expect(h.updates).toHaveLength(1);
    const [u] = h.updates;
    expect(u.table).toBe("client_portal_messages");
    expect(Object.keys(u.values)).toEqual(["client_reviewed_at"]);
    expect(u.filters).toEqual(
      expect.arrayContaining([
        { op: "eq", column: "id", value: "message-1" },
        { op: "eq", column: "studio_id", value: "studio-1" },
        { op: "eq", column: "client_id", value: "client-1" },
        { op: "eq", column: "status", value: "published" },
        { op: "is", column: "archived_at", value: null },
        { op: "is", column: "client_reviewed_at", value: null },
      ]),
    );
  });

  it("an archived client has no portal session, so nothing is written", async () => {
    h.session = null;
    const result = await markPortalMessageReviewedAction(form("message-1"));
    expect(result).toMatchObject({ ok: false });
    expect(h.updates).toHaveLength(0);
  });
});
