import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
const STUDIO_ID = "44444444-4444-4444-8444-444444444444";
const DECLINE_COUNT_READ = "id,entry_id,declined_at";
const isSummaryRead = (q: QueryShape) => q.table === "new_client_waitlist_invitations" && q.filters.some((f) => f[0] === "gte" && f[1] === "issued_at");
const ENTRY_COLUMNS =
  "id,name,email,phone,joined_at,status,source,joined_at_provenance," +
  "sms_consent_at,sms_consent_source,sms_consent_given_on,sms_opted_out_at";
const USER_ID = "55555555-5555-4555-8555-555555555555";
const SLUG = "queue-studio";
type QueryShape = {
  clientId: number;
  table: string;
  columns: string;
  options: Record<string, unknown>;
  filters: Array<[string, string, unknown]>;
  orders: Array<[string, { ascending?: boolean } | undefined]>;
  limit: number | null;
  range: [number, number] | null;
};
type RpcCall = { fn: string; args: Record<string, unknown> };
const queries: QueryShape[] = [];
const clientInstances: number[] = [];
function entriesQuery(): QueryShape {
  const q = queries.find((x) => x.table === "new_client_waitlist_entries");
  if (!q) throw new Error("the page issued no new_client_waitlist_entries read");
  return q;
}
const rpcCalls: RpcCall[] = [];
const userRpcCalls: RpcCall[] = [];
const summaryRpc: { error: null | { code: string } } = { error: null };
const SUMMARY_ROW = { invitations_total: 20, people_invited: 17, booked_linked_live: 5, booked_then_cancelled: 1, converted_unlinked: 1 };
const revalidated: string[] = [];
const consoleErrors: string[] = [];
const consoleWarns: string[] = [];
const scenario = {
  role: "owner" as string,
  userId: USER_ID as string | null,
  rows: [] as Array<Record<string, unknown>>,
  count: null as number | null,
  error: null as { code: string; message: string } | null,
  removeResult: "removed" as string | null,
  removeError: null as { code: string } | null,
  liveInvitations: [] as Array<Record<string, unknown>>,
  studioExpiries: null as Array<Record<string, unknown>> | null,
  studioExpiryCount: null as number | null,
  studioExpiriesError: null as { code: string } | null,
  declinedInvitations: [] as Array<Record<string, unknown>>,
  declinedCount: null as number | null,
  declinedError: null as { code: string } | null,
  declineEntries: [] as Array<Record<string, unknown>>,
  aheadOf: {} as Record<string, number>,
  positionError: null as { code: string } | null,
  contactRows: [] as Array<Record<string, unknown>>,
  redeemedInvitations: [] as Array<Record<string, unknown>>,
  invitationsError: null as { code: string } | null,
  services: [] as Array<Record<string, unknown>>,
  servicesError: null as { code: string } | null,
  sectionTotals: null as Record<string, number> | null,
  allowance: { ok: true, fit: 4, outstanding: 1, open: 3, outstandingScope: "window" } as Record<string, unknown>,
  openRound: null as Record<string, unknown> | null,
  roundsError: null as { code: string } | null,
  extraOpenRound: null as Record<string, unknown> | null,
  roundConsumed: 0 as number | null,
  preferences: [] as Array<Record<string, unknown>>,
  preferencesError: null as { code: string } | null,
  ignoreRange: false,
};
function reset() {
  queries.length = 0;
  clientInstances.length = 0;
  rpcCalls.length = 0;
  userRpcCalls.length = 0;
  summaryRpc.error = null;
  revalidated.length = 0;
  consoleErrors.length = 0;
  consoleWarns.length = 0;
  flash.sets = [];
  flash.value = undefined;
  readback.value = { known: false };
  Object.assign(scenario, {
    role: "owner",
    userId: USER_ID,
    rows: [],
    count: null,
    error: null,
    removeResult: "removed",
    removeError: null,
    liveInvitations: [],
    studioExpiries: null,
    studioExpiryCount: null,
    studioExpiriesError: null,
    declinedInvitations: [],
    declinedCount: null,
    declinedError: null,
    declineEntries: [],
    aheadOf: {},
    positionError: null,
    contactRows: [],
    redeemedInvitations: [],
    invitationsError: null,
    services: [],
    servicesError: null,
    sectionTotals: null,
    preferences: [],
    preferencesError: null,
    allowance: { ok: true, fit: 4, outstanding: 1, open: 3, outstandingScope: "window" },
    openRound: null,
    roundsError: null,
    extraOpenRound: null,
    roundConsumed: 0,
    ignoreRange: false,
  });
  estimateCalls.length = 0;
}
const followUp = vi.hoisted(() => ({
  attention: null as unknown,
  declined: null as unknown,
  replies: null as unknown,
  followUps: null as unknown,
  scoped: {} as Record<string, unknown>,
  scopedCalls: [] as string[],
}));
vi.mock("@/lib/waitlist/followups-owner", async (orig) => {
  const a = await orig<typeof import("@/lib/waitlist/followups-owner")>();
  return { ...a, readFollowUps: vi.fn(async (...args: Parameters<typeof a.readFollowUps>) => {
    const inv = args[2];
    if (inv) {
      followUp.scopedCalls.push(inv);
      return (followUp.scoped[inv] as Awaited<ReturnType<typeof a.readFollowUps>> | undefined) ?? { kind: "ok" as const, rows: [] };
    }
    return (followUp.followUps as Awaited<ReturnType<typeof a.readFollowUps>> | null) ?? a.readFollowUps(...args);
  }) };
});
vi.mock("@/lib/waitlist/needs-attention", async (orig) => {
  const a = await orig<typeof import("@/lib/waitlist/needs-attention")>();
  return { ...a, loadNeedsAttention: vi.fn(async (...args: Parameters<typeof a.loadNeedsAttention>) =>
    (followUp.attention as Awaited<ReturnType<typeof a.loadNeedsAttention>> | null) ?? a.loadNeedsAttention(...args)) };
});
vi.mock("@/lib/waitlist/declined-attention", async (orig) => {
  const a = await orig<typeof import("@/lib/waitlist/declined-attention")>();
  return { ...a, loadDeclinedAttention: vi.fn(async (...args: Parameters<typeof a.loadDeclinedAttention>) =>
    (followUp.declined as Awaited<ReturnType<typeof a.loadDeclinedAttention>> | null) ?? a.loadDeclinedAttention(...args)) };
});
vi.mock("@/lib/waitlist/times-feedback-owner", async (orig) => {
  const a = await orig<typeof import("@/lib/waitlist/times-feedback-owner")>();
  return { ...a, countTimesFeedback: vi.fn(async (...args: Parameters<typeof a.countTimesFeedback>) =>
    (followUp.replies as Awaited<ReturnType<typeof a.countTimesFeedback>> | null) ?? a.countTimesFeedback(...args)) };
});
const admissionHolder = vi.hoisted(() => ({ stored: null as string | null, rule: "absent" as "applied" | "absent" | "error" }));
vi.mock("@/lib/booking/new-client-admission", async (orig) => {
  const actual =
    await orig<typeof import("@/lib/booking/new-client-admission")>();
  return {
    ...actual,
    getNewClientAdmissionMode: vi.fn(async (studio: { slug: string | null }) =>
      actual.resolveAdmission({
        storedMode: admissionHolder.stored,
        storedSetAt: admissionHolder.stored ? "2026-09-01T00:00:00.000Z" : null,
        readFailed: false,
        studioSlug: studio.slug,
      }),
    ),
    studioIsInWaitlistMode: vi.fn(async (studio: { slug?: string | null }) => {
      const a = actual.resolveAdmission({
        storedMode: null,
          storedSetAt: null,
        readFailed: false,
        studioSlug: studio?.slug ?? null,
      });
      return a.ok && a.mode === "waitlist";
    }),
  };
});
const estimateCalls: unknown[] = [];
vi.mock("@/app/(app)/settings/waitlist/window-capacity-actions", () => ({
  estimateWindowCapacityAction: async (input: unknown) => {
    estimateCalls.push(input);
    return scenario.allowance;
  },
}));
vi.mock("next/cache", () => ({
  revalidatePath: (p: string) => revalidated.push(p),
}));
const flash: { sets: Array<{ name: string; value: string }>; value: string | undefined } = { sets: [], value: undefined };
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: (name: string, value: string) => {
      flash.sets.push({ name, value });
    },
    get: (name: string) =>
      name === "hone_waitlist_notice" && flash.value !== undefined ? { name, value: flash.value } : undefined,
  }),
}));
async function expectNoticeRedirect(run: Promise<unknown>, key: string) {
  await expect(run).rejects.toThrow(/^NEXT_REDIRECT:\/waitlist$/);
  expect(flash.sets).toEqual([{ name: "hone_waitlist_notice", value: key }]);
}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  },
}));
const readback: { value: { known: true; status: string | null } | { known: false } } = {
  value: { known: false },
};
vi.mock("@/lib/waitlist/entry-status-readback", () => ({
  readEntryStatus: async () => readback.value,
}));
vi.mock("@/lib/supabase/queries", () => {
  const identity = async () => ({
    practitioner: { id: "prac-1", role: scenario.role, user_id: scenario.userId },
    studio: { id: STUDIO_ID, slug: SLUG, name: "Queue Studio", timezone: "America/Toronto" },
  });
  return {
    getCurrentPractitionerWithStudio: identity,
    requirePractitionerWithStudio: identity,
  };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const clientId = clientInstances.length;
    clientInstances.push(clientId);
    return {
    from(table: string) {
      const shape: QueryShape = {
        clientId,
        table,
        columns: "",
        options: {},
        filters: [],
        orders: [],
        limit: null,
        range: null,
      };
      const settle = () => {
        queries.push(shape);
        const filterVal = (op: string, col: string) =>
          shape.filters.find((f) => f[0] === op && f[1] === col)?.[2];
        if (table === "services") {
          return scenario.servicesError
            ? { data: null, error: scenario.servicesError }
            : { data: scenario.services, error: null };
        }
        if (table === "studio_waitlist_admission_rounds") {
          if (scenario.roundsError) return { data: null, error: scenario.roundsError };
          const rows = [scenario.openRound, scenario.extraOpenRound].filter(Boolean);
          return { data: rows, error: null };
        }
        if (table === "new_client_waitlist_entry_preferences") {
          return scenario.preferencesError
            ? { data: null, error: scenario.preferencesError }
            : { data: scenario.preferences, error: null };
        }
        if (table === "new_client_waitlist_invitations" && shape.columns === DECLINE_COUNT_READ) {
          if (scenario.declinedError) return { data: null, count: null, error: scenario.declinedError };
          const scoped =
            shape.filters.some((f) => f[0] === "eq" && f[1] === "studio_id" && f[2] === STUDIO_ID) &&
            shape.filters.some((f) => f[0] === "not" && f[1] === "declined_at");
          const src = scoped ? scenario.declinedInvitations : [];
          const rows = src.slice(0, Math.min(shape.limit ?? 1000, 1000));
          return { data: rows, count: shape.options.count === "exact" ? (scenario.declinedCount ?? src.length) : null, error: null };
        }
        if (table === "new_client_waitlist_entries" && shape.options.head === true && shape.filters.some((f) => f[0] === "or")) {
          const orFilter = String(shape.filters.find((f) => f[0] === "or")?.[2] ?? "");
          const entryId = orFilter.match(/id\.lt\.([^)]+)\)/)?.[1] ?? "";
          if (scenario.positionError) return { data: null, count: null, error: scenario.positionError };
          return { data: null, count: scenario.aheadOf[entryId] ?? 0, error: null };
        }
        if (table === "new_client_waitlist_entries" && (shape.columns === "id,name,status,joined_at" || shape.columns === "id,email,phone")) {
          const ids = (shape.filters.find((f) => f[0] === "in" && f[1] === "id")?.[2] ?? []) as string[];
          const src = shape.columns === "id,name,status,joined_at" ? scenario.declineEntries : scenario.contactRows;
          return { data: src.filter((r) => ids.includes(r.id as string)), error: null };
        }
        if (table === "new_client_waitlist_invitations") {
          if (scenario.invitationsError) {
            return { data: null, error: scenario.invitationsError };
          }
          const asksRedeemed = shape.filters.some((f) => f[0] === "not");
          if (!asksRedeemed && !shape.filters.some((f) => f[0] === "in")) {
            if (scenario.studioExpiriesError) return { data: null, count: null, error: scenario.studioExpiriesError };
            const isNull = (c: string) => shape.filters.some((f) => f[0] === "is" && f[1] === c && f[2] === null);
            const scoped =
              shape.filters.some((f) => f[0] === "eq" && f[1] === "studio_id" && f[2] === STUDIO_ID) &&
              ["redeemed_at", "expired_at", "released_at", "declined_at"].every(isNull);
            const src = scoped ? (scenario.studioExpiries ?? scenario.liveInvitations) : [];
            const rows = src.slice(0, Math.min(shape.limit ?? 1000, 1000)).map((r) => ({ expires_at: r.expires_at }));
            const count = shape.options.count === "exact" ? (scoped ? (scenario.studioExpiryCount ?? src.length) : 0) : null;
            return { data: rows, count, error: null };
          }
          return {
            data: asksRedeemed ? scenario.redeemedInvitations : scenario.liveInvitations,
            error: null,
          };
        }
        const status = filterVal("eq", "status");
        const matching =
          typeof status === "string"
            ? scenario.rows.filter((r) => r.status === status)
            : scenario.rows;
        const total =
          scenario.sectionTotals && typeof status === "string"
            ? (scenario.sectionTotals[status] ?? matching.length)
            : scenario.count !== null && matching.length > 0
              ? scenario.count
              : matching.length;
        if (shape.options.head === true) {
          return {
            data: null,
            count: scenario.error ? null : total,
            error: scenario.error,
          };
        }
        const rows = shape.range
          ? scenario.ignoreRange
            ? matching.slice(0, shape.range[1] - shape.range[0] + 1)
            : matching.slice(shape.range[0], shape.range[1] + 1)
          : matching;
        return {
          data: scenario.error ? null : rows,
          count: scenario.error ? null : total,
          error: scenario.error,
        };
      };
      const builder = {
        select(columns: string, options: Record<string, unknown> = {}) {
          shape.columns = columns;
          shape.options = options;
          return builder;
        },
        eq(column: string, value: unknown) {
          shape.filters.push(["eq", column, value]);
          return builder;
        },
        in(column: string, values: unknown) {
          shape.filters.push(["in", column, values]);
          return builder;
        },
        is(column: string, value: unknown) {
          shape.filters.push(["is", column, value]);
          return builder;
        },
        gte(column: string, value: unknown) {
          shape.filters.push(["gte", column, value]);
          return builder;
        },
        gt(column: string, value: unknown) {
          shape.filters.push(["gt", column, value]);
          return builder;
        },
        lte(column: string, value: unknown) {
          shape.filters.push(["lte", column, value]);
          return builder;
        },
        or(expression: string) {
          shape.filters.push(["or", "", expression]);
          return builder;
        },
        not(column: string, op: string, value: unknown) {
          shape.filters.push(["not", column, `${op}:${String(value)}`]);
          return builder;
        },
        order(column: string, options?: { ascending?: boolean }) {
          shape.orders.push([column, options]);
          return builder;
        },
        limit(n: number) {
          shape.limit = n;
          return builder;
        },
        range(from: number, to: number) {
          shape.range = [from, to];
          return builder;
        },
        then(resolve: (v: unknown) => unknown) {
          return Promise.resolve(settle()).then(resolve);
        },
      };
      return builder;
    },
    async rpc(fn: string, args: Record<string, unknown>) {
      userRpcCalls.push({ fn, args });
      return summaryRpc.error ? { data: null, error: summaryRpc.error } : { data: [SUMMARY_ROW], error: null };
    },
    };
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      throw new Error(`the waitlist action must not touch tables directly: ${table}`);
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "waitlist_closed_invited_booking_enabled") {
        if (admissionHolder.rule === "applied") return { data: true, error: null };
        return { data: null, error: { code: admissionHolder.rule === "absent" ? "PGRST202" : "XX000", message: "x" } };
      }
      rpcCalls.push({ fn, args });
      if (fn === "read_waitlist_admission_round_consumed") {
        return scenario.roundConsumed === null
          ? { data: null, error: { code: "42501" } }
          : { data: scenario.roundConsumed, error: null };
      }
      if (scenario.removeError) return { data: null, error: scenario.removeError };
      return { data: scenario.removeResult, error: null };
    },
  }),
}));
const { default: WaitlistSettingsPage } = await import(
  "@/app/(app)/settings/waitlist/page"
);
const { removeWaitlistEntryAction } = await import(
  "@/app/(app)/settings/waitlist/actions"
);
const render = async (
  searchParams: { tab?: string | string[]; section?: string | string[]; page?: string | string[]; view?: string | string[]; dpage?: string | string[] } = {},
) =>
  renderToStaticMarkup(
    await WaitlistSettingsPage({ searchParams: Promise.resolve(searchParams) }),
  );
function entry(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "entry-1",
    name: "Jo Smith",
    email: "jo@example.com",
    phone: "555 0100",
    joined_at: "2026-08-20T09:00:00.000Z",
    status: "waiting",
    source: "public_booking",
    joined_at_provenance: "form",
    sms_consent_at: null,
    sms_consent_source: null,
    sms_consent_given_on: null,
    sms_opted_out_at: null,
    ...overrides,
  };
}
let errSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  reset();
  errSpy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
    consoleErrors.push(a.map(String).join(" "));
  });
  warnSpy = vi.spyOn(console, "warn").mockImplementation((...a: unknown[]) => {
    consoleWarns.push(a.map(String).join(" "));
  });
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-23T09:00:00.000Z"));
});
afterEach(() => {
  vi.useRealTimers();
  errSpy.mockRestore();
  warnSpy.mockRestore();
});
describe("authority", () => {
  it("a NON-OWNER sees a denial card and no contact details", async () => {
    scenario.role = "practitioner";
    scenario.rows = [entry()];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain("Only studio owners can see the new-client waitlist.");
    expect(html).not.toContain("jo@example.com");
    expect(html).not.toContain("Jo Smith");
    expect(queries).toHaveLength(0);
  });
});
describe("the query the page asks", () => {
  beforeEach(() => {
    scenario.rows = [entry()];
    scenario.count = 1;
  });
  it("is ONE bounded, studio-scoped, status-scoped, ordered read", async () => {
    await render();
    const pageReads = queries.filter((x) => x.table === "new_client_waitlist_entries" && x.columns !== "id,name" && x.columns !== "id,name,released_at");
    expect(pageReads).toHaveLength(5);
    expect(queries.filter((x) => x.table === "new_client_waitlist_entries" && x.columns === "id,name")).toHaveLength(1);
    const q = pageReads.find((x) =>
      x.filters.some((f) => f[0] === "eq" && f[1] === "status" && f[2] === "waiting"),
    )!;
    expect(q).toBeTruthy();
    expect(q.table).toBe("new_client_waitlist_entries");
    expect(q.filters).toEqual([
      ["eq", "studio_id", STUDIO_ID],
      ["eq", "status", "waiting"],
    ]);
    expect(q.range).toEqual([0, 99]);
    expect(q.limit).toBeNull();
  });
  it("orders oldest-first with a deterministic id tie-break", async () => {
    await render();
    expect(entriesQuery().orders).toEqual([
      ["joined_at", { ascending: true }],
      ["id", { ascending: true }],
    ]);
  });
  it("asks for an EXACT count, not an inferred one", async () => {
    await render();
    expect(entriesQuery().options).toEqual({ count: "exact", head: false });
  });
  it("selects only the columns it renders — no `*`", async () => {
    await render();
    expect(entriesQuery().columns).toBe(ENTRY_COLUMNS);
    expect(entriesQuery().columns).not.toContain("*");
  });
  it("is issued through the RLS-scoped user client, never the service-role client", async () => {
    await render();
    const src = readFileSync(
      path.resolve(__dirname, "../../../app/(app)/settings/waitlist/page.tsx"),
      "utf8",
    );
    expect(src).not.toContain("createAdminClient");
    expect(src).toContain('from "@/lib/supabase/server"');
  });
});
describe("the count is authoritative", () => {
  it("reports the TOTAL waiting, not the size of the capped page", async () => {
    scenario.rows = Array.from({ length: 100 }, (_, i) =>
      entry({ id: `entry-${i}`, name: `Person ${i}`, email: `p${i}@example.com` }),
    );
    scenario.count = 140;
    const html = await render();
    expect(html).toMatch(/Waitlist entries:\s*<[^>]*>140</);
    expect(html).toContain("Showing the first 100 of 140, in queue order.");
    expect(html).toContain('data-testid="waitlist-section-all-waiting"');
    expect(html).toContain('href="/waitlist?section=waiting"');
  });
});
describe("a failed load is never shown as an empty queue", () => {
  it("says the list could not be loaded, and logs without PII", async () => {
    scenario.error = { code: "42501", message: "permission denied for table" };
    const html = await render();
    expect(html).toContain("could not be loaded");
    expect(html).not.toContain("Nobody is waiting");
    expect(html).not.toMatch(/Waitlist entries:\s*<[^>]*>0</);
    const line = consoleErrors.find((l) => l.includes("waitlist_queue_load_failed"));
    expect(line).toBeDefined();
    expect(JSON.parse(line!)).toMatchObject({ studioId: STUDIO_ID, code: "42501" });
  });
});
describe("rendered rows", () => {
  it("preserves the server's order in the DOM", async () => {
    scenario.rows = [
      entry({ id: "a", name: "Oldest", email: "oldest@example.com" }),
      entry({ id: "b", name: "Newest", email: "newest@example.com" }),
    ];
    scenario.count = 2;
    const html = await render();
    expect(html.indexOf("Oldest")).toBeLessThan(html.indexOf("Newest"));
  });
  describe("the Invite-to-book service selector", () => {
    const service = (over: Record<string, unknown> = {}) => ({
      id: "svc-1",
      name: "Consultation",
      modality: "consultation",
      active: true,
      ...over,
    });
    const withWaitingRow = () => {
      scenario.rows = [entry({ status: "waiting" })];
      scenario.count = 1;
    };
    it("offers an ACTIVE new-client-bookable consultation", async () => {
      withWaitingRow();
      scenario.services = [service({ id: "svc-live", name: "Initial consultation" })];
      const html = await render();
      expect(html).toContain("Initial consultation");
      expect(html).toContain('value="svc-live"');
    });
    it("does NOT offer an INACTIVE consultation", async () => {
      withWaitingRow();
      scenario.services = [
        service({ id: "svc-archived", name: "Archived consultation", active: false }),
      ];
      const html = await render();
      expect(html).not.toContain("svc-archived");
      expect(html).not.toContain("Archived consultation");
    });
    it("scopes the read to THIS studio", async () => {
      withWaitingRow();
      scenario.services = [service()];
      await render();
      const read = queries.find((c) => c.table === "services");
      expect(read, "the page must read services for the composer").toBeDefined();
      expect(read!.filters).toContainEqual(["eq", "studio_id", STUDIO_ID]);
      expect(read!.columns).toContain("active");
    });
  });
  it("an unreadable estimate says so and never shows a number", async () => {
    scenario.services = [{ id: "svc-live", name: "Initial consultation", modality: "consultation", active: true }];
    scenario.rows = [entry()];
    scenario.count = 1;
    scenario.allowance = { ok: false };
    const html = await render();
    expect(html).toContain('data-testid="allowance-unavailable"');
    expect(html).not.toContain('data-testid="allowance-headline"');
    expect(html).not.toContain('data-testid="row-allowance"');
  });
  it("opens no round and offers no capacity control (the round is plumbing)", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    await render();
    expect(rpcCalls.filter((c) => c.fn === "open_new_client_waitlist_admission_round")).toHaveLength(0);
  });
});
describe("removal", () => {
  it("goes through the command with a SERVER-DERIVED tenant and actor", async () => {
    const fd = new FormData();
    fd.set("entry_id", "entry-1");
    await expectNoticeRedirect(removeWaitlistEntryAction(fd), "remove.removed");
    expect(rpcCalls).toEqual([
      {
        fn: "remove_new_client_waitlist_entry",
        args: {
          p_studio_id: STUDIO_ID,
          p_entry_id: "entry-1",
          p_actor_user_id: USER_ID,
        },
      },
    ]);
    expect(revalidated).toEqual(["/waitlist"]);
  });
  it("refuses a NON-OWNER before the command is called", async () => {
    scenario.role = "practitioner";
    const fd = new FormData();
    fd.set("entry_id", "entry-1");
    await expect(removeWaitlistEntryAction(fd)).rejects.toThrow(
      "Only studio owners can change the waitlist.",
    );
    expect(rpcCalls).toHaveLength(0);
  });
  it("the browser cannot supply a studio, actor or role", async () => {
    const fd = new FormData();
    fd.set("entry_id", "entry-1");
    fd.set("studio_id", "attacker-studio");
    fd.set("p_studio_id", "attacker-studio");
    fd.set("actor_user_id", "attacker-user");
    fd.set("role", "owner");
    await expectNoticeRedirect(removeWaitlistEntryAction(fd), "remove.removed");
    expect(rpcCalls[0].args).toEqual({
      p_studio_id: STUDIO_ID,
      p_entry_id: "entry-1",
      p_actor_user_id: USER_ID,
    });
  });
  const deployedRemovalCodes = (): string[] => {
    const sql = readFileSync(
      path.join(process.cwd(), "supabase/migrations/0188_new_client_waitlist_invitations.sql"),
      "utf8",
    );
    const bodyOf = (fn: string) => {
      const at = sql.indexOf(`create or replace function public.${fn}`);
      expect(at, `${fn} is not defined in 0188`).toBeGreaterThan(-1);
      return sql.slice(at, sql.indexOf("$$;", at));
    };
    const remove = bodyOf("remove_new_client_waitlist_entry");
    const owner = bodyOf("new_client_waitlist_resolve_owner");
    return [
      ...new Set([
        ...[...remove.matchAll(/return '([a-z_]+)'/g)].map((m) => m[1]),
        ...[...owner.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]).filter((c) => c !== "ok"),
      ]),
    ].sort();
  };
  it("every refusal is either mapped to copy, or deliberately generic", async () => {
    const GENERIC = "Could not remove that entry. Please try again.";
    const DELIBERATELY_GENERIC = new Set(["invalid_input"]);
    const NOTICED = new Set(["already_removed", "not_found", "not_removable", "release_required"]);
    for (const code of deployedRemovalCodes()) {
      if (code === "removed") continue;
      reset();
      scenario.removeResult = code;
      const fd = new FormData();
      fd.set("entry_id", "entry-1");
      const error = await removeWaitlistEntryAction(fd).then(
        () => null,
        (e: Error) => e,
      );
      expect(error, `${code} did not refuse`).not.toBeNull();
      if (DELIBERATELY_GENERIC.has(code)) {
        expect(error!.message, `${code} should be deliberately generic`).toBe(GENERIC);
      } else if (NOTICED.has(code)) {
        expect(error!.message, `${code} should redirect with a notice`).toBe("NEXT_REDIRECT:/waitlist");
        expect(flash.sets.at(-1)?.value, `${code} notice key`).toBe(`remove.${code}`);
      } else {
        expect(error!.message, `${code} falls through to the generic error`).not.toBe(GENERIC);
      }
      if (!NOTICED.has(code)) expect(revalidated, `${code} revalidated despite refusing`).toHaveLength(0);
    }
  });
  describe("an UNCERTAIN outcome reads the entry back before any retry is offered", () => {
    const UNCERTAIN: ReadonlyArray<[string, () => void]> = [
      ["an unrecognised code", () => { scenario.removeResult = "some_future_code"; }],
      ["a database error", () => { scenario.removeError = { code: "57014" }; }],
    ];
    for (const [label, arrange] of UNCERTAIN) {
      it(`${label}: the row is already removed -> success notice, no retry`, async () => {
        arrange();
        readback.value = { known: true, status: "removed" };
        const fd = new FormData();
        fd.set("entry_id", "entry-1");
        await expectNoticeRedirect(removeWaitlistEntryAction(fd), "remove.removed");
      });
      it(`${label}: the row is verifiably still there -> the generic error, a retry is honest`, async () => {
        arrange();
        readback.value = { known: true, status: "waiting" };
        const fd = new FormData();
        fd.set("entry_id", "entry-1");
        await expect(removeWaitlistEntryAction(fd)).rejects.toThrow(
          "Could not remove that entry. Please try again.",
        );
      });
      it(`${label}: a read that returns NO status is not a confirmation either -> unconfirmed, no retry`, async () => {
        arrange();
        readback.value = { known: true, status: null };
        const fd = new FormData();
        fd.set("entry_id", "entry-1");
        await expectNoticeRedirect(removeWaitlistEntryAction(fd), "remove.unconfirmed");
      });
    }
  });
  it("a crafted LINK cannot forge a banner: the URL parameter is not read at all", async () => {
    flash.value = undefined;
    for (const forged of ["remove.removed", "release.not_releasable", "<b>owned</b>"]) {
      const html = await render({ notice: forged } as never);
      expect(html, forged).not.toContain('data-testid="lifecycle-notice"');
      expect(html, forged).not.toContain("Removed from the waitlist.");
    }
  });
});
describe("the Settings tab is server-gated", () => {
  it("hiding the TAB never hides the DATA — the page has no flag gate", () => {
    const PAGE = readFileSync(
      path.resolve(__dirname, "../../../app/(app)/settings/waitlist/page.tsx"),
      "utf8",
    );
    expect(PAGE).not.toMatch(/isNewClientWaitlist(Durable)?Enabled/);
  });
});
function actionsFor(html: string): string[] {
  return [...html.matchAll(/data-testid="waitlist-action-([a-z]+)"/g)]
    .map((m) => m[1]!)
    .sort();
}
describe("action visibility follows the row's lifecycle state", () => {
  const CASES: ReadonlyArray<[string, string[]]> = [
    ["waiting", []],
    ["claimed", ["release"]],
    ["invited", ["release"]],
    ["expired", ["requeue"]],
    ["released", ["requeue"]],
  ];
  for (const [status, expected] of CASES) {
    it(`${status} offers exactly ${expected.join(", ") || "nothing"}`, async () => {
      scenario.rows = [entry({ id: `e-${status}`, status })];
      scenario.count = 1;
      scenario.liveInvitations =
        status === "invited"
          ? [
              {
                entry_id: `e-${status}`,
                expires_at: new Date(Date.now() + 86_400_000).toISOString(),
              },
            ]
          : [];
      const html = await render({ section: status });
      expect(rowMarkup(html, `e-${status}`)).not.toBeNull();
      expect(actionsFor(html)).toEqual(expected);
    });
  }
  it("EXPIRE IS NOT CANCELLATION — withheld while the invitation is live", async () => {
    scenario.rows = [entry({ id: "e-live", status: "invited" })];
    scenario.count = 1;
    scenario.liveInvitations = [
      { entry_id: "e-live", expires_at: new Date(Date.now() + 3_600_000).toISOString() },
    ];
    const html = await render({ section: "invited" });
    expect(actionsFor(html)).not.toContain("expire");
    expect(html).not.toContain("Record expired");
    expect(actionsFor(html)).toContain("release");
  });
  it("Record expired appears ONLY once the clock has run out", async () => {
    scenario.rows = [entry({ id: "e-done", status: "invited" })];
    scenario.count = 1;
    scenario.liveInvitations = [
      { entry_id: "e-done", expires_at: new Date(Date.now() - 3_600_000).toISOString() },
    ];
    const html = await render({ section: "invited" });
    expect(actionsFor(html)).toContain("expire");
    expect(html).toContain("Record expired");
  });
  it("WAIT-P1-EXIT — that row is no longer a dead end: it offers Close", async () => {
    scenario.rows = [entry({ id: "e-stuck", status: "invited" })];
    scenario.count = 1;
    scenario.liveInvitations = [];
    scenario.redeemedInvitations = [{ entry_id: "e-stuck" }];
    const html = await render({ section: "invited" });
    expect(actionsFor(html)).toEqual(["close"]);
    expect(html).toContain("Close without booking");
    expect(html).not.toContain("stays here until");
    expect(html).toContain("no booking has been recorded");
  });
  it("WAIT-P1-EXIT — a CLOSED entry cannot go back on the waitlist", async () => {
    scenario.rows = [entry({ id: "e-closed", status: "released" })];
    scenario.count = 1;
    scenario.liveInvitations = [];
    scenario.redeemedInvitations = [{ entry_id: "e-closed" }];
    const html = await render({ section: "released" });
    expect(actionsFor(html)).toEqual([]);
    const row = html.slice(
      html.indexOf('data-entry-id="e-closed"'),
      html.indexOf("</li>", html.indexOf('data-entry-id="e-closed"')),
    );
    expect(row).toContain("used their invitation without booking");
    expect(row, "the ROW still promises a return the command refuses").not.toMatch(
      /back in line/i,
    );
    expect(html).toMatch(/Remove/);
  });
  it("a FAILED invitation read withholds the control and SAYS it could not check", async () => {
    scenario.rows = [entry({ id: "e-unknown", status: "invited" })];
    scenario.count = 1;
    scenario.invitationsError = { code: "57014" };
    const html = await render({ section: "invited" });
    expect(actionsFor(html)).not.toContain("expire");
    expect(actionsFor(html)).not.toContain("release");
    expect(html).toContain("could not be");
    expect(html).not.toContain("either way");
  });
  it("the invitation-to-booking summary costs a constant number of reads, whatever the rows: seven head-only counts and one command call", async () => {
    for (const rows of [[entry({ status: "waiting" })], [entry({ id: "e-a", status: "invited" }), entry({ id: "e-b", status: "released" })]]) {
      queries.length = 0;
      rpcCalls.length = 0;
      userRpcCalls.length = 0;
      scenario.rows = rows;
      scenario.count = rows.length;
      await render();
      const reads = queries.filter(isSummaryRead);
      expect(reads).toHaveLength(7);
      for (const q of reads) {
        expect(q.options).toEqual({ count: "exact", head: true });
        expect(q.columns).toBe("id");
        expect(q.filters.some((f) => f[0] === "eq" && f[1] === "studio_id")).toBe(true);
      }
      expect(userRpcCalls.map((c) => c.fn)).toEqual(["waitlist_invitation_booking_counts"]);
      expect(userRpcCalls[0]!.args).toMatchObject({ p_studio_id: STUDIO_ID });
      expect(Object.keys(userRpcCalls[0]!.args).sort()).toEqual(["p_from", "p_studio_id"]);
      expect(rpcCalls.filter((c) => c.fn === "waitlist_invitation_booking_counts")).toHaveLength(0);
    }
  });
  it("the page shows the summary with the command's counts, and Not available for the booked figures when the command fails", async () => {
    scenario.rows = [entry({ status: "waiting" })];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain('data-testid="invitation-booking-summary"');
    expect(html).toMatch(/data-testid="invitation-people">17</);
    expect(html).toMatch(/data-row="booked"[\s\S]*?data-value="5"/);
    expect(html).toContain("Not tracked");
    summaryRpc.error = { code: "PGRST202" };
    consoleErrors.length = 0;
    const failed = await render();
    expect(failed).toContain('data-testid="invitation-booking-unavailable"');
    expect(failed).toMatch(/data-row="booked"[\s\S]*?data-value="unavailable"/);
    expect(failed).toMatch(/data-testid="invitation-people">Not available</);
  });
  it("a busy section cannot crowd another off the page", async () => {
    scenario.rows = [
      ...Array.from({ length: 3 }, (_, i) =>
        entry({ id: `x${i}`, status: "expired", joined_at: "2020-01-01T00:00:00.000Z" }),
      ),
      entry({ id: "held", status: "claimed", joined_at: "2026-08-30T00:00:00.000Z" }),
    ];
    const html = await render();
    expect(html).toContain('data-entry-status="claimed"');
    expect(rowActions(html, "held")).toContain("release");
  });
});
function seedSection(status: string, n: number) {
  return Array.from({ length: n }, (_, i) =>
    entry({
      id: `${status}-${i + 1}`,
      name: `Person ${i + 1}`,
      email: `p${i + 1}@example.com`,
      status,
      joined_at: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString(),
    }),
  );
}
function rowMarkup(html: string, entryId: string): string | null {
  const attr = html.indexOf(`data-entry-id="${entryId}"`);
  if (attr === -1) return null;
  const start = html.lastIndexOf("<li", attr);
  const rowAndRest = html.slice(start);
  let depth = 0;
  for (const tag of rowAndRest.matchAll(/<\/?li\b[^>]*>/g)) {
    depth += tag[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return rowAndRest.slice(0, tag.index + tag[0].length);
  }
  throw new Error("Unclosed waitlist row");
}
function rowActions(html: string, entryId: string): string[] {
  const markup = rowMarkup(html, entryId);
  return markup === null ? [] : actionsFor(markup);
}
function readFor(status: string) {
  return queries.find(
    (q) =>
      q.table === "new_client_waitlist_entries" &&
      q.filters.some((f) => f[0] === "eq" && f[1] === "status" && f[2] === status),
  )!;
}
describe("a section past one page is navigable, not truncated", () => {
  it("REQ 1-4 — entry 150 is reached, and RELEASE IS ON ITS OWN ROW", async () => {
    scenario.rows = seedSection("claimed", 150);
    const html = await render({ section: "claimed", page: "2" });
    const row = rowMarkup(html, "claimed-150");
    expect(row, "entry 150 is not on the page at all").not.toBeNull();
    expect(row).toContain(">Person 150<");
    expect(row).toContain('data-entry-status="claimed"');
    expect(rowActions(html, "claimed-150")).toContain("release");
    expect(row).toContain('name="entry_id" value="claimed-150"');
    expect(row).not.toContain(">Person 149<");
    expect(row).not.toContain(">Person 101<");
    expect(html).toContain("Showing 101–150 of 150.");
    expect(readFor("claimed").range).toEqual([100, 199]);
  });
  it("REQ 9 — a focused page changes no authority boundary", async () => {
    scenario.rows = seedSection("claimed", 150);
    await render({ section: "claimed", page: "2" });
    expect(readFor("claimed").filters).toEqual([
      ["eq", "studio_id", STUDIO_ID],
      ["eq", "status", "claimed"],
    ]);
    expect(readFor("claimed").columns).toBe(ENTRY_COLUMNS);
  });
});
describe("the focused view keeps the headline honest", () => {
  it("counts the WHOLE queue, not the group being viewed", async () => {
    scenario.rows = [...seedSection("claimed", 150), ...seedSection("waiting", 7)];
    const html = await render({ section: "claimed", page: "2" });
    expect(html).toMatch(/Waitlist entries:\s*<[^>]*>157</);
  });
});
describe("a browser-supplied section or page can never mislead", () => {
  it("an unknown section falls back to Waiting and never reaches a filter", async () => {
    scenario.rows = [...seedSection("claimed", 2), ...seedSection("waiting", 2)];
    const html = await render({ section: "converted' or 1=1--" });
    expect(html).toContain('data-view="waiting"');
    expect(html).toContain('data-entry-status="claimed"');
    expect(html).toContain('data-entry-status="waiting"');
    const statuses = queries
      .filter((q) => q.table === "new_client_waitlist_entries" && q.columns !== "id,name" && q.columns !== "id,name,released_at")
      .map((q) => q.filters.find((f) => f[0] === "eq" && f[1] === "status")?.[2]);
    expect(statuses).toEqual(["waiting", "claimed", "invited", "expired", "released"]);
  });
});
describe("WAIT-04A — what the queue may claim about a row", () => {
  it("an UNKNOWN join date renders no date and no wait — 0193's rule, enforced", async () => {
    scenario.rows = [
      entry({
        source: "legacy_import",
        joined_at_provenance: "unknown",
        joined_at: "2026-09-16T12:00:00.000Z",
      }),
    ];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain('data-testid="joined-unknown"');
    expect(html).not.toContain('data-testid="joined-known"');
    const card = html.match(/<li[^>]*data-entry-id="entry-1"[\s\S]*?<\/li>/)?.[0];
    expect(card, "the row did not render").toBeTruthy();
    expect(card!).not.toContain("Joined ");
    expect(card!).not.toContain("2026-09-16");
    expect(card!).not.toMatch(/\b2026\b/);
    expect(card!).toContain("Join date unknown");
    expect(html).toContain("Jo Smith");
    expect(html).toContain("Invite to book");
  });
  it("an unrecognised provenance fails to UNKNOWN, never to a confident date", async () => {
    scenario.rows = [entry({ source: "legacy_import", joined_at_provenance: "from_the_future" })];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain('data-testid="joined-unknown"');
  });
});
describe("WAIT-04A — stated availability", () => {
  it("reads preferences with the page's OWN client, scoped to the studio AND the listed rows", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    await render();
    const read = queries.find((q) => q.table === "new_client_waitlist_entry_preferences");
    expect(read, "the page issued no preferences read").toBeTruthy();
    const queueRead = queries.find((q) => q.table === "new_client_waitlist_entries");
    expect(read!.clientId).toBe(queueRead!.clientId);
    expect(read!.columns).toBe("entry_id,preference,confirmed_at");
    expect(read!.filters).toContainEqual(["eq", "studio_id", STUDIO_ID]);
    expect(read!.filters.some((f) => f[0] === "in" && f[1] === "entry_id")).toBe(true);
  });
  it("a FAILED preferences read says nothing, rather than 'not recorded'", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    scenario.preferencesError = { code: "42501" };
    const html = await render();
    expect(html).not.toContain('data-testid="availability-unrecorded"');
    expect(html).not.toContain('data-testid="availability-current"');
    expect(html).toContain("Jo Smith");
    expect(consoleErrors.join("\n")).toContain("waitlist_preferences_load_failed");
  });
});
describe("0208 — each row states its SMS standing, as recorded", () => {
  const standing = (row: string) =>
    row.match(/data-testid="sms-consent-status"[^>]*>([^<]*)</)?.[1] ?? null;
  const rowOf = async (over: Record<string, unknown>) => {
    scenario.rows = [entry({ id: "e-sms", ...over })];
    scenario.count = 1;
    const row = rowMarkup(await render(), "e-sms");
    expect(row, "the row must render").not.toBeNull();
    return row!;
  };
  it("a row with a mobile and no consent offers the recording form, nothing preselected", async () => {
    const row = await rowOf({});
    expect(standing(row)).toBe("Texts: no consent on record");
    expect(row).toContain('data-testid="sms-consent-form"');
    expect(row).toMatch(/<input type="hidden" name="entry_id" value="e-sms"\/>/);
    const form = row.match(/<form\b[^>]*data-testid="sms-consent-form"[\s\S]*?<\/form>/)?.[0] ?? "";
    expect(form).toContain('name="sms_consent_attest"');
    expect(form).toContain('name="sms_consent_date_known"');
    expect(form).not.toMatch(/\bchecked\b/);
    expect(form).not.toContain('name="sms_consent_given_on"');
  });
  it("STOP wins: an opted-out row says so and offers no form, even with consent on record", async () => {
    const row = await rowOf({
      sms_consent_at: "2026-08-20T09:00:00.000Z",
      sms_consent_source: "public_form",
      sms_opted_out_at: "2026-08-21T09:00:00.000Z",
    });
    expect(standing(row)).toBe("Texts: opted out (replied STOP)");
    expect(row).not.toContain('data-testid="sms-consent-form"');
    expect(row).not.toMatch(/agreed/);
  });
  it("the person's own Yes reads as theirs, on the studio's calendar day", async () => {
    const row = await rowOf({
      sms_consent_at: "2026-08-21T02:30:00.000Z",
      sms_consent_source: "public_form",
    });
    expect(standing(row)).toBe("Texts: agreed on the waitlist form on Aug 20, 2026");
    expect(row).not.toContain('data-testid="sms-consent-form"');
  });
  it("a studio-recorded consent says so, with the day they agreed, unshifted", async () => {
    const row = await rowOf({
      sms_consent_at: "2026-08-22T15:00:00.000Z",
      sms_consent_source: "practitioner",
      sms_consent_given_on: "2026-03-01",
    });
    expect(standing(row)).toBe(
      "Texts: consent recorded by the studio on Aug 22, 2026 · they agreed on Mar 1, 2026 · not used for texts: they need to opt in themselves",
    );
    expect(row).not.toContain('data-testid="sms-consent-form"');
  });
  it("an unknown agreement day is stated as unknown, never as the recording day", async () => {
    const row = await rowOf({
      sms_consent_at: "2026-08-22T15:00:00.000Z",
      sms_consent_source: "practitioner",
      sms_consent_given_on: null,
    });
    expect(standing(row)).toBe(
      "Texts: consent recorded by the studio on Aug 22, 2026 · they agreed on a day not known · not used for texts: they need to opt in themselves",
    );
  });
});
describe("owner follow-up cards render with ZERO active entries (Codex P2)", () => {
  afterEach(() => {
    followUp.attention = followUp.declined = followUp.replies = null;
    followUp.scoped = {};
    followUp.scopedCalls = [];
    vi.unstubAllEnvs();
  });
  const empty = () => {
    scenario.rows = [];
    scenario.count = 0;
  };
  it("keeps a direct link to follow-ups when the waiting list is empty", async () => {
    followUp.attention = { kind: "ok", total: 1, shown: [{ id: "a", name: "A" }] };
    empty();
    const html = await render();
    expect(html).toContain("Nobody is waiting right now");
    expect(html).toMatch(/href="\/waitlist\?tab=responses"/);
    const followUps = await render({ tab: "responses" });
    expect(followUps).toMatch(/data-workspace-section="responses"[\s\S]*?id="follow-up"/);
    expect(followUps).toContain("Needs your attention (1)");
  });
});
describe("each active invitation shows its exact expiry and the time left", () => {
  const at = (iso: string) => new Date(iso).toISOString();
  it("THE SUMMARY IS STUDIO-WIDE: an earlier expiry OFF this page is the next one, and is counted", async () => {
    scenario.rows = [entry({ id: "e-on-page", status: "invited" })];
    scenario.count = 150;
    scenario.liveInvitations = [{ entry_id: "e-on-page", expires_at: at("2026-08-28T09:00:00Z") }];
    scenario.studioExpiries = [
      { expires_at: at("2026-08-28T09:00:00Z") },
      { expires_at: at("2026-08-23T11:00:00Z") },
      { expires_at: at("2026-08-23T20:00:00Z") },
    ];
    const html = await render({ section: "invited" });
    const summary = html.match(/data-testid="invitation-expiry-summary"[^>]*>(.*?)<\/p>/s)?.[1] ?? "";
    expect(summary).toContain("in 2 h.");
    expect(summary).toContain("2 expire within 24 hours");
    const reads = queries.filter((q) => q.table === "new_client_waitlist_invitations" && q.columns === "expires_at");
    expect(reads).toHaveLength(1);
    expect(reads[0]!.options).toEqual({ count: "exact" });
    expect(reads[0]!.limit).toBe(1000);
    expect(reads[0]!.filters.some((f) => f[0] === "in")).toBe(false);
    expect(reads[0]!.filters.find((f) => f[0] === "eq" && f[1] === "studio_id")?.[2]).toBe(STUDIO_ID);
    for (const col of ["redeemed_at", "expired_at", "released_at", "declined_at"]) {
      expect(reads[0]!.filters.some((f) => f[0] === "is" && f[1] === col), col).toBe(true);
    }
  });
  it("THE API ROW CEILING: 1000 rows back but an exact count of 1500 shows NO summary, never a partial one", async () => {
    scenario.rows = [entry({ id: "e-on-page", status: "invited" })];
    scenario.count = 1;
    scenario.liveInvitations = [{ entry_id: "e-on-page", expires_at: at("2026-08-28T09:00:00Z") }];
    scenario.studioExpiries = Array.from({ length: 1000 }, () => ({ expires_at: at("2026-08-28T09:00:00Z") }));
    scenario.studioExpiryCount = 1500;
    const html = await render({ section: "invited" });
    expect(html).not.toContain("invitation-expiry-summary");
    expect(html).toContain("row-invitation-expiry");
  });
  it("a FAILED summary read shows no summary, logs once, and leaves the per-row lines", async () => {
    scenario.rows = [entry({ id: "e-on-page", status: "invited" })];
    scenario.count = 1;
    scenario.liveInvitations = [{ entry_id: "e-on-page", expires_at: at("2026-08-28T09:00:00Z") }];
    scenario.studioExpiries = [{ expires_at: at("2026-08-23T11:00:00Z") }];
    scenario.studioExpiriesError = { code: "57014" };
    const html = await render({ section: "invited" });
    expect(html).not.toContain("invitation-expiry-summary");
    expect(html).toContain("row-invitation-expiry");
    expect(consoleErrors.filter((l) => l.includes("waitlist_invitation_expiry_summary_read_failed"))).toHaveLength(1);
  });
});
describe("people who declined: the summary count and the declined view", () => {
  beforeEach(() => {
    followUp.scoped = {};
    followUp.scopedCalls = [];
    followUp.followUps = null;
  });
  const dec = (id: string, entryId: string, at: string) => ({ id, entry_id: entryId, declined_at: new Date(at).toISOString() });
  const seed = () => {
    scenario.rows = [entry({ id: "w1", status: "waiting" })];
    scenario.count = 1;
    scenario.declinedInvitations = [
      dec("i3", "e-b", "2026-08-22T10:00:00Z"),
      dec("i2", "e-a", "2026-08-21T10:00:00Z"),
      dec("i1", "e-a", "2026-08-10T10:00:00Z"),
    ];
    scenario.declineEntries = [
      { id: "e-a", name: "Alex Rivers", status: "waiting", joined_at: "2026-07-01T12:00:00+00:00" },
      { id: "e-b", name: "Bo Tanaka", status: "removed", joined_at: "2026-07-02T12:00:00+00:00" },
    ];
    scenario.contactRows = [
      { id: "e-a", email: "alex@example.invalid", phone: "+14165550100" },
      { id: "e-b", email: "bo@example.invalid", phone: null },
    ];
  };

  it.each([
    { params: { tab: "responses" }, ids: [] },
    { params: { view: "declined" }, ids: [] },
    { params: { view: "declined", section: "invited" }, ids: [] },
    { params: {}, ids: ["inv", "rel"] },
    { params: { section: "invited" }, ids: ["inv"] },
    { params: { tab: "history" }, ids: ["rel"] },
  ])("loads row details only for rendered queue sections with $params", async ({ params, ids }) => {
    seed();
    scenario.rows = [
      entry({ id: "inv", status: "invited" }),
      entry({ id: "rel", status: "released" }),
    ];
    scenario.liveInvitations = [{ entry_id: "inv", expires_at: "2026-08-23T11:00:00Z" }];
    const html = await render(params);
    expect(html).toContain('data-testid="invitation-expiry-summary"');
    expect(html).toContain("2 people have declined.");
    if (params.view === "declined") expect(html).toContain("alex@example.invalid");
    expect(["inv", "rel"].filter((id) => rowMarkup(html, id))).toEqual(ids);
    if (!ids.length) {
      const sections = queries.filter((q) => q.columns === ENTRY_COLUMNS && !q.options.head);
      expect(sections).toHaveLength(params.section ? 1 : 5);
    }

    const reads = (columns: string) => queries
      .filter((q) => q.columns === columns)
      .map((q) => q.filters.find(([op, column]) => op === "in" && column === "entry_id")?.[2]);
    const rowReads = ids.length ? [ids] : [];
    expect(reads("entry_id,preference,confirmed_at")).toEqual(rowReads);
    expect(reads("entry_id,expires_at,delivery_disposition")).toEqual(rowReads);
    // The attention card always checks redeemed invitations for the invited group.
    expect(reads("entry_id")).toEqual([["inv"], ...rowReads]);
  });

  it("the summary counts PEOPLE (not invitations), links to the view, and carries no name or contact", async () => {
    seed();
    const html = await render();
    const line = html.match(/data-testid="declined-summary"[^>]*>(.*?)<\/p>/s)?.[1] ?? "";
    expect(line).toContain("2 people have declined.");
    expect(line).toContain('href="/waitlist?view=declined"');
    for (const secret of ["Alex", "Bo Tanaka", "alex@example.invalid", "+14165550100", "bo@example.invalid"]) expect(html, secret).not.toContain(secret);
    expect(html).not.toContain('data-testid="declined-people"');
  });
  it("an UNREADABLE decline read says it could not count, never 0", async () => {
    seed();
    scenario.declinedError = { code: "57014" };
    const html = await render();
    expect(html).toContain("we couldn");
    expect(html).not.toContain("0 people have declined");
    expect(html).not.toContain("declined-view-link");
  });
  it("a response cut at the API's 1000-row ceiling (exact count 1500) shows no count, never a partial one", async () => {
    scenario.rows = [entry({ id: "w1", status: "waiting" })];
    scenario.count = 1;
    scenario.declinedInvitations = Array.from({ length: 1000 }, (_, i) => dec(`i${i}`, `e${i}`, "2026-08-20T10:00:00Z"));
    scenario.declinedCount = 1500;
    const html = await render();
    expect(html).toContain("we couldn");
    expect(html).not.toMatch(/\d+ people have declined/);
  });
  it("contact details are only inside each person's closed 'Contact details' disclosure, and never in the address", async () => {
    seed();
    const html = await render({ view: "declined" });
    const blocks = [...html.matchAll(/<details[^>]*data-testid="declined-contact"[^>]*>([\s\S]*?)<\/details>/g)].map((m) => m[1]!);
    expect(blocks.length).toBe(2);
    expect(blocks.join("")).toContain("alex@example.invalid");
    const outside = html.replace(/<details[^>]*data-testid="declined-contact"[^>]*>[\s\S]*?<\/details>/g, "");
    for (const secret of ["alex@example.invalid", "bo@example.invalid", "+14165550100", "(416) 555-0100"]) expect(outside, secret).not.toContain(secret);
    expect(html).not.toMatch(/<details[^>]*data-testid="declined-contact"[^>]*\sopen/);
    for (const m of outside.matchAll(/href="([^"]*)"/g)) expect(m[1]!, m[1]).not.toMatch(/Alex|Bo%20|alex@|bo@|%40|5550100/);
  });
  describe("ALL recorded declines are reachable by paging, and every per-person read is bounded to ONE page", () => {
    const ids = Array.from({ length: 120 }, (_, i) => `e${String(i).padStart(3, "0")}`);
    const seed120 = () => {
      scenario.rows = [entry({ id: "w1", status: "waiting" })];
      scenario.count = 1;
      scenario.declinedInvitations = ids.map((id, i) => ({ id: `i-${id}`, entry_id: id, declined_at: new Date(Date.UTC(2026, 7, 22, 10, 0, 0) - i * 60_000).toISOString() }));
      scenario.declineEntries = ids.map((id) => ({ id, name: `P ${id}`, status: "waiting", joined_at: "2026-07-01T12:00:00+00:00" }));
    };
    const renderGated = async (searchParams: Parameters<typeof render>[0]) => {
      process.env.WAITLIST_DECLINE_ANSWERS = "1";
      followUp.followUps = { kind: "ok", rows: [] };
      try {
        return await render(searchParams);
      } finally {
        delete process.env.WAITLIST_DECLINE_ANSWERS;
        followUp.followUps = null;
      }
    };
    const rowsIn = (html: string) => [...html.matchAll(/data-entry-id="(e\d+)" data-testid="declined-row"/g)].map((m) => m[1]!);
    const factIds = () => ((queries.find((q) => q.columns === "id,name,status,joined_at")!.filters.find((f) => f[0] === "in" && f[1] === "id")?.[2] ?? []) as string[]);
    it("page 2 shows people 51-100 and page 3 the last 20: every recorded decline is reachable, with each one's date", async () => {
      seed120();
      const p2 = await renderGated({ view: "declined", dpage: "2" });
      expect(rowsIn(p2)).toEqual(ids.slice(50, 100));
      expect(p2).toContain("Showing 51–100 of 120");
      expect(p2).toContain('href="/waitlist?view=declined"');
      expect(p2).toContain('href="/waitlist?view=declined&amp;dpage=3"');
      expect(followUp.scopedCalls.length).toBe(50);
      expect(new Set(followUp.scopedCalls)).toEqual(new Set(ids.slice(50, 100).map((id) => `i-${id}`)));
      expect(factIds()).toEqual(ids.slice(50, 100));
      expect(p2).toContain("Declined Aug 22, 2026");
      followUp.scopedCalls = [];
      const p3 = await renderGated({ view: "declined", dpage: "3" });
      expect(rowsIn(p3)).toEqual(ids.slice(100));
      expect(p3).toContain("Showing 101–120 of 120");
      expect(p3).not.toContain("declined-next");
      expect(followUp.scopedCalls.length).toBe(20);
    });
  });
  describe("the entry link opens the page that CONTAINS the entry", () => {
    const seedLinks = (ahead: Record<string, number>) => {
      seed();
      scenario.declineEntries = [
        { id: "e-a", name: "Alex Rivers", status: "waiting", joined_at: "2026-07-01T12:00:00+00:00" },
        { id: "e-b", name: "Bo Tanaka", status: "invited", joined_at: "2026-07-02T12:00:00+00:00" },
      ];
      scenario.aheadOf = ahead;
    };
    it("exactly 100 ahead is page 2", async () => {
      seedLinks({ "e-a": 100, "e-b": 0 });
      expect(await render({ view: "declined" })).toContain("section=waiting&amp;page=2#entry-e-a");
    });
  });
  it("a non-owner never reaches the view", async () => {
    seed();
    scenario.role = "practitioner";
    const html = await render({ view: "declined" });
    expect(html).not.toContain("declined-people");
    expect(html).not.toContain("Alex Rivers");
  });
  it("RULE: a decline comes only from declined_at; the feature sends nothing and writes nothing", () => {
    const read = readFileSync(path.join(process.cwd(), "lib/waitlist/decline-visibility-read.ts"), "utf8");
    const pure = readFileSync(path.join(process.cwd(), "lib/waitlist/decline-visibility.ts"), "utf8");
    const comp = readFileSync(path.join(process.cwd(), "components/waitlist/declined-section.tsx"), "utf8");
    expect(read).toMatch(/\.not\("declined_at", "is", null\)/);
    const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const t of [code(read), code(pure), code(comp)]) {
      expect(t).not.toMatch(/expired_at|released_at|expires_at/);
      expect(t).not.toMatch(/\.(insert|update|upsert|delete|rpc)\(/);
      expect(t).not.toMatch(/sendEmail|sendSms|resend|twilio|createAdminClient|console\./i);
    }
  });
});

describe("the state of each person reads at a glance", () => {
  const rowOf = (html: string, id: string) => html.split(' id="entry-').find((part) => part.startsWith(`${id}"`)) ?? "";
  const pill = (row: string) => /class="[^"]*rounded-full[^"]*bg-(info|success|warning|danger|status-neutral)-surface[^"]*"[^>]*>([^<]*)</.exec(row)?.slice(1, 3) ?? null;

  it("only the person at the front of the queue is marked Next, and theirs is the primary Invite", async () => {
    scenario.services = [{ id: "svc-live", name: "Initial consultation", modality: "consultation", active: true }];
    scenario.rows = [entry({ id: "e-1" }), entry({ id: "e-2", name: "Ada Quill", joined_at: "2026-08-21T09:00:00.000Z" })];
    scenario.count = 2;
    const html = await render();
    expect(pill(rowOf(html, "e-1"))).toEqual(["info", "Next"]);
    expect(rowOf(html, "e-1")).toMatch(/data-testid="row-invite"[\s\S]*?<summary class="[^"]*bg-accent /);
    expect(pill(rowOf(html, "e-2"))).toBeNull();
    expect(rowOf(html, "e-2")).toMatch(/data-testid="row-invite"[\s\S]*?<summary class="[^"]*bg-surface /);
  });

  it("nobody on a later page is called Next", async () => {
    scenario.rows = Array.from({ length: 100 }, (_, i) => entry({ id: `e-${i}`, name: `Person ${i}` }));
    scenario.count = 250;
    expect(await render({ section: "waiting", page: "2" })).not.toContain(">Next</span>");
  });

  it.each([
    ["a live invitation", { expires_at: "2026-08-28T09:00:00Z" }, "info", "Invited"],
    ["a passed deadline", { expires_at: "2026-08-22T09:00:00Z" }, "warning", "Deadline passed"],
  ])("%s", async (_name, facts, tone, label) => {
    scenario.rows = [entry({ id: "e-1", status: "invited" })];
    scenario.liveInvitations = [{ entry_id: "e-1", ...facts }];
    expect(pill(rowOf(await render({ section: "invited" }), "e-1"))).toEqual([tone, label]);
  });

  it("a used link with no booking needs a person", async () => {
    scenario.rows = [entry({ id: "e-1", status: "invited" })];
    scenario.redeemedInvitations = [{ entry_id: "e-1" }];
    expect(pill(rowOf(await render({ section: "invited" }), "e-1"))).toEqual(["warning", "Needs booking"]);
  });

  it("claims no state when the invitation could not be read", async () => {
    scenario.rows = [entry({ id: "e-1", status: "invited" })];
    scenario.invitationsError = { code: "57014" };
    expect(pill(rowOf(await render({ section: "invited" }), "e-1"))).toBeNull();
  });
});
