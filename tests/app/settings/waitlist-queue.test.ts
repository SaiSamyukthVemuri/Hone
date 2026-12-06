import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  INVITE_ADMISSION_CLOSED_BANNER_COPY,
  INVITE_ADMISSION_UNREADABLE_COPY,
  INVITE_CLOSED_INVITED_ONLY_COPY,
} from "@/lib/waitlist/invite-to-book-contract";
import { CAPACITY_EXHAUSTED_COPY } from "@/lib/waitlist/invitation-capacity";
import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import {
  NEW_CLIENT_WAITLIST_SLUGS_ENV,
  NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV,
} from "@/lib/booking/new-client-waitlist";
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
const defaults = () => ({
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
  roundConsumed: 0 as number | null,
  preferences: [] as Array<Record<string, unknown>>,
  preferencesError: null as { code: string } | null,
  ignoreRange: false,
});
const scenario = defaults();
function reset() {
  for (const log of [queries, clientInstances, rpcCalls, userRpcCalls, revalidated, consoleErrors, consoleWarns, estimateCalls]) log.length = 0;
  summaryRpc.error = null;
  flash.sets = [];
  flash.value = undefined;
  readback.value = { known: false };
  Object.assign(scenario, defaults());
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
      queries.push(shape);
      const settle = () => {
        const result = (error: { code: string } | null, data: unknown) => (error ? { data: null, error } : { data, error: null });
        if (table === "services") return result(scenario.servicesError, scenario.services);
        if (table === "studio_waitlist_admission_rounds") return result(null, [scenario.openRound].filter(Boolean));
        if (table === "new_client_waitlist_entry_preferences") return result(scenario.preferencesError, scenario.preferences);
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
          if (scenario.invitationsError) return result(scenario.invitationsError, null);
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
        const status = shape.filters.find((f) => f[0] === "eq" && f[1] === "status")?.[2];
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
        const rows = shape.range
          ? scenario.ignoreRange
            ? matching.slice(0, shape.range[1] - shape.range[0] + 1)
            : matching.slice(shape.range[0], shape.range[1] + 1)
          : matching;
        return {
          data: scenario.error || shape.options.head === true ? null : rows,
          count: scenario.error ? null : total,
          error: scenario.error,
        };
      };
      const filter = (op: string) => (column: string, value: unknown): unknown => {
        shape.filters.push([op, column, value]);
        return builder;
      };
      const builder = {
        select(columns: string, options: Record<string, unknown> = {}) {
          shape.columns = columns;
          shape.options = options;
          return builder;
        },
        eq: filter("eq"),
        in: filter("in"),
        is: filter("is"),
        gte: filter("gte"),
        gt: filter("gt"),
        lte: filter("lte"),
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
const UNKNOWN_IMPORT = { source: "legacy_import", joined_at_provenance: "unknown" };
const service = (over: Record<string, unknown> = {}) => ({
  id: "svc-1",
  name: "Consultation",
  modality: "consultation",
  active: true,
  ...over,
});
const show = (rows: Array<Record<string, unknown>>, searchParams: Parameters<typeof render>[0] = {}) => {
  scenario.rows = rows;
  return render(searchParams);
};
function expectIn(html: string | null | undefined, present: string[], absent: string[] = []) {
  for (const s of present) expect(html, s).toContain(s);
  for (const s of absent) expect(html, s).not.toContain(s);
}
beforeEach(() => {
  reset();
  for (const [level, log] of [["error", consoleErrors], ["warn", consoleWarns]] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => {
      log.push(a.map(String).join(" "));
    });
  }
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-23T09:00:00.000Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
describe("the queue read is owner-only, scoped, and authoritative", () => {
  it.each([
    ["practitioner", false],
    ["owner", true],
  ])("a %s sees the queue and its contact details: %s", async (role, owner) => {
    scenario.role = role;
    const html = await show([entry()]);
    for (const s of ["Jo Smith", "jo@example.com", "555 0100"]) expect(html.includes(s), s).toBe(owner);
    expect(html.includes("Only studio owners can see the new-client waitlist.")).toBe(!owner);
    expect(queries.length > 0).toBe(owner);
    scenario.declinedInvitations = [{ id: "i1", entry_id: "e-a", declined_at: "2026-08-21T10:00:00.000Z" }];
    scenario.declineEntries = [{ id: "e-a", name: "Alex Rivers", status: "waiting", joined_at: "2026-07-01T12:00:00+00:00" }];
    const view = await render({ view: "declined" });
    for (const s of ["declined-people", "Alex Rivers"]) expect(view.includes(s), `the declined view: ${s}`).toBe(owner);
  });
  it("is ONE bounded, studio-scoped, status-scoped, ordered, exact-count read of only the rendered columns, through ONE RLS-scoped user client (P2 4020704242), preferences included", async () => {
    await show([entry()]);
    const pageReads = queries.filter((x) => x.table === "new_client_waitlist_entries" && x.columns !== "id,name" && x.columns !== "id,name,released_at");
    expect(pageReads).toHaveLength(5);
    expect(queries.filter((x) => x.table === "new_client_waitlist_entries" && x.columns === "id,name")).toHaveLength(1);
    const q = entriesQuery();
    expect(q.filters).toEqual([
      ["eq", "studio_id", STUDIO_ID],
      ["eq", "status", "waiting"],
    ]);
    expect(q.range).toEqual([0, 99]);
    expect(q.limit).toBeNull();
    expect(q.orders).toEqual([
      ["joined_at", { ascending: true }],
      ["id", { ascending: true }],
    ]);
    expect(q.options).toEqual({ count: "exact", head: false });
    expect(q.columns).toBe(ENTRY_COLUMNS);
    const src = readFileSync(
      path.resolve(__dirname, "../../../app/(app)/settings/waitlist/page.tsx"),
      "utf8",
    );
    expectIn(src, ['from "@/lib/supabase/server"'], ["createAdminClient"]);
    const read = queries.find((q) => q.table === "new_client_waitlist_entry_preferences");
    expect(read, "the page issued no preferences read").toBeTruthy();
    expect(read!.columns).toBe("entry_id,preference,confirmed_at");
    expect(read!.filters).toContainEqual(["eq", "studio_id", STUDIO_ID]);
    expect(read!.filters.some((f) => f[0] === "in" && f[1] === "entry_id")).toBe(true);
    expect(clientInstances, "the page must build exactly one createClient()").toHaveLength(1);
    const ids = new Set(queries.map((q) => q.clientId));
    expect(ids.size, "every query must come from the one client").toBe(1);
    expect(ids.has(0)).toBe(true);
    expect(queries.some((q) => q.table === "studio_waitlist_admission_rounds")).toBe(false);
    const { createClient } = await import("@/lib/supabase/server");
    await createClient();
    expect(clientInstances, "a second createClient() must be visible to the guard").toHaveLength(2);
  });
  it.each([
    ["waiting", 140],
    ["claimed", 150],
  ])("reports the TOTAL %s, not the size of the capped page, and offers an actionable way to the rest", async (status, n) => {
    const html = await show(seedSection(status, n));
    expect(html).toMatch(new RegExp(`Waitlist entries:\\s*<[^>]*>${n}<`));
    const present = [">Person 1<", ">Person 100<", `Showing the first 100 of ${n}, in queue order.`];
    expectIn(html, [...present, `data-testid="waitlist-section-all-${status}"`, `href="/waitlist?section=${status}"`], [`>Person ${n}<`, "longest-waiting"]);
  });
  it("says nothing about truncation when the page holds everyone, and renders an empty state when nobody is waiting", async () => {
    const one = await show([entry()]);
    queries.length = 0;
    expect(one).toMatch(/Waitlist entries:\s*<[^>]*>1</);
    expectIn(one, [], ["in queue order", "longest-waiting"]);
    const none = await show([]);
    expect(none).toContain("Nobody is waiting right now.");
    expect(none).toMatch(/Waitlist entries:\s*<[^>]*>0</);
    expect(queries.some((q) => q.table === "new_client_waitlist_entry_preferences"), "no row, no preferences read").toBe(false);
  });
  it("a failed load is never shown as an empty queue: it says the list could not be loaded, and logs without PII", async () => {
    scenario.error = { code: "42501", message: "permission denied for table" };
    const html = await render();
    expectIn(html, ["could not be loaded"], ["Nobody is waiting"]);
    expect(html).not.toMatch(/Waitlist entries:\s*<[^>]*>0</);
    const line = consoleErrors.find((l) => l.includes("waitlist_queue_load_failed"));
    expect(line).toBeDefined();
    expect(JSON.parse(line!)).toMatchObject({ studioId: STUDIO_ID, code: "42501" });
  });
});
describe("rendered rows", () => {
  it("rows show their entry, wait and server order, omit a missing phone, and offer only Remove-with-confirmation and the permitted controls", async () => {
    const html = await show([
      entry({ id: "row-a", name: "Oldest", joined_at: "2026-08-20T09:00:00.000Z" }),
      entry({ id: "row-b", name: "Newest", joined_at: "2026-08-23T08:00:00.000Z", phone: null }),
    ]);
    expectIn(html, ['data-entry-id="row-a"', 'data-entry-id="row-b"', "3 days", "Today"]);
    expect(html.indexOf("Oldest")).toBeLessThan(html.indexOf("Newest"));
    expectIn(rowMarkup(html, "row-a"), ["555 0100"]);
    expectIn(rowMarkup(html, "row-b"), ["jo@example.com"], ["555 0100"]);
    const single = await show([entry()]);
    const row = rowMarkup(single, "entry-1");
    expect(row).not.toBeNull();
    expect(row).toContain('<input type="hidden" name="entry_id" value="entry-1"/>');
    const labels = [...row!.matchAll(/<(button|summary)\b[^>]*>([\s\S]*?)<\/\1>/g)].map(
      ([, , content]) => content.replace(/<[^>]+>/g, "").trim(),
    );
    const detailSummary = labels.filter((label) => label.includes("View details for Jo Smith"));
    expect(detailSummary).toHaveLength(1);
    expect(labels.filter((label) => label !== detailSummary[0]).sort()).toEqual([
      "Cancel",
      "Confirm removal",
      "Invite to book Jo Smith",
      "Record",
      "Record SMS consent for Jo Smith",
      "Record consent",
      "Remove",
      "Send invitation",
    ]);
    expect(row).not.toMatch(/\bclaim/i);
    expect(row).not.toMatch(/<a\s/);
  });
  describe("the Invite-to-book service selector", () => {
    it.each([
      [{ id: "svc-live", name: "Initial consultation" }, true],
      [{ id: "svc-archived", name: "Archived consultation", active: false }, false],
      [{ id: "svc-treatment", name: "Laser treatment", modality: "treatment" }, false],
      [{ id: "svc-dead", name: "Retired facial", modality: "treatment", active: false }, false],
      [{ id: "svc-null", name: "Unknown state", active: null }, false],
    ])("offers %o only when it is an ACTIVE consultation, failing closed: %s", async (over, offered) => {
      scenario.services = [service(over)];
      const html = await show([entry()]);
      expect(html.includes(over.id)).toBe(offered);
      expect(html.includes(over.name)).toBe(offered);
      if (offered) expect(html).toContain(`value="${over.id}"`);
    });
    it("scopes the read to THIS studio, and an UNREADABLE service list leaves nothing sendable", async () => {
      scenario.services = [service()];
      await show([entry()]);
      const read = queries.find((c) => c.table === "services");
      expect(read, "the page must read services for the composer").toBeDefined();
      expect(read!.filters).toContainEqual(["eq", "studio_id", STUDIO_ID]);
      expect(read!.columns).toContain("active");
      scenario.servicesError = { code: "PGRST500" };
      expectIn(await show([entry()]), ["Invite to book"], ['value="svc-']);
    });
  });
  describe("row layout: the composer is a full-width band, not part of the controls column", () => {
    const divEnd = (html: string, start: number): number => {
      let depth = 0;
      for (const m of html.slice(start).matchAll(/<div\b|<\/div>/g)) {
        depth += m[0] === "</div>" ? -1 : 1;
        if (depth === 0) return start + m.index! + m[0].length;
      }
      throw new Error("unbalanced <div>");
    };
    const LONG_NAME = "Alexandria-Bartholomew Montgomery-Featherstonehaugh the Third";
    const LONG_EMAIL = "alexandria.bartholomew.montgomery.featherstonehaugh.the.third@a-very-long-subdomain.example.invalid";
    it("shows the joined date and availability at a glance and keeps contact details inside the disclosure", async () => {
      const html = await show([entry(), entry({ id: "imported", ...UNKNOWN_IMPORT })]);
      const summaryFor = (id: string) =>
        rowMarkup(html, id)?.match(/<details[^>]*data-testid="waitlist-entry-details"[^>]*><summary[^>]*>([\s\S]*?)<\/summary>/)?.[1];
      expectIn(summaryFor("entry-1"), ["Aug 20, 2026", "Not stated"], ["jo@example.com"]);
      expectIn(summaryFor("imported"), ["Join date unknown"], ["Aug 20"]);
    });
    it.each([
      { open: 3, direct: true },
      { open: 0, direct: false },
    ])("keeps the composer reachable when the studio has $open invitations available", async ({ open, direct }) => {
      scenario.services = [service()];
      scenario.allowance = { ok: true, fit: open, outstanding: 0, open, outstandingScope: "window" };
      const row = rowMarkup(await show([entry()]), "entry-1");
      expect(row).toContain('data-testid="row-invite"');
      expect(row?.includes('aria-hidden="true">Invite</span>')).toBe(direct);
      expect(row?.includes("hidden peer-open/entry:block")).toBe(!direct);
      expect(row?.includes("open:block")).toBe(!direct);
    });
    it("the composer sits outside a fixed controls column, long text wraps in its own column, and a row with no composer has the same two bands", async () => {
      scenario.services = [service()];
      const html = await show([entry({ name: LONG_NAME, email: LONG_EMAIL })]);
      const at = html.indexOf('data-testid="row-controls"');
      expect(at, "the controls column is not rendered").toBeGreaterThan(-1);
      const start = html.lastIndexOf("<div", at);
      const end = divEnd(html, start);
      expectIn(html.slice(start, end), ["Remove"], ['data-testid="row-invite"', "composer"]);
      expect(html.indexOf('data-testid="row-invite"')).toBeGreaterThan(end);
      expectIn(html.slice(start, html.indexOf(">", start) + 1), ["sm:w-56", "min-w-0"], ["sm:w-auto"]);
      const li = html.slice(html.indexOf("<li"), html.indexOf(">", html.indexOf("<li")) + 1);
      expectIn(li, ["flex-col"], ["sm:flex-row"]);
      expect(html.slice(html.indexOf("<li"), at)).toContain("sm:flex-row");
      const name = html.indexOf(LONG_NAME);
      expectIn(html.slice(html.lastIndexOf("<span", name), name), ["break-words", "min-w-0", "overflow-wrap:anywhere"]);
      const email = html.indexOf(LONG_EMAIL);
      expect(html.slice(html.lastIndexOf("<p", email), email)).toContain("break-all");
      expectIn(await show([entry({ status: "released" })], { section: "released" }), ['data-testid="row-controls"'], ['data-testid="row-invite"']);
    });
  });
  it("promises no queue position or capacity, nor when or whether anyone is contacted", async () => {
    const html = await show([entry()]);
    expect(html).not.toMatch(/guarantee|reserved|your turn|estimated wait/i);
    const OWNER_CAPACITY_COPY = [
      "We couldn't prepare invitations just now. Please try again.",
      CAPACITY_EXHAUSTED_COPY,
      "We couldn't check your invitation capacity just now. Reload the page before inviting.",
    ];
    let queueOnly = html;
    for (const panel of [
      /<section[^>]*data-testid="invitation-allowance"[\s\S]*?<\/section>/,
      /<section[^>]*data-testid="add-to-waitlist"[\s\S]*?<\/section>/,
      /<span[^>]*data-testid="row-allowance"[\s\S]*?<\/span>/g,
    ]) {
      queueOnly = queueOnly.replace(panel, "");
    }
    expect(queueOnly, "the add/import panel was not excised").not.toContain("add-to-waitlist");
    for (const c of OWNER_CAPACITY_COPY) queueOnly = queueOnly.split(c).join("");
    expect(queueOnly, "the owner panel was not excised").not.toContain("invitation-allowance");
    expect(queueOnly).toContain("Invite to book");
    for (const forbidden of [/position/i, /\brank/i, /capacity/i]) {
      expect(queueOnly, `forbidden vocabulary: ${forbidden}`).not.toMatch(forbidden);
    }
  });
  it("shows the default-window allowance above the list and by each invite, with no forecast; MATRIX 12 — no round or capacity vocabulary leaks", async () => {
    scenario.services = [service({ id: "svc-live", name: "Initial consultation" })];
    scenario.allowance = { ok: true, fit: 5, outstanding: 2, open: 3, outstandingScope: "window" };
    const html = await show([entry()]);
    const panel = /<section[^>]*data-testid="invitation-allowance"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
    expect(panel, "the allowance panel did not render").not.toBe("");
    expectIn(panel, ["5 consultation appointments available. You can invite 3 more people.", "Availability can change; invitations don’t reserve appointments."]);
    expect(panel).not.toMatch(/<input/);
    for (const forbidden of [/position/i, /\brank/i, /spots? left/i, /estimated/i, /your turn/i, /admission round/i]) {
      expect(panel, `allowance panel forecast: ${forbidden}`).not.toMatch(forbidden);
    }
    expectIn(html, [], ["Start inviting", 'data-testid="capacity-allowance"']);
    expect(html.indexOf(">Waitlist</h1>")).toBeLessThan(html.indexOf('data-testid="invitation-allowance"'));
    expect(html.indexOf('data-testid="invitation-allowance"')).toBeLessThan(html.indexOf('data-testid="waitlist-section-waiting"'));
    expect(html).toMatch(/data-testid="row-allowance"[^>]*>You can invite 3 more people</);
    expect(estimateCalls).toEqual([{ serviceId: expect.any(String), windowDays: 14, allowedWeekdays: null }]);
    scenario.services = [service()];
    scenario.allowance = { ok: false };
    expectIn(await show([entry()]), ['data-testid="allowance-unavailable"'], ['data-testid="allowance-headline"', 'data-testid="row-allowance"']);
    for (const round of [
      null,
      { id: "round-a", allowance: 1, opened_at: "2026-09-10T00:00:00.000Z" },
    ]) {
      for (const used of [0, 1]) {
        reset();
        scenario.openRound = round;
        scenario.roundConsumed = used;
        const html = (await show([entry()])).toLowerCase();
        const leaks = ["no_admission_round", "admission_round_full", "round_already_open", "no_round_open"];
        expectIn(html, [], [...leaks, "admission round", "studio_waitlist_admission_rounds"]);
        expect(rpcCalls.filter((c) => c.fn === "open_new_client_waitlist_admission_round")).toHaveLength(0);
      }
    }
  });
});
describe("removal", () => {
  const removeEntry = (extra: Record<string, string> = {}) => {
    const fd = new FormData();
    fd.set("entry_id", "entry-1");
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    return removeWaitlistEntryAction(fd);
  };
  it("goes through the command with a SERVER-DERIVED tenant and actor the browser cannot supply", async () => {
    const hostile = { studio_id: "attacker-studio", p_studio_id: "attacker-studio", actor_user_id: "attacker-user", role: "owner" };
    await expectNoticeRedirect(removeEntry(hostile), "remove.removed");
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
  it.each([
    ["practitioner", USER_ID, "entry-1", "Only studio owners can change the waitlist."],
    ["owner", null, "entry-1", "Could not identify the signed-in practitioner."],
    ["owner", USER_ID, null, "Missing waitlist entry."],
  ])("refuses role %s, user %s, entry %s before the command is called", async (role, userId, entryId, message) => {
    scenario.role = role;
    scenario.userId = userId;
    const fd = new FormData();
    if (entryId) fd.set("entry_id", entryId);
    await expect(removeWaitlistEntryAction(fd)).rejects.toThrow(message);
    expect(rpcCalls).toHaveLength(0);
  });
  const REFUSALS: Record<string, string> = {
    not_found: "That waitlist entry no longer exists.",
    already_removed: "That entry has already been removed.",
    release_required: "That entry has been claimed or invited. Release it before removing it.",
    not_removable: "That person is already a client. Converted entries stay in waitlist history.",
    not_owner: "Only studio owners can change the waitlist.",
    not_a_member: "Only studio owners can change the waitlist.",
    invalid_input: "Could not remove that entry. Please try again.",
  };
  const STALE = new Set(["not_found", "already_removed", "release_required", "not_removable"]);
  it("the deployed command's result vocabulary is exactly what this action expects", () => {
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
    const deployed = new Set([
      ...[...remove.matchAll(/return '([a-z_]+)'/g)].map((m) => m[1]),
      ...[...owner.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]).filter((c) => c !== "ok"),
    ]);
    expect([...deployed].sort()).toEqual(["removed", ...Object.keys(REFUSALS)].sort());
  });
  it.each(Object.entries(REFUSALS))("every refusal is mapped: a stale `%s` redirects with its notice and the page shows it, any other is thrown as is: %s", async (code, message) => {
    scenario.removeResult = code;
    if (!STALE.has(code)) {
      await expect(removeEntry()).rejects.toThrow(new Error(message));
      expect(revalidated, `${code} revalidated despite refusing`).toHaveLength(0);
      return;
    }
    await expectNoticeRedirect(removeEntry(), `remove.${code}`);
    expect(revalidated).toEqual(["/waitlist"]);
    expect(consoleErrors).toHaveLength(0);
    const line = consoleWarns.find((l) => l.includes("waitlist_remove_failed"));
    expect(JSON.parse(line!)).toMatchObject({ studioId: STUDIO_ID, outcome: code });
    expect(line).not.toContain("jo@example.com");
    flash.value = flash.sets[0]!.value;
    expect(await render()).toContain(message);
  });
  describe("an UNCERTAIN outcome reads the entry back before any retry is offered", () => {
    const UNCERTAIN: ReadonlyArray<[string, Partial<typeof scenario>]> = [
      ["an unrecognised code", { removeResult: "some_future_code" }],
      ["a database error", { removeError: { code: "57014" } }],
    ];
    for (const [label, over] of UNCERTAIN) {
      it.each([
        ["already removed", { known: true, status: "removed" }, "remove.removed", "Removed from the waitlist."],
        ["read with NO status", { known: true, status: null }, "remove.unconfirmed", "We could not confirm whether that entry was removed."],
        ["unreadable", { known: false }, "remove.unconfirmed", "We could not confirm whether that entry was removed."],
      ] as const)(`${label}: a row that is %s gets its notice and is offered no retry`, async (_, value, key, copy) => {
        Object.assign(scenario, over);
        readback.value = value;
        await expectNoticeRedirect(removeEntry(), key);
        flash.value = key;
        const html = await render();
        expect(html).toContain(copy);
        expect(html).not.toMatch(/try again\./i);
      });
      it(`${label}: the row is verifiably still there -> the generic error, a retry is honest, and it is logged as a fault`, async () => {
        Object.assign(scenario, over);
        readback.value = { known: true, status: "waiting" };
        await expect(removeEntry()).rejects.toThrow("Could not remove that entry. Please try again.");
        expect(consoleErrors.some((l) => l.includes("waitlist_remove_failed"))).toBe(true);
      });
    }
  });
  it("a removal notice renders from the fixed table only, in its own style; a hand-edited value or a crafted LINK shows nothing", async () => {
    flash.value = "remove.removed";
    const ok = await render();
    expectIn(ok, ["Removed from the waitlist."], ["Nothing was changed"]);
    expect(ok).toMatch(/data-tone="success"[^>]*emerald/);
    flash.value = "release.not_releasable";
    const refusal = await render();
    expect(refusal).toMatch(/data-tone="refusal"[^>]*amber/);
    expect(refusal).not.toContain("emerald-300");
    flash.value = "<b>owned</b>";
    expectIn(await render(), [], ["owned", 'data-testid="lifecycle-notice"']);
    flash.value = undefined;
    for (const forged of ["remove.removed", "release.not_releasable", "<b>owned</b>"]) {
      expectIn(await render({ notice: forged } as never), [], ['data-testid="lifecycle-notice"', "Removed from the waitlist."]);
    }
  });
});
describe("the Settings tab is server-gated", () => {
  const LAYOUT = readFileSync(
    path.resolve(__dirname, "../../../lib/settings/nav-registry.ts"),
    "utf8",
  );
  it("is owner-only, needs the DURABLE COMMIT PATH or an active queue for the SERVER-RESOLVED studio, and BOTH runtime flags are required", async () => {
    expect(LAYOUT).toMatch(
      /const waitlistLive = newClientWaitlistCommitIsDurable\(admission, ctx\.studio\.slug\);/,
    );
    expect(LAYOUT).toMatch(
      /return \(\s*\n\s*waitlistLive \|\|\s*\n\s*\(await hasActiveWaitlistEntries\(await createClient\(\), ctx\.studio\.id\)\)\s*\n\s*\);/,
    );
    expect(LAYOUT).toMatch(/label: "Waitlist",\s*\n\s*href: WAITLIST_PATH,/);
    expectIn(LAYOUT, ["getNewClientAdmissionMode(ctx.studio)"], ["isNewClientWaitlistEnabled", "isNewClientWaitlistDurableEnabled"]);
    expect(LAYOUT).not.toMatch(/searchParams|useSearchParams|props\.slug/);
    expect(LAYOUT).toMatch(/href: WAITLIST_PATH,\s*\n\s*roles: OWNER,\s*\n\s*visibleWhen: waitlistVisible/);
    expect(LAYOUT).toMatch(/if \(ctx\.role !== "owner"\) return false;/);
    const { isNewClientWaitlistEnabled, isNewClientWaitlistDurableEnabled } =
      await import("@/lib/booking/new-client-waitlist");
    try {
      for (const [gate, durable, shown, label] of [
        [undefined, undefined, false, "neither flag"],
        [SLUG, undefined, false, "gate only — the queue is still the inbox"],
        [undefined, SLUG, false, "durable only — new clients book normally again"],
        [` ${SLUG.toUpperCase()} `, SLUG, true, "both, with trim + case folding"],
        [` ${SLUG.toUpperCase()} `, `${SLUG}-archive`, false, "exact match only — no prefix or suffix"],
      ] as const) {
        vi.stubEnv(NEW_CLIENT_WAITLIST_SLUGS_ENV, gate);
        vi.stubEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, durable);
        expect(isNewClientWaitlistEnabled(SLUG) && isNewClientWaitlistDurableEnabled(SLUG), label).toBe(shown);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
function actionsFor(html: string): string[] {
  return [...html.matchAll(/data-testid="waitlist-action-([a-z]+)"/g)]
    .map((m) => m[1]!)
    .sort();
}
describe("action visibility follows the row's lifecycle state", () => {
  const invitedRow = (id: string) => [entry({ id, status: "invited" })];
  for (const [status, expected] of [
    ["waiting", []],
    ["claimed", ["release"]],
    ["invited", ["release"]],
    ["expired", ["requeue"]],
    ["released", ["requeue"]],
  ] as const) {
    it(`${status} offers exactly ${expected.join(", ") || "nothing"}`, async () => {
      scenario.liveInvitations = status === "invited" ? liveInvitationFor(`e-${status}`) : [];
      const html = await show([entry({ id: `e-${status}`, status })], { section: status });
      expect(rowMarkup(html, `e-${status}`)).not.toBeNull();
      expect(actionsFor(html)).toEqual(expected);
      expect(html).not.toContain("Record expired");
    });
  }
  it("EXPIRE IS NOT CANCELLATION — Record expired appears ONLY once the clock has run out", async () => {
    scenario.liveInvitations = [{ entry_id: "e-inv", expires_at: new Date(Date.now() - 3_600_000).toISOString() }];
    const html = await show(invitedRow("e-inv"), { section: "invited" });
    expect(actionsFor(html)).toContain("expire");
    expect(html).toContain("Record expired");
  });
  it("WAIT-P1-EXIT — a REDEEMED invitation offers Close, a CLOSED entry cannot go back, and the mixed Released SECTION never instructs", async () => {
    scenario.redeemedInvitations = [{ entry_id: "e-used" }];
    const html = await show(invitedRow("e-used"), { section: "invited" });
    expect(actionsFor(html)).toEqual(["close"]);
    expectIn(html, ["has been used", "Close without booking", "no booking has been recorded"], ["stays here until", "row-invitation-expiry"]);
    scenario.redeemedInvitations = [{ entry_id: "e-shut" }];
    const released = await show([
      entry({ id: "e-plain", status: "released", name: "Plain Person" }),
      entry({ id: "e-shut", status: "released", name: "Shut Person" }),
    ], { section: "released" });
    const head = released.slice(
      released.indexOf('data-testid="waitlist-section-released"'),
      released.indexOf("<ul"),
    );
    expect(head, "the section still instructs, above a group it cannot speak for").not.toMatch(
      /back in line|return them/i,
    );
    expect(rowActions(released, "e-plain")).toEqual(["requeue"]);
    expect(rowMarkup(released, "e-plain")).toMatch(/back in line/i);
    expect(rowMarkup(released, "e-plain")).not.toContain("used their invitation without booking");
    expect(released).toContain("Return them to it to put them back in line");
    expect(rowActions(released, "e-shut")).toEqual([]);
    expect(rowMarkup(released, "e-shut")).toMatch(/used their invitation without booking/i);
    expect(rowMarkup(released, "e-shut"), "the ROW still promises a return the command refuses").not.toMatch(/back in line/i);
    expect(rowMarkup(released, "e-shut")).toMatch(/Remove/);
  });
  it("a FAILED invitation read withholds the control; the booking summary costs seven head-only counts and one command call, and says Not available on failure", async () => {
    scenario.invitationsError = { code: "57014" };
    const html = await show(invitedRow("e-unknown"), { section: "invited" });
    expect(actionsFor(html)).not.toContain("expire");
    expect(actionsFor(html)).not.toContain("release");
    expectIn(html, ["could not be checked"], ["either way", "row-invitation-expiry", "invitation-expiry-summary"]);
    for (const rows of [[entry({ status: "waiting" })], [entry({ id: "e-a", status: "invited" }), entry({ id: "e-b", status: "released" })]]) {
      reset();
      await show(rows);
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
    const summaryHtml = await show([entry()]);
    expectIn(summaryHtml, ['data-testid="invitation-booking-summary"', "Not tracked"]);
    expect(summaryHtml).toMatch(/data-testid="invitation-people">17</);
    expect(summaryHtml).toMatch(/data-row="booked"[\s\S]*?data-value="5"/);
    summaryRpc.error = { code: "PGRST202" };
    const failed = await render();
    expect(failed).toContain('data-testid="invitation-booking-unavailable"');
    expect(failed).toMatch(/data-row="booked"[\s\S]*?data-value="unavailable"/);
    expect(failed).toMatch(/data-testid="invitation-people">Not available</);
    expectIn(summaryHtml, ["0 people have declined."], ["declined-view-link"]);
  });
  const notWindowReads = new Set(["expires_at", DECLINE_COUNT_READ]);
  it.each([
    ["waiting", 0, {}, [] as string[]],
    ["invited", 3, { section: "invited" }, [] as string[]],
    ["released", 2, { section: "released" }, ["entry_id,declined_at"]],
  ])("the invitation window is read ONLY for rows whose controls depend on it: a %s row costs %i unordered reads", async (status, n, searchParams, ignored) => {
    await show([entry({ status })], searchParams);
    const invitationReads = queries.filter((q) => q.table === "new_client_waitlist_invitations" && !notWindowReads.has(q.columns) && !ignored.includes(q.columns) && !isSummaryRead(q));
    expect(invitationReads).toHaveLength(n);
    for (const q of invitationReads) expect(q.orders).toEqual([]);
    expect(queries.filter((q) => q.table === "new_client_waitlist_invitations" && q.columns === "expires_at")).toHaveLength(1);
  });
  it("CLAIM NEXT IS GONE in every queue shape (NON-VACUITY: the queue renders); a busy section crowds no other; each section reports its OWN total", async () => {
    for (const rows of [
      [entry({ id: "c1", status: "claimed" })],
      [entry({ id: "w1", status: "waiting" })],
      [entry({ id: "c1", status: "claimed" }), entry({ id: "w1", status: "waiting" })],
      Array.from({ length: 30 }, (_, i) => entry({ id: `w${i}`, status: "waiting" })),
    ]) {
      expectIn(await show(rows), [], ["Claim next", "Claim the next", 'name="count"']);
    }
    const html = await show([entry({ id: "w1", status: "waiting", name: "Still Here" })]);
    expect(html).toContain(">Still Here<");
    expect(html).toMatch(/Waitlist entries:\s*<[^>]*>1</);
    const busy = await show([
      ...Array.from({ length: 3 }, (_, i) =>
        entry({ id: `x${i}`, status: "expired", joined_at: "2020-01-01T00:00:00.000Z" }),
      ),
      entry({ id: "held", status: "claimed", joined_at: "2026-08-30T00:00:00.000Z" }),
    ]);
    expect(busy).toContain('data-entry-status="claimed"');
    expect(rowActions(busy, "held")).toContain("release");
    scenario.sectionTotals = { waiting: 250 };
    const own = await show([entry({ id: "w1", status: "waiting" })]);
    expect(own).toMatch(/Waitlist entries:\s*<[^>]*>250</);
    expectIn(own, [">(250)<", "Showing the first 1 of 250, in queue order.", 'href="/waitlist?section=waiting"'], [">(1)<"]);
  });
});
function seedSection(status: string, n: number) {
  return Array.from({ length: n }, (_, i) =>
    entry({
      id: `${status}-${i + 1}`,
      name: `Person ${i + 1}`,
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
  it("REQ 1-4, 8, 9 — entry 150 is reached, RELEASE IS ON ITS OWN ROW, in the database's own scoped order; NEGATIVE CONTROL — that exact assertion goes RED against the pre-fix read", async () => {
    const html = await show(seedSection("claimed", 150), { section: "claimed", page: "2" });
    const row = rowMarkup(html, "claimed-150");
    expect(row, "entry 150 is not on the page at all").not.toBeNull();
    expectIn(row, [">Person 150<", 'data-entry-status="claimed"', 'name="entry_id" value="claimed-150"'], [">Person 149<", ">Person 101<"]);
    expect(rowActions(html, "claimed-150")).toContain("release");
    expect(html).toContain("Showing 101–150 of 150.");
    expect(readFor("claimed").range).toEqual([100, 199]);
    expect(readFor("claimed").orders).toEqual([
      ["joined_at", { ascending: true }],
      ["id", { ascending: true }],
    ]);
    expect(readFor("claimed").filters).toEqual([
      ["eq", "studio_id", STUDIO_ID],
      ["eq", "status", "claimed"],
    ]);
    expect(readFor("claimed").columns).toBe(ENTRY_COLUMNS);
    scenario.ignoreRange = true;
    const preFix = await show(seedSection("claimed", 150), { section: "claimed", page: "2" });
    expect(() =>
      expect(rowActions(preFix, "claimed-150")).toContain("release"),
    ).toThrow();
    expect(rowMarkup(preFix, "claimed-150")).toBeNull();
    expect(rowActions(preFix, "claimed-150")).toEqual([]);
    expect(actionsFor(preFix)).toContain("release");
    expect(preFix).toContain(">Person 1<");
    expect(rowActions(preFix, "claimed-1")).toContain("release");
    expect(actionsFor(await show([], { section: "claimed", page: "1" })), "PROVES THE CONTROL IS ROW-BOUND").not.toContain("release");
  });
  it("THE ROW SLICE ITSELF IS HONEST — it neither spans rows nor invents one", async () => {
    const html = await show([
      entry({ id: "claimed-a", name: "Ada", status: "claimed" }),
      entry({ id: "claimed-b", name: "Bo", status: "claimed" }),
    ]);
    const a = rowMarkup(html, "claimed-a")!;
    const b = rowMarkup(html, "claimed-b")!;
    expectIn(a, [">Ada<", 'name="entry_id" value="claimed-a"'], [">Bo<", 'value="claimed-b"']);
    expectIn(b, [">Bo<"], [">Ada<"]);
    expect(rowActions(html, "claimed-a")).toContain("release");
    expect(rowActions(html, "claimed-b")).toContain("release");
    expect(rowMarkup(html, "claimed-nobody")).toBeNull();
  });
  it.each([
    ["claimed", 250, "3", "release"],
    ["expired", 150, "2", "requeue"],
  ])("REQ 2-4 — the last %s row of %i is reached on page %s and keeps its %s escape", async (status, n, page, action) => {
    const html = await show(seedSection(status, n), { section: status, page });
    const row = rowMarkup(html, `${status}-${n}`);
    expect(row, `entry ${n} is not on the page at all`).not.toBeNull();
    expect(row).toContain(`>Person ${n}<`);
    expect(rowActions(html, `${status}-${n}`)).toContain(action);
    expect(html).toContain(`Showing ${n - 49}–${n} of ${n}.`);
  });
  it("the focused view keeps the headline honest: it counts the WHOLE queue, reads the other sections HEAD-ONLY, and returns to the waiting list through its view link", async () => {
    const html = await show([...seedSection("claimed", 150), ...seedSection("waiting", 7)], { section: "claimed", page: "2" });
    expect(html).toMatch(/Waitlist entries:\s*<[^>]*>157</);
    const reads = queries.filter((q) => q.table === "new_client_waitlist_entries" && q.columns !== "id,name" && q.columns !== "id,name,released_at");
    expect(reads).toHaveLength(5);
    const listed = reads.filter((q) => q.options.head === false);
    expect(listed).toHaveLength(1);
    expect(
      listed[0]!.filters.some((f) => f[0] === "eq" && f[1] === "status" && f[2] === "claimed"),
    ).toBe(true);
    for (const q of reads) expect(q.options.count).toBe("exact");
    expect(html).not.toContain('data-entry-status="waiting"');
    const nav = /<nav[^>]*aria-label="Waitlist views"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1];
    expect(nav).toBeTruthy();
    expect(nav).toMatch(/<a\b[^>]*href="\/waitlist"[^>]*>Waiting</);
  });
  it.each([
    [150, "1", false, true],
    [150, "2", true, false],
    [40, "1", false, false],
  ])("%i rows on page %s: prev link %s, next link %s", async (n, page, prev, next) => {
    const html = await show(seedSection("claimed", n), { section: "claimed", page });
    expect(html.includes('data-testid="waitlist-page-prev"')).toBe(prev);
    expect(html.includes('data-testid="waitlist-page-next"')).toBe(next);
    if (next) expect(html).toContain('href="/waitlist?section=claimed&amp;page=2"');
  });
  it("a browser-supplied section or page never misleads: unknown sections fall back to Waiting, junk pages land on page ONE, repeats take the first", async () => {
    const html = await show([...seedSection("claimed", 2), ...seedSection("waiting", 2)], { section: "converted' or 1=1--" });
    expectIn(html, ['data-view="waiting"', 'data-entry-status="claimed"', 'data-entry-status="waiting"']);
    const statuses = queries
      .filter((q) => q.table === "new_client_waitlist_entries" && q.columns !== "id,name" && q.columns !== "id,name,released_at")
      .map((q) => q.filters.find((f) => f[0] === "eq" && f[1] === "status")?.[2]);
    expect(statuses).toEqual(["waiting", "claimed", "invited", "expired", "released"]);
    expectIn(await render({ section: "removed" }), ['data-view="waiting"', 'data-entry-status="waiting"'], ['data-entry-status="removed"']);
    scenario.rows = seedSection("claimed", 150);
    for (const bad of ["0", "-3", "abc", ""]) {
      const html = await render({ section: "claimed", page: bad });
      expect(html, bad).toContain(">Person 1<");
      expect(html, bad).toContain("Showing 1–100 of 150.");
    }
    const repeated = await render({ section: ["claimed", "waiting"], page: ["2", "9"] });
    expect(repeated).toContain("Showing 101–150 of 150.");
  });
  it("PAST THE END says so, and offers the way back; an EMPTY focused group answers, rather than vanishing", async () => {
    const html = await show(seedSection("claimed", 150), { section: "claimed", page: "7" });
    expectIn(html, ["That page is past the end of this group", 'data-testid="waitlist-page-first"', ">(150)<"], ["Nobody is in this group right now."]);
    expectIn(await show(seedSection("waiting", 3), { section: "released" }), ["Nobody is in this group right now."], ["That page is past the end"]);
  });
});
function liveInvitationFor(entryId: string) {
  return [{ entry_id: entryId, expires_at: new Date(Date.now() + 86_400_000).toISOString() }];
}
function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");
}
describe("claiming is internal and never reaches the screen", () => {
  it("NO section, in any state, renders the word, and a claimed row reads READY TO INVITE", async () => {
    scenario.rows = ["waiting", "claimed", "invited", "expired", "released"].map((status) =>
      entry({ id: `${status}-1`, status }),
    );
    scenario.liveInvitations = liveInvitationFor("invited-1");
    let text = "";
    for (const s of ["waiting", "claimed", "invited", "expired", "released"]) {
      const html = await render({ section: s });
      text += visibleText(html);
      expect(html, s).toContain(`data-testid="waitlist-section-${s}"`);
    }
    expect(text).not.toMatch(/\bclaim/i);
    expect(text).not.toMatch(/\bheld\b/i);
    expect(text).toContain("Ready to invite");
    expect(text).toContain("Waitlist entries");
  });
  it("what each state and control is CALLED: set aside, cancel invitation and return to waitlist keep distinct labels across views", async () => {
    scenario.rows = [
      entry({ id: "c1", status: "claimed" }),
      entry({ id: "i1", status: "invited" }),
      entry({ id: "x1", status: "expired" }),
      entry({ id: "r1", status: "released" }),
    ];
    scenario.liveInvitations = liveInvitationFor("i1");
    const html = await render();
    expect(rowActions(html, "c1")).toContain("release");
    const claimed = rowMarkup(html, "c1")!;
    expectIn(claimed, ["Set aside", 'data-testid="waitlist-action-help-release"', "You can return them to the waitlist later."], ["Return to waitlist", "Cancel invitation"]);
    expect(claimed).not.toMatch(/>Release</);
    const invitedHtml = await render({ section: "invited" });
    expect(rowActions(invitedHtml, "i1")).toContain("release");
    const invited = rowMarkup(invitedHtml, "i1")!;
    expectIn(invited, ["Cancel invitation"], ["Return to waitlist"]);
    expect(invited).not.toMatch(/>Release</);
    expectIn(rowMarkup(await render({ section: "released" }), "r1"), ["Return to waitlist"], ["Set aside"]);
    const history = await render({ tab: "history" });
    for (const id of ["x1", "r1"]) {
      expect(rowActions(history, id), id).toContain("requeue");
      expectIn(rowMarkup(history, id), ["Return to waitlist"], ["Return to queue"]);
    }
  });
  it("the wiring underneath is untouched: both claim server actions still exist and are still exported", async () => {
    const actions = await import("@/app/(app)/settings/waitlist/actions");
    expect(typeof actions.claimWaitlistEntryAction).toBe("function");
    expect(typeof actions.claimNextWaitlistEntriesAction).toBe("function");
  });
});
describe("WAIT-04A — what the queue may claim about a row", () => {
  const joined_at = "2026-09-16T12:00:00.000Z";
  it("a public-form joiner renders a join date AND a wait; an operator-supplied date also says where it came from; a practitioner-added row says who put them there", async () => {
    const html = await show([entry({ joined_at })]);
    expectIn(html, ['data-testid="joined-known"', "Joined"], ['data-testid="joined-note"', 'data-testid="entry-origin"']);
    expect(html).toMatch(/waiting/);
    const operator = await show([
      entry({ source: "legacy_import", joined_at_provenance: "operator_supplied", joined_at: "2025-03-04T09:00:00.000Z" }),
    ]);
    expectIn(operator, ['data-testid="joined-known"', "from studio records", 'data-testid="entry-origin"', "From studio records"]);
    expect(operator).toMatch(/2025/);
    expect(await show([entry({ source: "practitioner", joined_at_provenance: "operator_supplied" })])).toContain("Added by the studio");
  });
  it.each(["unknown", "from_the_future"])(
    "DIFFERENTIAL CONTROL — the same date with provenance %s renders no date and no wait (0193's rule, failing to UNKNOWN)",
    async (provenance) => {
      const html = await show([entry({ ...UNKNOWN_IMPORT, joined_at_provenance: provenance, joined_at })]);
      expectIn(html, ['data-testid="joined-unknown"', "Jo Smith", "Invite to book"], ['data-testid="joined-known"']);
      const card = html.match(/<li[^>]*data-entry-id="entry-1"[\s\S]*?<\/li>/)?.[0];
      expect(card, "the row did not render").toBeTruthy();
      expectIn(card, ["Join date unknown"], ["Joined ", "2026-09-16"]);
      expect(card!).not.toMatch(/\b2026\b/);
    },
  );
  it.each([
    [[]],
    [[{ entry_id: "entry-1", preference: "alternate tuesdays", confirmed_at: null }]],
  ])("an unrecorded preference, or one outside the three the CHECK permits (%o), offers the control with NOTHING pre-selected", async (preferences) => {
    scenario.preferences = preferences;
    const html = await show([entry()]);
    expectIn(html, ['data-testid="availability-unrecorded"', "Availability not recorded", ">Record<"], ["alternate tuesdays"]);
    expect(html).toMatch(/<option value="" selected="">Choose/);
  });
  it("a recorded preference renders the value and when it was last confirmed; a FAILED read says nothing, rather than 'not recorded'", async () => {
    scenario.preferences = [{ entry_id: "entry-1", preference: "weekends", confirmed_at: "2026-09-01T09:00:00.000Z" }];
    const html = await show([entry()]);
    expectIn(html, ['data-testid="availability-current"', 'data-testid="availability-confirmed"', ">Update<"]);
    expect(html).toMatch(/Available weekends/i);
    expect(html).toMatch(/<option value="weekends" selected="">/);
    scenario.preferencesError = { code: "42501" };
    expectIn(await show([entry()]), ["Jo Smith"], ['data-testid="availability-unrecorded"', 'data-testid="availability-current"']);
    expect(consoleErrors.join("\n")).toContain("waitlist_preferences_load_failed");
  });
  it("the two ways a person reaches the queue: offers both, says what each does to queue position, makes 'I have no date' first-class, and forecasts NOTHING to a prospect", async () => {
    const html = await show([]);
    expectIn(html, ['data-testid="add-to-waitlist"', "They asked today", "They were already waiting", "back of the queue", 'data-testid="add-tab-import"']);
    const panel = html.match(
      /<section[^>]*data-testid="add-to-waitlist"[\s\S]*?<\/section>/,
    )?.[0];
    expect(panel, "the panel did not render").toBeTruthy();
    for (const forbidden of [
      /\brank\b/i,
      /\byour turn\b/i,
      /\bspots? left\b/i,
      /\bestimated\b/i,
      /\bnext (week|month)\b/i,
      /\bwe(?:'|&#x27;)?ll contact you\b/i,
    ]) {
      expect(panel!, `forbidden forecast: ${forbidden}`).not.toMatch(forbidden);
    }
  });
  it("truncation copy is provenance-neutral: an UNKNOWN imported row cannot coexist with a 'longest-waiting' claim, and PER-ROW truth is unchanged", async () => {
    scenario.count = 140;
    const html = await show([
      entry({ id: "entry-0", name: "Ada", joined_at: "2025-01-05T09:00:00.000Z" }),
      entry({ id: "entry-1", name: "Grace", ...UNKNOWN_IMPORT, joined_at: "2026-09-16T12:00:00.000Z" }),
    ]);
    expectIn(html, ["Showing the first 2 of 140, in queue order."], ["longest-waiting"]);
    expect(html).not.toMatch(/longest|waited longest|been waiting longest/i);
    const known = html.match(/<li[^>]*data-entry-id="entry-0"[\s\S]*?<\/li>/)?.[0];
    const unknown = html.match(/<li[^>]*data-entry-id="entry-1"[\s\S]*?<\/li>/)?.[0];
    expect(known, "the known row did not render").toBeTruthy();
    expect(unknown, "the unknown row did not render").toBeTruthy();
    expectIn(known, ['data-testid="joined-known"', "Joined "]);
    expect(known!).toMatch(/2025/);
    expectIn(unknown, ['data-testid="joined-unknown"'], ["Joined "]);
    expect(unknown!).not.toMatch(/\b2026\b/);
    for (const forbidden of [/\bposition\b/i, /\brank\b/i, /\b#\d+\b/, /\b\d+(st|nd|rd|th)\b/i]) {
      expect(unknown!, `ordinal leaked: ${forbidden}`).not.toMatch(forbidden);
    }
  });
});
describe("0208 — each row states its SMS standing, as recorded", () => {
  const standing = (row: string) =>
    row.match(/data-testid="sms-consent-status"[^>]*>([^<]*)</)?.[1] ?? null;
  const rowOf = async (over: Record<string, unknown>) => {
    const row = rowMarkup(await show([entry({ id: "e-sms", ...over })]), "e-sms");
    expect(row, "the row must render").not.toBeNull();
    return row!;
  };
  it("a row with a mobile and no consent offers the recording form, nothing preselected, and never reads the owner's evidence note, the recorder or the scope", async () => {
    const row = await rowOf({});
    expect(standing(row)).toBe("Texts: no consent on record");
    expectIn(row, ['data-testid="sms-consent-form"', '<input type="hidden" name="entry_id" value="e-sms"/>']);
    const form = row.match(/<form\b[^>]*data-testid="sms-consent-form"[\s\S]*?<\/form>/)?.[0] ?? "";
    expectIn(form, ['name="sms_consent_attest"', 'name="sms_consent_date_known"'], ['name="sms_consent_given_on"']);
    expect(form).not.toMatch(/\bchecked\b/);
    const unread = ["sms_consent_evidence_ref", "sms_consent_recorded_by_practitioner_id", "sms_consent_scope", "sms_consent_text_version"];
    expectIn(entriesQuery().columns, [], unread);
  });
  it.each([
    [{ sms_consent_at: "2026-08-21T02:30:00.000Z", sms_consent_source: "public_form" }, "Texts: agreed on the waitlist form on Aug 20, 2026"],
    [
      { sms_consent_at: "2026-08-22T15:00:00.000Z", sms_consent_source: "practitioner", sms_consent_given_on: "2026-03-01" },
      "Texts: consent recorded by the studio on Aug 22, 2026 · they agreed on Mar 1, 2026",
    ],
    [
      { sms_consent_at: "2026-08-22T15:00:00.000Z", sms_consent_source: "practitioner", sms_consent_given_on: null },
      "Texts: consent recorded by the studio on Aug 22, 2026 · they agreed on a day not known",
    ],
    [{ phone: null }, "Texts: no consent on record · no mobile number on file"],
    [
      { sms_consent_at: "2026-08-20T09:00:00.000Z", sms_consent_source: "public_form", sms_opted_out_at: "2026-08-21T09:00:00.000Z" },
      "Texts: opted out (replied STOP)",
    ],
  ])("%o reads exactly %s, on the studio's calendar day, and offers no form (STOP wins over consent on record)", async (over, text) => {
    const row = await rowOf(over);
    expect(standing(row)).toBe(text);
    expect(row).not.toContain('data-testid="sms-consent-form"');
    if (text.includes("STOP")) expect(row).not.toMatch(/agreed/);
  });
});
describe("closed admission blocks the owner's invite until 0323 is applied (0204 invited_book refuses it)", () => {
  afterEach(() => {
    admissionHolder.stored = null;
    admissionHolder.rule = "absent";
  });
  const WAITING = () => [entry({ id: "w1", status: "waiting" })];
  it("shows NO block under Closed once 0323 is applied; otherwise the note is absent and invites are blocked only where they must be", async () => {
    admissionHolder.stored = "closed";
    admissionHolder.rule = "applied";
    const html = await show(WAITING());
    expectIn(html, ['data-testid="invites-closed-invited-only"', INVITE_CLOSED_INVITED_ONLY_COPY], ["invites-blocked-admission"]);
    expect(html).toMatch(/data-testid="invites-closed-invited-only"[^>]*class="[^"]*neutral/);
    expect(html).not.toMatch(/data-testid="invites-closed-invited-only"[^>]*class="[^"]*amber/);
    expect(INVITE_CLOSED_INVITED_ONLY_COPY).toContain("Closed");
    expect(INVITE_CLOSED_INVITED_ONLY_COPY).toMatch(/New clients can’t book or join your waitlist online/);
    expect(INVITE_CLOSED_INVITED_ONLY_COPY).toMatch(/invite here can still book/);
    expectIn(html, [], [INVITE_ADMISSION_CLOSED_BANNER_COPY, INVITE_ADMISSION_UNREADABLE_COPY]);
    scenario.rows = WAITING();
    for (const [stored, rule, blocked] of [
      ["closed", "absent", true],
      ["closed", "error", true],
      ["not-a-mode", "applied", true],
      ["waitlist", "applied", false],
      ["open", "applied", false],
      ["waitlist", "absent", false],
      ["open", "absent", false],
    ] as const) {
      admissionHolder.stored = stored;
      admissionHolder.rule = rule;
      const html = await render();
      expect(html, `${stored}/${rule}`).not.toContain("invites-closed-invited-only");
      expect(html.includes("invites-blocked-admission"), `${stored}/${rule}`).toBe(blocked);
    }
  });
  it.each([
    ["closed", "error"],
    ["not-a-mode", "absent"],
  ] as const)("a stored mode %s with marker %s pauses invitations without claiming Closed", async (stored, rule) => {
    admissionHolder.stored = stored;
    admissionHolder.rule = rule;
    const paused = "We couldn’t check new-client admission, so invitations are paused. Check Settings → Booking.";
    expectIn(await show(WAITING()), ['data-testid="invites-blocked-admission"', paused], ["set to Closed"]);
  });
  it("says so, names Settings → Booking, and links to it", async () => {
    admissionHolder.stored = "closed";
    const link = 'href="/settings/booking#new-client-admission"';
    expectIn(await show(WAITING()), ['data-testid="invites-blocked-admission"', "New-client admission is set to Closed", "Settings → Booking", link], ["No invitation was created"]);
  });
});
describe("owner follow-up cards render with ZERO active entries (Codex P2)", () => {
  afterEach(() => {
    followUp.attention = followUp.declined = followUp.replies = null;
    followUp.scoped = {};
    followUp.scopedCalls = [];
    vi.unstubAllEnvs();
  });
  it.each([
    ["replies", { kind: "ok", n: 2 }, "Replies to review (2)"],
    ["attention", { kind: "ok", total: 3, shown: [{ id: "a", name: "A" }] }, "Needs your attention (3)"],
    ["declined", { kind: "ok", total: 1, shown: [{ id: "d", name: "D" }], ids: new Set(["d"]) }, "Declined the offered times (1)"],
  ] as const)("the %s card is accessible from Responses with an empty waitlist", async (card, value, text) => {
    vi.stubEnv("WAITLIST_TIMES_FEEDBACK", "1");
    followUp[card] = value;
    expectIn(await show([], { tab: "responses" }), ['data-view="responses"', text]);
  });
  it("keeps a direct link to follow-ups when the waiting list is empty", async () => {
    followUp.attention = { kind: "ok", total: 1, shown: [{ id: "a", name: "A" }] };
    expectIn(await show([]), ["Nobody is waiting right now", 'href="/waitlist?tab=responses"']);
    const followUps = await render({ tab: "responses" });
    expect(followUps).toMatch(/data-workspace-section="responses"[\s\S]*?id="follow-up"/);
    expect(followUps).toContain("Needs your attention (1)");
  });
});
describe("each active invitation shows its exact expiry and the time left", () => {
  const at = (iso: string) => new Date(iso).toISOString();
  const onPage = (over: Partial<typeof scenario> = {}) => {
    scenario.liveInvitations = [{ entry_id: "e-on-page", expires_at: at("2026-08-28T09:00:00Z") }];
    Object.assign(scenario, over);
    return show([entry({ id: "e-on-page", status: "invited" })], { section: "invited" });
  };
  it("shows the deadline in the studio's zone, the time left, and a summary of the next expiry", async () => {
    scenario.liveInvitations = [
      { entry_id: "e-a", expires_at: at("2026-08-23T13:30:00Z") }, // 4 h 30 min
      { entry_id: "e-b", expires_at: at("2026-08-24T08:59:00Z") }, // inside 24 h
      { entry_id: "e-c", expires_at: at("2026-08-26T09:00:00Z") }, // 3 days
    ];
    const html = await show(["e-a", "e-b", "e-c"].map((id) => entry({ id, status: "invited" })), { section: "invited" });
    expectIn(html, ["9:30 AM EDT", "in 4 h 30 min", "in 3 days"]);
    const summary = html.match(/data-testid="invitation-expiry-summary"[^>]*>(.*?)<\/p>/s)?.[1] ?? "";
    expectIn(summary, ["9:30 AM EDT", "in 4 h 30 min", "2 expire within 24 hours", "As of"]);
    expect((html.match(/data-testid="row-invitation-expiry"/g) ?? []).length).toBe(3);
  });
  it("THE SUMMARY IS STUDIO-WIDE: an earlier expiry OFF this page is the next one, and is counted", async () => {
    scenario.count = 150;
    const html = await onPage({
      studioExpiries: [
        { expires_at: at("2026-08-28T09:00:00Z") },
        { expires_at: at("2026-08-23T11:00:00Z") }, // off the page, 2 h
        { expires_at: at("2026-08-23T20:00:00Z") }, // off the page, 11 h
      ],
    });
    const summary = html.match(/data-testid="invitation-expiry-summary"[^>]*>(.*?)<\/p>/s)?.[1] ?? "";
    expectIn(summary, ["in 2 h.", "2 expire within 24 hours"]);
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
  const thousand = () => Array.from({ length: 1000 }, () => ({ expires_at: at("2026-08-28T09:00:00Z") }));
  it.each([
    ["1000 rows back but an exact count of 1500 (THE API ROW CEILING)", { studioExpiries: thousand(), studioExpiryCount: 1500 }, false, 0],
    ["exactly 1000 live invitations with an exact count of 1000", { studioExpiries: thousand() }, true, 0],
    ["an unreadable exact count", { studioExpiryCount: Number.NaN }, false, 0],
    ["a FAILED summary read", { studioExpiries: [{ expires_at: at("2026-08-23T11:00:00Z") }], studioExpiriesError: { code: "57014" } }, false, 1],
  ])("%s: a summary is shown only when complete, never a partial one, and the per-row line stays", async (_, over, shown, logged) => {
    const html = await onPage(over);
    expect(html.includes("invitation-expiry-summary")).toBe(shown);
    expect(html).toContain("row-invitation-expiry");
    expect(consoleErrors.filter((l) => l.includes("waitlist_invitation_expiry_summary_read_failed"))).toHaveLength(logged);
  });
  it("a deadline that has passed says so, and is not counted as about to expire; with no open invitation there is no summary line", async () => {
    scenario.liveInvitations = [
      { entry_id: "e-old", expires_at: at("2026-08-23T08:00:00Z") },
      { entry_id: "e-new", expires_at: at("2026-08-23T10:00:00Z") },
    ];
    const html = await show([entry({ id: "e-old", status: "invited" }), entry({ id: "e-new", status: "invited" })], { section: "invited" });
    expectIn(html, ['data-state="deadline_passed"', "It has passed.", "1 expires within 24 hours"]);
    expect(visibleText(html)).not.toMatch(/in -|-\d+ min/);
    scenario.liveInvitations = scenario.liveInvitations.slice(0, 1);
    expect(await show([entry({ id: "e-old", status: "invited" })], { section: "invited" })).not.toContain("invitation-expiry-summary");
  });
});
describe("people who declined: the summary count and the declined view", () => {
  beforeEach(() => {
    followUp.scoped = {};
    followUp.scopedCalls = [];
    followUp.followUps = null;
    vi.unstubAllEnvs();
  });
  const dec = (id: string, entryId: string, at: string) => ({ id, entry_id: entryId, declined_at: new Date(at).toISOString() });
  const seed = () => {
    scenario.rows = [entry({ id: "w1", status: "waiting" })];
    scenario.declinedInvitations = [
      dec("i3", "e-b", "2026-08-22T10:00:00Z"),
      dec("i2", "e-a", "2026-08-21T10:00:00Z"),
      dec("i1", "e-a", "2026-08-10T10:00:00Z"), // the same person's earlier decline: counted once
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
  const renderGated = (searchParams: Parameters<typeof render>[0], list: unknown = { kind: "ok", rows: [] }) => {
    vi.stubEnv("WAITLIST_DECLINE_ANSWERS", "1");
    followUp.followUps = list;
    return render(searchParams);
  };
  const rowCount = (html: string) => (html.match(/data-testid="declined-row"/g) ?? []).length;
  it("the summary counts PEOPLE with no name or contact; an UNREADABLE read says it could not count, never 0 or 'nobody declined'", async () => {
    seed();
    const html = await render();
    const line = html.match(/data-testid="declined-summary"[^>]*>(.*?)<\/p>/s)?.[1] ?? "";
    expectIn(line, ["2 people have declined.", 'href="/waitlist?view=declined"']);
    expectIn(html, [], ["Alex", "Bo Tanaka", "alex@example.invalid", "+14165550100", "bo@example.invalid", 'data-testid="declined-people"']);
    seed();
    scenario.declinedError = { code: "57014" };
    expectIn(await render(), ["we couldn"], ["0 people have declined", "declined-view-link"]);
    expectIn(await render({ view: "declined" }), ['data-testid="declined-unknown"'], ["Nobody has declined"]);
  });
  it("a response cut at the API's 1000-row ceiling (exact count 1500) shows no count, never a partial one", async () => {
    scenario.declinedInvitations = Array.from({ length: 1000 }, (_, i) => dec(`i${i}`, `e${i}`, "2026-08-20T10:00:00Z"));
    scenario.declinedCount = 1500;
    const html = await show([entry({ id: "w1", status: "waiting" })]);
    expect(html).toContain("we couldn");
    expect(html).not.toMatch(/\d+ people have declined/);
  });
  it("the declined view lists each person once with when and a landing link, keeps contacts in a closed disclosure, and keeps the three outcomes separate", async () => {
    seed();
    const html = await render({ view: "declined" });
    expect(rowCount(html)).toBe(2);
    const shown = ['data-testid="declined-people"', "Alex Rivers", "Declined Aug 21, 2026, 6:00 AM EDT", "Their entry is no longer on the waitlist."];
    expectIn(html, [...shown, 'href="/waitlist?section=waiting#entry-e-a"'], ["#entry-e-b"]);
    expect(html.indexOf("Bo Tanaka")).toBeLessThan(html.indexOf("Alex Rivers"));
    const blocks = [...html.matchAll(/<details[^>]*data-testid="declined-contact"[^>]*>([\s\S]*?)<\/details>/g)].map((m) => m[1]!);
    expect(blocks.length).toBe(2);
    expect(blocks.join("")).toContain("alex@example.invalid");
    const outside = html.replace(/<details[^>]*data-testid="declined-contact"[^>]*>[\s\S]*?<\/details>/g, "");
    expectIn(outside, [], ["alex@example.invalid", "bo@example.invalid", "+14165550100", "(416) 555-0100"]);
    expect(html).not.toMatch(/<details[^>]*data-testid="declined-contact"[^>]*\sopen/);
    for (const m of outside.matchAll(/href="([^"]*)"/g)) expect(m[1]!, m[1]).not.toMatch(/Alex|Bo%20|alex@|bo@|%40|5550100/);
    seed();
    scenario.rows = [entry({ id: "w1", status: "invited" })];
    scenario.liveInvitations = [{ entry_id: "w1", expires_at: new Date("2026-08-23T08:00:00Z").toISOString() }];
    const outcomes = await render({ view: "declined" });
    expectIn(outcomes, ["“Expired”", "“Released — reason not recorded”"], ["Jo Smith"]);
    expect(rowCount(outcomes)).toBe(2);
  });
  describe("with the answers gate ON: the page list is not the whole truth", () => {
    const fuRow = (invitationId: string, entryId: string, over: Record<string, unknown> = {}) => ({
      followupId: `f-${invitationId}`, kind: "decline", invitationId, entryId, clientName: "X", openedAt: "2026-08-21T10:00:00.000Z", status: "open",
      whyNotWork: "Mornings are hard", betterTimes: "Weekday evenings", answersErasedAt: null, submittedAt: "2026-08-21T10:00:00.000Z", closedAt: null, eraseBy: null, ...over,
    });
    const withGate = (list: unknown) => renderGated({ view: "declined" }, list);
    const rowOf = (html: string, id: string) => html.match(new RegExp(`<li[^>]*data-entry-id="${id}"[^>]*data-testid="declined-row"[\\s\\S]*?</li>`))?.[0] ?? "";
    it("a CLOSED follow-up whose answers were erased (which the page list leaves out) reads as removed, never 'No answers on record'", async () => {
      seed();
      followUp.scoped = { i3: { kind: "ok", rows: [fuRow("i3", "e-b", { status: "handled", whyNotWork: null, betterTimes: null, answersErasedAt: "2026-09-01T00:00:00.000Z", closedAt: "2026-08-25T00:00:00.000Z" })] } };
      const html = await withGate({ kind: "ok", rows: [fuRow("i2", "e-a")] });
      expectIn(rowOf(html, "e-b"), ["Answer erased"], ["Answer not collected"]);
      expect(followUp.scopedCalls).toEqual(["i3"]);
      expect(rowOf(html, "e-a")).toContain("Mornings are hard");
    });
    it.each([
      [undefined, "Answer not collected", "Answer erased"],
      [{ kind: "unknown" }, "We couldn’t load their answers just now.", "Answer not collected"],
    ])("a scoped read of %o for a person off the page list reads %s, never %s", async (scoped, shown, never) => {
      seed();
      if (scoped) followUp.scoped = { i3: scoped };
      expectIn(rowOf(await withGate({ kind: "ok", rows: [fuRow("i2", "e-a")] }), "e-b"), [shown], [never]);
    });
    it("an unreadable page list does not stop the scoped reads from answering", async () => {
      seed();
      followUp.scoped = { i3: { kind: "ok", rows: [fuRow("i3", "e-b", { whyNotWork: "Too far" })] } };
      expect(rowOf(await withGate({ kind: "unknown" }), "e-b")).toContain("Too far");
      expect(followUp.scopedCalls.sort()).toEqual(["i2", "i3"]);
    });
  });
  it("with the answers gate OFF no scoped read is made, rows say answers are not collected, and 50 or fewer people get no paging", async () => {
    seed();
    expectIn(await render({ view: "declined" }), ["Answer not collected"], ["declined-pages"]);
    expect(followUp.scopedCalls).toEqual([]);
  });
  describe("ALL recorded declines are reachable by paging, and every per-person read is bounded to ONE page", () => {
    const ids = Array.from({ length: 120 }, (_, i) => `e${String(i).padStart(3, "0")}`);
    beforeEach(() => {
      scenario.rows = [entry({ id: "w1", status: "waiting" })];
      scenario.declinedInvitations = ids.map((id, i) => ({ id: `i-${id}`, entry_id: id, declined_at: new Date(Date.UTC(2026, 7, 22, 10, 0, 0) - i * 60_000).toISOString() }));
      scenario.declineEntries = ids.map((id) => ({ id, name: `P ${id}`, status: "waiting", joined_at: "2026-07-01T12:00:00+00:00" }));
    });
    const rowsIn = (html: string) => [...html.matchAll(/data-entry-id="(e\d+)" data-testid="declined-row"/g)].map((m) => m[1]!);
    const idsRead = (columns: string) => ((queries.find((q) => q.columns === columns)?.filters.find((f) => f[0] === "in" && f[1] === "id")?.[2] ?? []) as string[]);
    it("page 1 of 120 people: the 50 newest, with a Next link; reads are 50 scoped, 50 positions, 50 facts, 50 contacts", async () => {
      const html = await renderGated({ view: "declined" });
      expect(rowsIn(html)).toEqual(ids.slice(0, 50));
      expectIn(html, ["Showing 1–50 of 120, newest first. Page 1 of 3.", 'href="/waitlist?view=declined&amp;dpage=2"'], ["declined-prev"]);
      expect(followUp.scopedCalls.length).toBe(50);
      expect(queries.filter((q) => q.table === "new_client_waitlist_entries" && q.filters.some((f) => f[0] === "or")).length).toBe(50);
      expect(idsRead("id,name,status,joined_at")).toEqual(ids.slice(0, 50));
      expect(idsRead("id,email,phone")).toEqual(ids.slice(0, 50));
    });
    it("pages 2 and 3 reach every recorded decline with no name in any address; past the end shows the last page, a junk number page 1", async () => {
      const p2 = await renderGated({ view: "declined", dpage: "2" });
      expect(rowsIn(p2)).toEqual(ids.slice(50, 100));
      expectIn(p2, ["Showing 51–100 of 120", 'href="/waitlist?view=declined"', 'href="/waitlist?view=declined&amp;dpage=3"', "Declined Aug 22, 2026"]);
      expect(followUp.scopedCalls.length).toBe(50);
      expect(new Set(followUp.scopedCalls)).toEqual(new Set(ids.slice(50, 100).map((id) => `i-${id}`)));
      expect(idsRead("id,name,status,joined_at")).toEqual(ids.slice(50, 100));
      const nav = p2.match(/data-testid="declined-pages"[\s\S]*?<\/nav>/)?.[0] ?? "";
      expect(nav).not.toBe("");
      for (const m of nav.matchAll(/href="([^"]*)"/g)) expect(m[1]!).toMatch(/^\/waitlist\?view=declined(&amp;dpage=\d+)?$/);
      followUp.scopedCalls = [];
      const p3 = await renderGated({ view: "declined", dpage: "3" });
      expect(rowsIn(p3)).toEqual(ids.slice(100));
      expectIn(p3, ["Showing 101–120 of 120"], ["declined-next"]);
      expect(followUp.scopedCalls.length).toBe(20);
      expect(rowsIn(await renderGated({ view: "declined", dpage: "99" }))).toEqual(ids.slice(100));
      expect(rowsIn(await renderGated({ view: "declined", dpage: "0" }))).toEqual(ids.slice(0, 50));
      expect(rowsIn(await renderGated({ view: "declined", dpage: "abc" }))).toEqual(ids.slice(0, 50));
    });
  });
  describe("the entry link opens the page that CONTAINS the entry", () => {
    const seedLinks = (ahead: Record<string, number>) => {
      seed();
      scenario.declineEntries[1] = { id: "e-b", name: "Bo Tanaka", status: "invited", joined_at: "2026-07-02T12:00:00+00:00" };
      scenario.aheadOf = ahead;
    };
    it.each([
      [250, 99, 'href="/waitlist?section=waiting&amp;page=3#entry-e-a"'],
      [100, 0, 'href="/waitlist?section=waiting&amp;page=2#entry-e-a"'],
    ])("page = floor(entries ahead / 100) + 1 on the entry's own section: %i ahead links %s", async (a, b, link) => {
      seedLinks({ "e-a": a, "e-b": b });
      expectIn(await render({ view: "declined" }), [link, 'href="/waitlist?section=invited#entry-e-b"'], ["first page of its section"]);
    });
    it("the position read is the queue's own order: this studio, this status, strictly before by (joined_at, id), head-only and exact", async () => {
      seedLinks({});
      await render({ view: "declined" });
      const q = queries.filter((x) => x.table === "new_client_waitlist_entries" && x.options.head === true && x.filters.some((f) => f[0] === "or"));
      expect(q.length).toBe(2);
      const a = q.find((x) => x.filters.some((f) => f[0] === "eq" && f[1] === "status" && f[2] === "waiting"))!;
      expect(a.options).toEqual({ count: "exact", head: true });
      expect(a.filters.find((f) => f[0] === "eq" && f[1] === "studio_id")?.[2]).toBe(STUDIO_ID);
      expect(a.filters.find((f) => f[0] === "or")?.[2]).toBe("joined_at.lt.2026-07-01T12:00:00+00:00,and(joined_at.eq.2026-07-01T12:00:00+00:00,id.lt.e-a)");
    });
    it("a position that cannot be read gives plain text, never a link that might open the wrong page", async () => {
      seedLinks({});
      scenario.positionError = { code: "57014" };
      expectIn(await render({ view: "declined" }), ["its page could not be worked out just now"], ["declined-entry-link", "#entry-e-a"]);
    });
    it("a person whose entry has no section (removed) is not position-read at all", async () => {
      seed();
      await render({ view: "declined" });
      const heads = queries.filter((x) => x.filters.some((f) => f[0] === "or"));
      expect(heads.every((x) => x.filters.some((f) => f[0] === "eq" && f[1] === "status" && f[2] !== "removed"))).toBe(true);
      expect(heads.length).toBe(1);
    });
  });
  it("the unreadable-names state says so and still shows the declines", async () => {
    seed();
    scenario.declineEntries = [];
    expectIn(await render({ view: "declined" }), ["A person on the waitlist", "Their entry could not be read."]);
  });
  it("reads: owner session only, the studio's scope, and the view is not pulled by any other value", async () => {
    seed();
    await render({ view: "something-else" });
    expect(queries.some((q) => q.columns === "id,name,status,joined_at")).toBe(false);
    expect(followUp.scopedCalls).toEqual([]);
    expect(queries.some((q) => q.columns === "id,email,phone")).toBe(false);
    const read = queries.find((q) => q.table === "new_client_waitlist_invitations" && q.columns === DECLINE_COUNT_READ)!;
    expect(read.options).toEqual({ count: "exact" });
    expect(read.filters.find((f) => f[0] === "eq" && f[1] === "studio_id")?.[2]).toBe(STUDIO_ID);
    expect(read.filters.some((f) => f[0] === "not" && f[1] === "declined_at")).toBe(true);
  });
});
