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
  log: vi.fn<(entry: Record<string, unknown>) => Promise<void>>(async () => undefined),
  ownerState: { owned_studios: 0, open_attempt: false, paid_attempt: false } as Record<string, unknown> | null,
  ownerStateError: null as { message: string } | null,
  failInsert: null as string | null,
  // 0430's hone_admin_invite_studio_owner: the owner check-and-invite under the owner lock shared with paid provisioning.
  invite: { data: "invited", error: null } as { data: unknown; error: { message: string } | null },
  user: { id: "operator-1", email: "operator@example.test" } as { id: string; email: string } | null,
  admin: true,
  send: vi.fn(async () => ({ data: { id: "email-1" }, error: null })),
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
    upsert: (value: Row, options?: unknown) => {
      h.writes.push({ table, op: "upsert", value: { value, options } });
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

// The welcome email's own commands (0141, 0430). The real send-welcome module runs against them; only the provider is fake.
const WELCOME_RPC: Record<string, (args: Row) => unknown> = {
  owe_studio_welcome_email: () => true,
  claim_welcome_email_attempt: () => "attempt-1",
  record_welcome_email_result: () => true,
  claim_studio_welcome_email: (args) => {
    const studio = (h.tables.studios ?? []).find((s) => s.id === args.p_studio);
    return {
      studio: args.p_studio, studio_name: studio?.name, plan: "studio", source: "admin", recipient: studio?.owner_email,
      owner_name: "Test Owner", invited: true, delivery_key: "key-1", lease: "lease-1",
    };
  },
  freeze_studio_welcome_email: (args) => args.p_payload,
  finish_studio_welcome_email: () => true,
};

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
      if (fn === "hone_owner_signup_state") {
        const r = { data: h.ownerStateError ? null : h.ownerState, error: h.ownerStateError };
        return { single: async () => r, then: (ok: (v: unknown) => unknown) => Promise.resolve(r).then(ok) };
      }
      if (fn === "hone_admin_invite_studio_owner") {
        h.writes.push({ table: "rpc:" + fn, op: "rpc", value: args });
        const r = h.invite;
        if (r.data === "invited") h.writes.push({ table: "pending_invitations", op: "invite", value: args });
        return { then: (ok: (v: unknown) => unknown) => Promise.resolve(r).then(ok) };
      }
      h.writes.push({ table: "rpc:" + fn, op: "rpc", value: args });
      if (fn in WELCOME_RPC) return Promise.resolve({ data: WELCOME_RPC[fn](args as Row), error: null });
      return { single: async () => h.rpc(fn, args) };
    },
  }),
}));
vi.mock("@/lib/admin", () => ({ isAdmin: () => h.admin }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: (e: Record<string, unknown>) => h.log(e) }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "Hone <hello@example.test>",
  getResendTransport: () => ({ emails: { send: h.send } }),
}));

const OWNER = "new.owner@example.test";
// Outside production the welcome email goes only to this provider test domain, so a send here is not refused earlier.
const INBOX = "delivered+new-owner@resend.dev";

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
    billing_arrangement: "pilot_agreement",
    plan: "studio",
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
const invites = () => h.writes.filter((w) => w.table === "pending_invitations" && w.op === "invite");
const welcomeWrites = () => h.writes.filter((w) => w.table.replace("rpc:", "") in WELCOME_RPC);

beforeEach(() => {
  h.tables = {};
  h.writes = [];
  h.failInsert = null;
  h.user = { id: "operator-1", email: "operator@example.test" };
  h.admin = true;
  h.log.mockClear();
  h.ownerState = { owned_studios: 0, open_attempt: false, paid_attempt: false };
  h.ownerStateError = null;
  h.invite = { data: "invited", error: null };
  h.send.mockClear();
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
    // Codex P2 4818364629: the ONE owner invitation comes from the atomic owner check-and-invite, never a direct insert.
    expect(inserts("pending_invitations")).toHaveLength(0);
    expect(invites()).toHaveLength(1);
    expect(invites()[0].value).toEqual({ p_studio: "studios-1", p_email: OWNER, p_display_name: "Test Owner", p_second_studio: false });
  });

  // The form says "Leave off to create the studio silently". An owed row would be sent later by the five-minute job, so
  // with the box off none may be recorded either.
  it("guided onboarding off: the studio and invitation are created, no email is sent and none is owed", async () => {
    expect(await run(form({ owner_email: INBOX }))).toMatch(/created=studios-1$/);
    expect(invites()).toHaveLength(1);
    expect(h.send).not.toHaveBeenCalled();
    expect(welcomeWrites()).toEqual([]);
  });

  it("guided onboarding on: ONE Welcome to Hone email is owed, sent and recorded, after the invitation", async () => {
    expect(await run(form({ owner_email: INBOX, enable_onboarding_v2: "on" }))).toMatch(/created=studios-1$/);
    expect(welcomeWrites().map((w) => [w.table, w.value])).toEqual([
      ["rpc:owe_studio_welcome_email", { p_studio: "studios-1", p_plan: "studio" }],
      ["rpc:claim_studio_welcome_email", { p_studio: "studios-1" }],
      ["rpc:claim_welcome_email_attempt", { p_studio_id: "studios-1" }],
      ["rpc:freeze_studio_welcome_email", expect.objectContaining({ p_studio: "studios-1" })],
      ["rpc:finish_studio_welcome_email", { p_studio: "studios-1", p_lease: "lease-1", p_sent: true }],
      ["rpc:record_welcome_email_result", { p_studio_id: "studios-1", p_attempt_id: "attempt-1", p_status: "sent" }],
    ]);
    const order = h.writes.map((w) => w.table);
    expect(order.indexOf("rpc:owe_studio_welcome_email")).toBeGreaterThan(order.indexOf("pending_invitations"));
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith(
      expect.objectContaining({ to: INBOX, subject: "Welcome to Hone, Test Studio" }),
      { idempotencyKey: "hone-studio-welcome/key-1" },
    );
  });

  it("no studio, no welcome email: a refused or failed setup owes nothing", async () => {
    h.invite = { data: null, error: { message: "invite failed" } };
    await run(form({ enable_onboarding_v2: "on" }));
    h.admin = false;
    await run(form({ enable_onboarding_v2: "on" }));
    expect(welcomeWrites()).toEqual([]);
  });

  it("a currency the server did not confirm deletes the studio and invites no one", async () => {
    h.rpc.mockResolvedValue({
      data: { out_result: "initialized", out_payment_country: "US", out_payment_currency: "cad" },
      error: null,
    });
    expect(await run(form())).toMatch(/error=.*payment%20country/);
    expect(invites()).toHaveLength(0);
    expect(h.writes.map((w) => w.table)).not.toContain("rpc:hone_admin_invite_studio_owner");
    expect(h.tables.studios ?? []).toHaveLength(0);
  });

  it("an unsupported country is refused before any write", async () => {
    expect(await run(form({ payment_country: "GB" }))).toMatch(/error=/);
    expect(h.writes).toHaveLength(0);
  });

  it.each(["", null])("a missing payment country (%j) is refused before any write: no studio without a currency", async (country) => {
    expect(await run(form({ payment_country: country }))).toMatch(/^REDIRECT \/admin\/studios\/new\?error=/);
    expect(h.writes).toHaveLength(0);
  });

  it("Canada records CA/cad; the currency always follows the country", async () => {
    h.rpc.mockResolvedValue({ data: { out_result: "initialized", out_payment_country: "CA", out_payment_currency: "cad" }, error: null });
    await run(form({ payment_country: "CA" }));
    expect(h.rpc).toHaveBeenCalledWith("set_studio_payment_jurisdiction", expect.objectContaining({ p_payment_country: "CA", p_payment_currency: "cad" }));
  });

  it.each([
    ["no billing arrangement", { billing_arrangement: null }],
    ["an unknown billing arrangement", { billing_arrangement: "free_forever" }],
    ["no plan", { plan: null }],
    ["an unknown plan", { plan: "enterprise" }],
  ])("%s is refused before any write", async (_name, over) => {
    expect(await run(form(over))).toMatch(/^REDIRECT \/admin\/studios\/new\?error=/);
    expect(h.writes).toHaveLength(0);
  });

  it("records the explicit billing arrangement and plan with the created studio", async () => {
    await run(form({ billing_arrangement: "complimentary", plan: "solo" }));
    const done = h.log.mock.calls.map((c) => c[0]).find((e) => e.outcome === "succeeded");
    expect(done?.metadata).toMatchObject({ billing_arrangement: "complimentary", plan: "solo", second_studio: false });
  });

  it.each([
    ["an error", { data: null, error: { message: "invite failed" } }],
    ["an answer it does not know", { data: "maybe", error: null }],
    ["a refusal", { data: "refused", error: null }],
  ])("a failed invitation (%s) deletes the studio it just created", async (_label, answer) => {
    h.invite = answer;
    expect(await run(form({ enable_onboarding_v2: "on" }))).toMatch(/error=/);
    expect(h.tables.studios ?? []).toHaveLength(0);
    expect(invites()).toHaveLength(0);
    expect(welcomeWrites()).toEqual([]);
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

// HON-87 (Sam, 6 Dec): a second studio for the same owner is never a side effect. When the email already owns a studio,
// or has an open, held or paid self-serve purchase, the action refuses UNLESS the operator explicitly confirms a second
// studio; with that confirmation it proceeds and records it. There is no permanent one-studio limit.
// The operator picked the studio's timezone on the form, so the owner is not asked to confirm it again in onboarding.
// A paid studio gets no such row (tests/migrations/paid-provisioning-leaves-timezone.test.ts), so its owner still is.
describe("admin new studio: the operator's timezone counts as confirmed", () => {
  const premarks = () => h.writes.filter((w) => w.table === "studio_onboarding" && w.op === "upsert");

  it("marks the new studio's onboarding timezone step done, before the owner is invited", async () => {
    await run(form({ enable_onboarding_v2: "on" }));
    expect(premarks()).toEqual([
      {
        table: "studio_onboarding",
        op: "upsert",
        value: { value: { studio_id: "studios-1", completed_steps: ["timezone"] }, options: { onConflict: "studio_id" } },
      },
    ]);
    const order = h.writes.map((w) => w.table);
    expect(order.indexOf("studio_onboarding")).toBeGreaterThan(order.indexOf("studios"));
    expect(order.indexOf("studio_onboarding")).toBeLessThan(order.indexOf("pending_invitations"));
  });

  it("writes nothing to onboarding when no studio is created", async () => {
    h.failInsert = "studios";
    await run(form());
    h.admin = false;
    await run(form());
    expect(premarks()).toEqual([]);
  });
});

describe("admin new studio: an owner who already has a studio or a purchase", () => {
  it.each([
    ["an owned studio", { owned_studios: 1, open_attempt: false, paid_attempt: false }],
    ["an open Checkout", { owned_studios: 0, open_attempt: true, paid_attempt: false }],
    ["a paid self-serve studio", { owned_studios: 1, open_attempt: false, paid_attempt: true }],
  ])("with %s and no confirmation: refused before any write, saying how to proceed", async (_name, state) => {
    h.ownerState = state;
    const out = await run(form());
    expect(out).toMatch(/^REDIRECT \/admin\/studios\/new\?error=/);
    expect(decodeURIComponent(out)).toMatch(/second studio/i);
    expect(h.writes).toHaveLength(0);
  });

  it.each([
    ["an owned studio", { owned_studios: 1, open_attempt: false, paid_attempt: false }],
    ["an open Checkout", { owned_studios: 0, open_attempt: true, paid_attempt: false }],
  ])("with %s and the explicit confirmation: ONE new studio, recorded as a second studio", async (_name, state) => {
    h.ownerState = state;
    expect(await run(form({ confirm_second_studio: "yes" }))).toMatch(/created=studios-1$/);
    expect(inserts("studios")).toHaveLength(1);
    const done = h.log.mock.calls.map((c) => c[0]).find((e) => e.outcome === "succeeded");
    expect(done?.metadata).toMatchObject({ second_studio: true });
  });

  it("an owner with nothing yet needs no confirmation", async () => {
    expect(await run(form())).toMatch(/created=studios-1$/);
  });

  // Codex P2 4818364629: the page's check above and the invitation are separate requests, so a paid signup can complete in
  // between. The invitation is made under the owner lock that paid provisioning holds, after re-reading what this email
  // owns or is buying (0430). A purchase seen only there refuses the invitation unless the operator confirmed a second
  // studio, and the studio just made is deleted: no second studio as a side effect, no welcome email.
  it("a purchase that appeared after the page's check: the studio just made is deleted and the operator is asked to confirm", async () => {
    h.invite = { data: "needs_confirmation", error: null };
    const out = await run(form({ enable_onboarding_v2: "on" }));
    expect(out).toMatch(/^REDIRECT \/admin\/studios\/new\?error=/);
    expect(decodeURIComponent(out)).toMatch(/second studio/i);
    expect(h.tables.studios ?? []).toHaveLength(0);
    expect(invites()).toHaveLength(0);
    expect(welcomeWrites()).toEqual([]);
    const failed = h.log.mock.calls.map((c) => c[0]).find((e) => e.outcome === "failed");
    expect(failed?.metadata).toMatchObject({ reason: "owner_needs_confirmation" });
  });

  it("the operator's explicit second-studio confirmation is passed to the owner check-and-invite", async () => {
    h.ownerState = { owned_studios: 1, open_attempt: false, paid_attempt: false };
    expect(await run(form({ confirm_second_studio: "yes" }))).toMatch(/created=studios-1$/);
    expect(invites()[0].value).toMatchObject({ p_second_studio: true });
  });

  it("an unreadable owner state fails closed before any write", async () => {
    h.ownerStateError = { message: "db" };
    expect(await run(form())).toMatch(/error=/);
    expect(h.writes).toHaveLength(0);
  });
});
