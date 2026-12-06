// HON-87 gap map (#1878): the admin "new studio" action is the path the
// operator uses during onboarding calls. new-studio-wizard.test.ts reads its
// source text; this file RUNS createStudioWithOwnerInvite against a filtering
// fake of the service-role client and asserts what it writes.

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Filter = { op: "eq" | "ilike"; col: string; val: unknown };

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  writes: [] as Array<{ table: string; op: string; value: unknown }>,
  rpc: vi.fn(),
  failInsert: null as string | null,
  user: { id: "operator-1", email: "operator@example.test" } as { id: string; email: string } | null,
  admin: true,
}));

function matches(row: Row, f: Filter): boolean {
  const v = row[f.col];
  if (f.op === "eq") return v === f.val;
  const pattern = String(f.val).replace(/\\([\\%_])/g, "$1").toLowerCase();
  return typeof v === "string" && v.toLowerCase() === pattern;
}

function builder(table: string) {
  const filters: Filter[] = [];
  let insertValue: Row | null = null;
  let deleting = false;
  const rows = () => (h.tables[table] ?? []).filter((r) => filters.every((f) => matches(r, f)));
  const result = () => {
    if (insertValue) {
      if (h.failInsert === table) return { data: null, error: { message: "insert refused" } };
      const row = { id: table + "-" + ((h.tables[table]?.length ?? 0) + 1), ...insertValue };
      (h.tables[table] ??= []).push(row);
      return { data: row, error: null };
    }
    if (deleting) {
      const keep = (h.tables[table] ?? []).filter((r) => !filters.every((f) => matches(r, f)));
      h.tables[table] = keep;
      return { data: null, error: null };
    }
    return { data: rows(), error: null };
  };
  const b = {
    select: () => b,
    eq: (col: string, val: unknown) => (filters.push({ op: "eq", col, val }), b),
    ilike: (col: string, val: unknown) => (filters.push({ op: "ilike", col, val }), b),
    in: () => b,
    limit: () => b,
    insert: (value: Row) => {
      insertValue = value;
      h.writes.push({ table, op: "insert", value });
      return b;
    },
    delete: () => {
      deleting = true;
      h.writes.push({ table, op: "delete", value: null });
      return b;
    },
    maybeSingle: async () => {
      const r = result();
      return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error };
    },
    single: async () => {
      const r = result();
      return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: r.error };
    },
    then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, bad),
  };
  return b;
}

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error("REDIRECT " + url);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: h.user } }) } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (t: string) => builder(t),
    rpc: (fn: string, args: unknown) => {
      h.writes.push({ table: "rpc:" + fn, op: "rpc", value: args });
      return { single: async () => h.rpc(fn, args) };
    },
  }),
}));
vi.mock("@/lib/admin", () => ({ isAdmin: () => h.admin }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: vi.fn(async () => undefined) }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/email/send-welcome", () => ({ deliverWelcomeEmail: vi.fn(async () => undefined) }));

const OWNER = "new.owner@example.test";

function form(over: Record<string, string | null> = {}) {
  const base: Record<string, string | null> = {
    name: "Test Studio",
    slug: "test-studio-hon87",
    owner_display_name: "Test Owner",
    owner_email: OWNER,
    timezone: "America/New_York",
    booking_description: "",
    address: "",
    payment_country: "US",
    ...over,
  };
  const fd = new FormData();
  for (const [k, v] of Object.entries(base)) if (v !== null) fd.set(k, v);
  return fd;
}

async function run(fd: FormData): Promise<string> {
  const { createStudioWithOwnerInvite } = await import("@/app/admin/studios/new/actions");
  try {
    await createStudioWithOwnerInvite(fd);
  } catch (e) {
    return (e as Error).message;
  }
  return "returned";
}

const inserts = (table: string) => h.writes.filter((w) => w.table === table && w.op === "insert");

beforeEach(() => {
  h.tables = {};
  h.writes = [];
  h.failInsert = null;
  h.user = { id: "operator-1", email: "operator@example.test" };
  h.admin = true;
  h.rpc.mockReset();
  h.rpc.mockResolvedValue({
    data: { out_result: "initialized", out_payment_country: "US", out_payment_currency: "usd" },
    error: null,
  });
});

describe("admin new studio: what one submission writes", () => {
  it("a US owner gets ONE studio, US/usd recorded before the ONE owner invitation", async () => {
    const out = await run(form());
    expect(out).toMatch(/^REDIRECT \/admin\/studios\/new\?created=studios-1$/);
    expect(inserts("studios")).toHaveLength(1);
    expect(inserts("studios")[0].value).toMatchObject({ owner_email: OWNER, slug: "test-studio-hon87" });
    const order = h.writes.map((w) => w.table);
    expect(order.indexOf("rpc:set_studio_payment_jurisdiction")).toBeLessThan(order.indexOf("pending_invitations"));
    expect(h.rpc).toHaveBeenCalledWith(
      "set_studio_payment_jurisdiction",
      expect.objectContaining({ p_studio_id: "studios-1", p_payment_country: "US", p_payment_currency: "usd" }),
    );
    expect(inserts("pending_invitations")).toHaveLength(1);
    expect(inserts("pending_invitations")[0].value).toMatchObject({ studio_id: "studios-1", email: OWNER, role: "owner" });
  });

  it("a currency the server did not confirm deletes the studio and invites no one", async () => {
    h.rpc.mockResolvedValue({
      data: { out_result: "initialized", out_payment_country: "US", out_payment_currency: "cad" },
      error: null,
    });
    expect(await run(form())).toMatch(/error=.*payment%20country/);
    expect(inserts("pending_invitations")).toHaveLength(0);
    expect(h.tables.studios ?? []).toHaveLength(0);
  });

  it("an unsupported country is refused before any write", async () => {
    expect(await run(form({ payment_country: "GB" }))).toMatch(/error=/);
    expect(h.writes).toHaveLength(0);
  });

  it("'set up payments later' records no currency (the owner has no jurisdiction row yet)", async () => {
    await run(form({ payment_country: "" }));
    expect(inserts("studios")).toHaveLength(1);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("a failed invitation deletes the studio it just created", async () => {
    h.failInsert = "pending_invitations";
    expect(await run(form())).toMatch(/error=/);
    expect(h.tables.studios ?? []).toHaveLength(0);
  });

  it("a second submission for an owner with a pending invitation creates nothing (mixed case)", async () => {
    h.tables.pending_invitations = [{ id: "i1", email: "New.Owner@Example.test", status: "pending" }];
    expect(await run(form({ slug: "another-slug" }))).toMatch(/error=.*pending%20invitation/);
    expect(inserts("studios")).toHaveLength(0);
  });

  it("a taken slug creates nothing", async () => {
    h.tables.studios = [{ id: "s0", slug: "test-studio-hon87" }];
    expect(await run(form())).toMatch(/error=.*already%20taken/);
    expect(inserts("studios")).toHaveLength(0);
  });

  it("a non-operator is refused before any write", async () => {
    h.admin = false;
    expect(await run(form())).toBe("Not authorized.");
    expect(h.writes).toHaveLength(0);
  });
});
