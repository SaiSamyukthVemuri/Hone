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

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

function capacityQuery(): QueryShape {
  const q = queries.find((x) => x.table === "studio_waitlist_admission_rounds");
  if (!q) throw new Error("the page issued no studio_waitlist_admission_rounds read");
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
      queries.push(shape);
      const settle = () => {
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

  it("the owner sees the queue", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain("Jo Smith");
    expect(html).toContain("jo@example.com");
    expect(html).toContain("555 0100");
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

  it("says nothing about truncation when the page holds everyone", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    const html = await render();
    expect(html).toMatch(/Waitlist entries:\s*<[^>]*>1</);
    expect(html).not.toContain("in queue order");
    expect(html).not.toContain("longest-waiting");
  });

  it("renders an empty state when nobody is waiting", async () => {
    scenario.rows = [];
    scenario.count = 0;
    const html = await render();
    expect(html).toContain("Nobody is waiting right now.");
    expect(html).toMatch(/Waitlist entries:\s*<[^>]*>0</);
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
  it("every row identifies WHICH entry it is", async () => {
    scenario.rows = [
      entry({ id: "row-a", name: "Ada" }),
      entry({ id: "row-b", name: "Bo", status: "claimed" }),
    ];
    const html = await render();
    expect(html).toContain('data-entry-id="row-a"');
    expect(html).toContain('data-entry-id="row-b"');
  });

  it("shows how long each person has been waiting", async () => {
    scenario.rows = [
      entry({ id: "a", name: "Three Days", joined_at: "2026-08-20T09:00:00.000Z" }),
      entry({ id: "b", name: "Today", joined_at: "2026-08-23T08:00:00.000Z" }),
    ];
    scenario.count = 2;
    const html = await render();
    expect(html).toContain("3 days");
    expect(html).toContain("Today");
  });

  it("preserves the server's order in the DOM", async () => {
    scenario.rows = [
      entry({ id: "a", name: "Oldest", email: "oldest@example.com" }),
      entry({ id: "b", name: "Newest", email: "newest@example.com" }),
    ];
    scenario.count = 2;
    const html = await render();
    expect(html.indexOf("Oldest")).toBeLessThan(html.indexOf("Newest"));
  });

  it("omits the phone line entirely when there is none", async () => {
    scenario.rows = [entry({ phone: null })];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain("jo@example.com");
    expect(html).not.toContain("555 0100");
  });

  it("offers Remove behind a confirmation step, and offers nothing else", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain("Remove");
    expect(html).toContain("Confirm removal");
    expect(html).toContain('<input type="hidden" name="entry_id" value="entry-1"/>');
  });

  it("offers only the permitted waiting-row controls and no link to a client record", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    const html = await render();
    const row = rowMarkup(html, "entry-1");
    expect(row).not.toBeNull();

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

    it("does NOT offer an ACTIVE non-consultation service", async () => {
      withWaitingRow();
      scenario.services = [
        service({ id: "svc-treatment", name: "Laser treatment", modality: "treatment" }),
      ];
      const html = await render();
      expect(html).not.toContain("svc-treatment");
      expect(html).not.toContain("Laser treatment");
    });

    it("does NOT offer an INACTIVE non-consultation service", async () => {
      withWaitingRow();
      scenario.services = [
        service({
          id: "svc-dead",
          name: "Retired facial",
          modality: "treatment",
          active: false,
        }),
      ];
      const html = await render();
      expect(html).not.toContain("svc-dead");
      expect(html).not.toContain("Retired facial");
    });

    it("treats a NULL active as ineligible, failing closed", async () => {
      withWaitingRow();
      scenario.services = [service({ id: "svc-null", name: "Unknown state", active: null })];
      const html = await render();
      expect(html).not.toContain("svc-null");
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

    it("an UNREADABLE service list leaves nothing sendable", async () => {
      withWaitingRow();
      scenario.servicesError = { code: "PGRST500" };
      const html = await render();
      expect(html).toContain("Invite to book");
      expect(html).not.toContain('value="svc-');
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
    const openTagStart = (html: string, marker: string): number => {
      const at = html.indexOf(marker);
      expect(at, `${marker} is not rendered`).toBeGreaterThan(-1);
      return html.lastIndexOf("<div", at);
    };

    const service = (over: Record<string, unknown> = {}) => ({
      id: "svc-1",
      name: "Consultation",
      modality: "consultation",
      active: true,
      ...over,
    });
    const LONG_NAME = "Alexandria-Bartholomew Montgomery-Featherstonehaugh the Third";
    const LONG_EMAIL = "alexandria.bartholomew.montgomery.featherstonehaugh.the.third@a-very-long-subdomain.example.invalid";

    it("shows the joined date and availability at a glance and keeps contact details inside the disclosure", async () => {
      scenario.rows = [entry(), entry({ id: "imported", source: "legacy_import", joined_at_provenance: "unknown" })];
      scenario.count = 2;
      const html = await render();
      const summaryFor = (id: string) =>
        rowMarkup(html, id)?.match(/<details[^>]*data-testid="waitlist-entry-details"[^>]*><summary[^>]*>([\s\S]*?)<\/summary>/)?.[1];
      expect(summaryFor("entry-1")).toContain("Aug 20, 2026");
      expect(summaryFor("entry-1")).toContain("Not stated");
      expect(summaryFor("entry-1")).not.toContain("jo@example.com");
      expect(summaryFor("imported")).toContain("Join date unknown");
      expect(summaryFor("imported")).not.toContain("Aug 20");
    });

    it.each([
      { open: 3, direct: true },
      { open: 0, direct: false },
    ])("keeps the composer reachable when the studio has $open invitations available", async ({ open, direct }) => {
      scenario.services = [service()];
      scenario.rows = [entry()];
      scenario.count = 1;
      scenario.allowance = { ok: true, fit: open, outstanding: 0, open, outstandingScope: "window" };
      const row = rowMarkup(await render(), "entry-1");
      expect(row).toContain('data-testid="row-invite"');
      expect(row?.includes('aria-hidden="true">Invite</span>')).toBe(direct);
      expect(row?.includes("hidden peer-open/entry:block")).toBe(!direct);
      expect(row?.includes("open:block")).toBe(!direct);
    });

    it("the composer is outside the controls column, and the controls column cannot grow with it", async () => {
      scenario.rows = [entry({ name: LONG_NAME, email: LONG_EMAIL })];
      scenario.count = 1;
      scenario.services = [service()];
      const html = await render();
      const start = openTagStart(html, 'data-testid="row-controls"');
      const end = divEnd(html, start);
      const controls = html.slice(start, end);
      expect(controls).not.toContain('data-testid="row-invite"');
      expect(controls).not.toContain("composer");
      expect(controls).toContain("Remove");
      const invite = html.indexOf('data-testid="row-invite"');
      expect(invite).toBeGreaterThan(end);
      const tag = html.slice(start, html.indexOf(">", start) + 1);
      expect(tag).toContain("sm:w-56");
      expect(tag).not.toContain("sm:w-auto");
      expect(tag).toContain("min-w-0");
    });

    it("the row is a plain column; only its first band is a side-by-side row", async () => {
      scenario.rows = [entry()];
      scenario.count = 1;
      scenario.services = [service()];
      const html = await render();
      const li = html.slice(html.indexOf("<li"), html.indexOf(">", html.indexOf("<li")) + 1);
      expect(li).toContain("flex-col");
      expect(li).not.toContain("sm:flex-row");
      const band = html.slice(html.indexOf("<li"), html.indexOf('data-testid="row-controls"'));
      expect(band).toContain("sm:flex-row");
    });

    it("a long name and a long email wrap inside their own column instead of widening the row", async () => {
      scenario.rows = [entry({ name: LONG_NAME, email: LONG_EMAIL })];
      scenario.count = 1;
      const html = await render();
      const name = html.indexOf(LONG_NAME);
      const nameTag = html.slice(html.lastIndexOf("<span", name), name);
      expect(nameTag).toContain("break-words");
      const email = html.indexOf(LONG_EMAIL);
      const emailTag = html.slice(html.lastIndexOf("<p", email), email);
      expect(emailTag).toContain("break-all");
      expect(nameTag).toContain("min-w-0");
      expect(nameTag).toContain("overflow-wrap:anywhere");
    });

    it("a row with no composer (not an invitable state) has the same two-band shape", async () => {
      scenario.rows = [entry({ status: "released" })];
      scenario.count = 1;
      const html = await render({ section: "released" });
      expect(html).toContain('data-testid="row-controls"');
      expect(html).not.toContain('data-testid="row-invite"');
    });
  });

  it("promises no queue position or capacity", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    const html = await render();
    const OWNER_CAPACITY_COPY = [
      "We couldn't prepare invitations just now. Please try again.",
      CAPACITY_EXHAUSTED_COPY,
      "We couldn't check your invitation capacity just now. Reload the page before inviting.",
    ];
    let queueOnly = html.replace(
      /<section[^>]*data-testid="invitation-allowance"[\s\S]*?<\/section>/,
      "",
    );
    queueOnly = queueOnly.replace(
      /<section[^>]*data-testid="add-to-waitlist"[\s\S]*?<\/section>/,
      "",
    );
    expect(queueOnly, "the add/import panel was not excised").not.toContain(
      "add-to-waitlist",
    );
    queueOnly = queueOnly.replace(/<span[^>]*data-testid="row-allowance"[\s\S]*?<\/span>/g, "");
    for (const c of OWNER_CAPACITY_COPY) queueOnly = queueOnly.split(c).join("");
    expect(queueOnly, "the owner panel was not excised").not.toContain("invitation-allowance");
    expect(queueOnly).toContain("Invite to book");
    for (const forbidden of [/position/i, /\brank/i, /capacity/i]) {
      expect(queueOnly, `forbidden vocabulary: ${forbidden}`).not.toMatch(forbidden);
    }
  });

  it("P2 4020704242 — the page builds exactly ONE owner-scoped client", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    await render();

    expect(clientInstances, "the page must build exactly one createClient()").toHaveLength(1);

    const ids = new Set(queries.map((q) => q.clientId));
    expect(ids.size, "every query must come from the one client").toBe(1);
    expect(ids.has(0)).toBe(true);

    expect(queries.some((q) => q.table === "new_client_waitlist_entries")).toBe(true);
    expect(queries.some((q) => q.table === "studio_waitlist_admission_rounds")).toBe(false);
  });

  it("NEGATIVE CONTROL — a second client makes that assertion fail", async () => {
    const { createClient } = await import("@/lib/supabase/server");
    scenario.rows = [entry()];
    scenario.count = 1;
    await render();
    expect(clientInstances).toHaveLength(1);

    await createClient();
    expect(
      clientInstances,
      "a second createClient() must be visible to the guard",
    ).toHaveLength(2);
    expect(clientInstances.length === 1).toBe(false);
  });

  it("shows the allowance above the waitlist, with nothing to type", async () => {
    scenario.services = [{ id: "svc-live", name: "Initial consultation", modality: "consultation", active: true }];
    scenario.rows = [entry()];
    scenario.count = 1;
    scenario.allowance = { ok: true, fit: 5, outstanding: 2, open: 3, outstandingScope: "window" };
    const html = await render();
    const panel = /<section[^>]*data-testid="invitation-allowance"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
    expect(panel, "the allowance panel did not render").not.toBe("");
    expect(panel).toContain(esc("5 consultation appointments available. You can invite 3 more people."));
    expect(panel).toContain(esc("Availability can change; invitations don’t reserve appointments."));
    expect(panel).not.toMatch(/<input/);
    expect(html).not.toContain("Start inviting");
    expect(html).not.toContain('data-testid="capacity-allowance"');
    expect(html.indexOf(">Waitlist</h1>")).toBeLessThan(html.indexOf('data-testid="invitation-allowance"'));
    expect(html.indexOf('data-testid="invitation-allowance"')).toBeLessThan(html.indexOf('data-testid="waitlist-section-waiting"'));
  });

  it("repeats the allowance beside each Invite to book", async () => {
    scenario.services = [{ id: "svc-live", name: "Initial consultation", modality: "consultation", active: true }];
    scenario.rows = [entry()];
    scenario.count = 1;
    scenario.allowance = { ok: true, fit: 5, outstanding: 2, open: 3, outstandingScope: "window" };
    const html = await render();
    expect(html).toMatch(/data-testid="row-allowance"[^>]*>You can invite 3 more people</);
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

  it("estimates the default window: the next two weeks, every day", async () => {
    scenario.services = [{ id: "svc-live", name: "Initial consultation", modality: "consultation", active: true }];
    scenario.rows = [entry()];
    scenario.count = 1;
    await render();
    expect(estimateCalls).toEqual([{ serviceId: expect.any(String), windowDays: 14, allowedWeekdays: null }]);
  });

  it("opens no round and offers no capacity control (the round is plumbing)", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    await render();
    expect(rpcCalls.filter((c) => c.fn === "open_new_client_waitlist_admission_round")).toHaveLength(0);
  });

  it("MATRIX 12 — no internal capacity vocabulary ever reaches the page", async () => {
    for (const round of [
      null,
      { id: "round-a", allowance: 1, opened_at: "2026-09-10T00:00:00.000Z" },
    ]) {
      for (const used of [0, 1]) {
        reset();
        scenario.rows = [entry()];
        scenario.count = 1;
        scenario.openRound = round;
        scenario.roundConsumed = used;
        const html = await render();
        for (const leak of [
          "no_admission_round",
          "admission_round_full",
          "round_already_open",
          "no_round_open",
          "admission round",
          "studio_waitlist_admission_rounds",
        ]) {
          expect(html.toLowerCase(), `internal vocabulary leaked: ${leak}`).not.toContain(
            leak.toLowerCase(),
          );
        }
      }
    }
  });

  it("the owner allowance forecasts nothing to a prospect", async () => {
    scenario.services = [{ id: "svc-live", name: "Initial consultation", modality: "consultation", active: true }];
    scenario.rows = [entry()];
    scenario.count = 1;
    scenario.allowance = { ok: true, fit: 5, outstanding: 2, open: 3, outstandingScope: "window" };
    const html = await render();
    const panel = /<section[^>]*data-testid="invitation-allowance"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
    expect(panel, "the allowance panel did not render").not.toBe("");
    for (const forbidden of [/position/i, /\brank/i, /spots? left/i, /estimated/i, /your turn/i]) {
      expect(panel, `allowance panel forecast: ${forbidden}`).not.toMatch(forbidden);
    }
    expect(panel).not.toMatch(/admission round/i);
  });

  it("promises nothing about when or whether anyone is contacted", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    const html = await render();
    expect(html).not.toMatch(/guarantee|reserved|your turn|estimated wait/i);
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

  it("refuses a missing entry id before the command is called", async () => {
    await expect(removeWaitlistEntryAction(new FormData())).rejects.toThrow(
      "Missing waitlist entry.",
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

  it.each([
    ["not_found", "That waitlist entry no longer exists."],
    ["already_removed", "That entry has already been removed."],
    [
      "release_required",
      "That entry has been claimed or invited. Release it before removing it.",
    ],
    [
      "not_removable",
      "That person is already a client. Converted entries stay in waitlist history.",
    ],
  ])("a stale-state refusal `%s` redirects with its notice and the page shows that exact copy", async (code, message) => {
    scenario.removeResult = code;
    const fd = new FormData();
    fd.set("entry_id", "entry-1");
    await expectNoticeRedirect(removeWaitlistEntryAction(fd), `remove.${code}`);
    expect(revalidated).toEqual(["/waitlist"]);
    expect(consoleErrors).toHaveLength(0);
    expect(consoleWarns.some((l) => l.includes("waitlist_remove_failed"))).toBe(true);
    flash.value = flash.sets[0]!.value;
    const html = await render();
    expect(html).toContain(message);
  });

  it.each([
    ["not_owner", "Only studio owners can change the waitlist."],
    ["not_a_member", "Only studio owners can change the waitlist."],
  ])("the authority refusal `%s` is still thrown", async (code, message) => {
    scenario.removeResult = code;
    const fd = new FormData();
    fd.set("entry_id", "entry-1");
    await expect(removeWaitlistEntryAction(fd)).rejects.toThrow(message);
    expect(revalidated).toHaveLength(0);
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

  it("the deployed command's result vocabulary is exactly what this action expects", () => {
    expect(deployedRemovalCodes()).toEqual([
      "already_removed",
      "invalid_input",
      "not_a_member",
      "not_found",
      "not_owner",
      "not_removable",
      "release_required",
      "removed",
    ]);
  });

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
      it(`${label}: the row cannot be read -> an unconfirmed notice that offers no retry`, async () => {
        arrange();
        readback.value = { known: false };
        const fd = new FormData();
        fd.set("entry_id", "entry-1");
        await expectNoticeRedirect(removeWaitlistEntryAction(fd), "remove.unconfirmed");
        flash.value = "remove.unconfirmed";
        const html = await render();
        expect(html).toContain("We could not confirm whether that entry was removed.");
        expect(html).not.toMatch(/try again\./i);
      });
      it(`${label}: is logged as a fault with no contact detail`, async () => {
        arrange();
        readback.value = { known: true, status: "waiting" };
        const fd = new FormData();
        fd.set("entry_id", "entry-1");
        await expect(removeWaitlistEntryAction(fd)).rejects.toThrow();
        expect(consoleErrors.some((l) => l.includes("waitlist_remove_failed"))).toBe(true);
      });
    }
  });

  it("a removal notice renders from the fixed table only, in its own style, and a hand-edited value shows nothing", async () => {
    flash.value = "remove.removed";
    const ok = await render();
    expect(ok).toContain("Removed from the waitlist.");
    expect(ok).not.toContain("Nothing was changed");
    expect(ok).toMatch(/data-tone="success"[^>]*emerald/);
    flash.value = "release.not_releasable";
    const refusal = await render();
    expect(refusal).toMatch(/data-tone="refusal"[^>]*amber/);
    expect(refusal).not.toContain("emerald-300");
    flash.value = "<b>owned</b>";
    const hostile = await render();
    expect(hostile).not.toContain("owned");
    expect(hostile).not.toContain('data-testid="lifecycle-notice"');
  });

  it("a crafted LINK cannot forge a banner: the URL parameter is not read at all", async () => {
    flash.value = undefined;
    for (const forged of ["remove.removed", "release.not_releasable", "<b>owned</b>"]) {
      const html = await render({ notice: forged } as never);
      expect(html, forged).not.toContain('data-testid="lifecycle-notice"');
      expect(html, forged).not.toContain("Removed from the waitlist.");
    }
  });

  it("logs the outcome without any contact detail", async () => {
    scenario.removeResult = "not_found";
    const fd = new FormData();
    fd.set("entry_id", "entry-1");
    await expect(removeWaitlistEntryAction(fd)).rejects.toThrow();
    const line = consoleWarns.find((l) => l.includes("waitlist_remove_failed"));
    expect(JSON.parse(line!)).toMatchObject({ studioId: STUDIO_ID, outcome: "not_found" });
    expect(line).not.toContain("jo@example.com");
  });

  it("refuses when the signed-in practitioner has no user id", async () => {
    scenario.userId = null;
    const fd = new FormData();
    fd.set("entry_id", "entry-1");
    await expect(removeWaitlistEntryAction(fd)).rejects.toThrow(
      "Could not identify the signed-in practitioner.",
    );
    expect(rpcCalls).toHaveLength(0);
  });
});

describe("the Settings tab is server-gated", () => {
  const LAYOUT = readFileSync(
    path.resolve(__dirname, "../../../lib/settings/nav-registry.ts"),
    "utf8",
  );

  it("requires the DURABLE COMMIT PATH for the live path, OR an active queue", () => {
    expect(LAYOUT).toMatch(
      /const waitlistLive = newClientWaitlistCommitIsDurable\(admission, ctx\.studio\.slug\);/,
    );
    expect(LAYOUT).toMatch(
      /return \(\s*\n\s*waitlistLive \|\|\s*\n\s*\(await hasActiveWaitlistEntries\(await createClient\(\), ctx\.studio\.id\)\)\s*\n\s*\);/,
    );
    expect(LAYOUT).toMatch(/label: "Waitlist",\s*\n\s*href: WAITLIST_PATH,/);
  });

  it("derives the mode from the SERVER-RESOLVED studio, never a browser value", () => {
    expect(LAYOUT).toContain("getNewClientAdmissionMode(ctx.studio)");
    expect(LAYOUT).not.toContain("isNewClientWaitlistEnabled");
    expect(LAYOUT).not.toContain("isNewClientWaitlistDurableEnabled");
    expect(LAYOUT).not.toMatch(/searchParams|useSearchParams|props\.slug/);
  });

  it("hiding the TAB never hides the DATA — the page has no flag gate", () => {
    const PAGE = readFileSync(
      path.resolve(__dirname, "../../../app/(app)/settings/waitlist/page.tsx"),
      "utf8",
    );
    expect(PAGE).not.toMatch(/isNewClientWaitlist(Durable)?Enabled/);
  });

  it("is an owner-only entry", () => {
    expect(LAYOUT).toMatch(/href: WAITLIST_PATH,\s*\n\s*roles: OWNER,\s*\n\s*visibleWhen: waitlistVisible/);
    expect(LAYOUT).toMatch(/if \(ctx\.role !== "owner"\) return false;/);
  });

  it("the flags are genuinely consulted at runtime, and BOTH are required", async () => {
    const { isNewClientWaitlistEnabled, isNewClientWaitlistDurableEnabled } =
      await import("@/lib/booking/new-client-waitlist");
    const originals = [NEW_CLIENT_WAITLIST_SLUGS_ENV, NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV].map(
      (k) => [k, process.env[k]] as const,
    );
    const set = (k: string, v: string | undefined) => {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    };
    const visible = () =>
      isNewClientWaitlistEnabled(SLUG) && isNewClientWaitlistDurableEnabled(SLUG);
    try {
      set(NEW_CLIENT_WAITLIST_SLUGS_ENV, undefined);
      set(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, undefined);
      expect(visible(), "neither flag").toBe(false);

      set(NEW_CLIENT_WAITLIST_SLUGS_ENV, SLUG);
      expect(visible(), "gate only — the queue is still the inbox").toBe(false);

      set(NEW_CLIENT_WAITLIST_SLUGS_ENV, undefined);
      set(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, SLUG);
      expect(visible(), "durable only — new clients book normally again").toBe(false);

      set(NEW_CLIENT_WAITLIST_SLUGS_ENV, ` ${SLUG.toUpperCase()} `);
      expect(visible(), "both, with trim + case folding").toBe(true);

      set(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, `${SLUG}-archive`);
      expect(visible(), "exact match only — no prefix or suffix").toBe(false);
    } finally {
      for (const [k, v] of originals) set(k, v);
    }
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

  it("a REDEEMED invitation is never offered as expirable", async () => {
    scenario.rows = [entry({ id: "e-used", status: "invited" })];
    scenario.count = 1;
    scenario.liveInvitations = [];
    scenario.redeemedInvitations = [{ entry_id: "e-used" }];
    const html = await render({ section: "invited" });
    expect(actionsFor(html)).not.toContain("expire");
    expect(actionsFor(html)).not.toContain("release");
    expect(html).toContain("has been used");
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

  it("WAIT-P1-EXIT — an ORDINARY released row is untouched by that rule", async () => {
    scenario.rows = [entry({ id: "e-setaside", status: "released" })];
    scenario.count = 1;
    scenario.liveInvitations = [];
    scenario.redeemedInvitations = [];
    const html = await render({ section: "released" });
    expect(actionsFor(html)).toEqual(["requeue"]);
    expect(html).not.toContain("used their invitation without booking");
    expect(html).toContain("Return them to it to put them back in line");
  });

  it("WAIT-P1-EXIT — the Released SECTION never instructs, because it is mixed", async () => {
    scenario.rows = [
      entry({ id: "e-plain", status: "released", name: "Plain Person" }),
      entry({ id: "e-shut", status: "released", name: "Shut Person" }),
    ];
    scenario.count = 2;
    scenario.liveInvitations = [];
    scenario.redeemedInvitations = [{ entry_id: "e-shut" }];
    const html = await render({ section: "released" });

    const head = html.slice(
      html.indexOf('data-testid="waitlist-section-released"'),
      html.indexOf("<ul"),
    );
    expect(head, "the section still instructs, above a group it cannot speak for").not.toMatch(
      /back in line|return them/i,
    );

    const rowOf = (id: string) =>
      html.slice(html.indexOf(`data-entry-id="${id}"`), html.indexOf("</li>", html.indexOf(`data-entry-id="${id}"`)));
    expect(rowOf("e-plain")).toMatch(/back in line/i);
    expect(rowOf("e-shut")).toMatch(/used their invitation without booking/i);
    expect(rowOf("e-shut")).not.toMatch(/back in line/i);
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

  it("the invitation window is read ONLY for rows whose controls depend on it", async () => {
    scenario.rows = [entry({ status: "waiting" })];
    scenario.count = 1;
    await render();
    expect(queries.filter((q) => q.table === "new_client_waitlist_invitations" && q.columns !== "expires_at" && q.columns !== DECLINE_COUNT_READ && !isSummaryRead(q))).toHaveLength(0);
    expect(queries.filter((q) => q.table === "new_client_waitlist_invitations" && q.columns === "expires_at")).toHaveLength(1);
    expect(queries.filter((q) => q.table === "new_client_waitlist_entries" && q.columns !== "id,name" && q.columns !== "id,name,released_at")).toHaveLength(5);
    expect(queries.filter((q) => q.table === "new_client_waitlist_entries" && q.columns === "id,name")).toHaveLength(1);
  });

  it("and IS read when a row is invited", async () => {
    scenario.rows = [entry({ id: "e-inv", status: "invited" })];
    scenario.count = 1;
    await render({ section: "invited" });
    const inv = queries.filter((q) => q.table === "new_client_waitlist_invitations" && q.columns !== "expires_at" && q.columns !== DECLINE_COUNT_READ && !isSummaryRead(q));
    expect(inv).toHaveLength(3);
    for (const q of inv) expect(q.orders).toEqual([]);
  });

  it("and when a row is released — the same two reads, not a third", async () => {
    scenario.rows = [entry({ id: "e-rel", status: "released" })];
    scenario.count = 1;
    await render({ section: "released" });
    const inv = queries.filter((q) => q.table === "new_client_waitlist_invitations" && q.columns !== "entry_id,declined_at" && q.columns !== "expires_at" && q.columns !== DECLINE_COUNT_READ && !isSummaryRead(q));
    expect(inv).toHaveLength(2);
    for (const q of inv) expect(q.orders).toEqual([]);
  });

  it("the live invitation is identified STRUCTURALLY, never by chronology", () => {
    const SRC = readFileSync(
      path.join(process.cwd(), "app/(app)/settings/waitlist/page.tsx"),
      "utf8",
    )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const invRead = SRC.slice(SRC.indexOf('from("new_client_waitlist_invitations")'));
    expect(invRead).toMatch(/\.is\("redeemed_at", null\)/);
    expect(invRead).toMatch(/\.is\("expired_at", null\)/);
    expect(invRead).toMatch(/\.is\("released_at", null\)/);
    expect(invRead).not.toMatch(/issued_at/);
  });

  it("CLAIM NEXT IS GONE — it is offered in no queue shape at all", async () => {
    for (const rows of [
      [entry({ id: "c1", status: "claimed" })],
      [entry({ id: "w1", status: "waiting" })],
      [entry({ id: "c1", status: "claimed" }), entry({ id: "w1", status: "waiting" })],
      Array.from({ length: 30 }, (_, i) => entry({ id: `w${i}`, status: "waiting" })),
    ]) {
      reset();
      scenario.rows = rows;
      const html = await render();
      expect(html).not.toContain("Claim next");
      expect(html).not.toContain("Claim the next");
      expect(html).not.toContain('name="count"');
    }
  });

  it("NON-VACUITY — the queue still renders while Claim next does not", async () => {
    scenario.rows = [entry({ id: "w1", status: "waiting", name: "Still Here" })];
    const html = await render();
    expect(html).toContain(">Still Here<");
    expect(html).toMatch(/Waitlist entries:\s*<[^>]*>1</);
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

  it("each section reports its OWN total, and offers its own way through", async () => {
    scenario.rows = [entry({ id: "w1", status: "waiting" })];
    scenario.sectionTotals = { waiting: 250 };
    const html = await render();
    expect(html).toMatch(/Waitlist entries:\s*<[^>]*>250</);
    expect(html).toContain(">(250)<");
    expect(html).not.toContain(">(1)<");
    expect(html).toContain("Showing the first 1 of 250, in queue order.");
    expect(html).toContain('href="/waitlist?section=waiting"');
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
  it("the default view shows the first page AND an actionable way to the rest", async () => {
    scenario.rows = seedSection("claimed", 150);
    const html = await render();

    expect(html).toContain(">Person 1<");
    expect(html).toContain(">Person 100<");
    expect(html).not.toContain(">Person 150<");
    expect(html).toContain("Showing the first 100 of 150, in queue order.");
    expect(html).toContain('data-testid="waitlist-section-all-claimed"');
    expect(html).toContain('href="/waitlist?section=claimed"');
  });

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

  it("NEGATIVE CONTROL — that exact assertion goes RED against the pre-fix read", async () => {
    scenario.rows = seedSection("claimed", 150);
    scenario.ignoreRange = true;
    const html = await render({ section: "claimed", page: "2" });

    expect(() =>
      expect(rowActions(html, "claimed-150")).toContain("release"),
    ).toThrow();

    expect(rowMarkup(html, "claimed-150")).toBeNull();
    expect(rowActions(html, "claimed-150")).toEqual([]);

    expect(actionsFor(html)).toContain("release");
    expect(html).toContain(">Person 1<");
    expect(rowActions(html, "claimed-1")).toContain("release");
  });

  it("PROVES THE CONTROL IS ROW-BOUND — reaching the row is what carries the action", async () => {
    scenario.rows = [];
    const html = await render({ section: "claimed", page: "1" });
    expect(actionsFor(html)).not.toContain("release");
  });

  it("THE ROW SLICE ITSELF IS HONEST — it neither spans rows nor invents one", async () => {
    scenario.rows = [
      entry({ id: "claimed-a", name: "Ada", status: "claimed" }),
      entry({ id: "claimed-b", name: "Bo", status: "claimed" }),
    ];
    const html = await render();

    const a = rowMarkup(html, "claimed-a")!;
    const b = rowMarkup(html, "claimed-b")!;
    expect(a).toContain(">Ada<");
    expect(a).not.toContain(">Bo<");
    expect(b).toContain(">Bo<");
    expect(b).not.toContain(">Ada<");
    expect(a).toContain('name="entry_id" value="claimed-a"');
    expect(a).not.toContain('value="claimed-b"');
    expect(rowActions(html, "claimed-a")).toContain("release");
    expect(rowActions(html, "claimed-b")).toContain("release");
    expect(rowMarkup(html, "claimed-nobody")).toBeNull();
  });

  it("REQ 4 — Claim next cannot create a row the UI is unable to reach", async () => {
    scenario.rows = seedSection("claimed", 250);
    const lastPage = await render({ section: "claimed", page: "3" });
    const row = rowMarkup(lastPage, "claimed-250");
    expect(row, "entry 250 is not on the page at all").not.toBeNull();
    expect(row).toContain(">Person 250<");
    expect(rowActions(lastPage, "claimed-250")).toContain("release");
    expect(lastPage).toContain("Showing 201–250 of 250.");
  });

  it("REQ 2-3 — an expired row past a page keeps its escape too", async () => {
    scenario.rows = seedSection("expired", 150);
    const html = await render({ section: "expired", page: "2" });
    const row = rowMarkup(html, "expired-150");
    expect(row, "expired entry 150 is not on the page at all").not.toBeNull();
    expect(row).toContain(">Person 150<");
    expect(rowActions(html, "expired-150")).toContain("requeue");
  });

  it("REQ 8 — paging windows the DATABASE's order and re-sorts nothing", async () => {
    scenario.rows = seedSection("claimed", 150);
    await render({ section: "claimed", page: "2" });
    expect(readFor("claimed").orders).toEqual([
      ["joined_at", { ascending: true }],
      ["id", { ascending: true }],
    ]);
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

  it("reads the other sections HEAD-ONLY — their counts, none of their rows", async () => {
    scenario.rows = [...seedSection("claimed", 150), ...seedSection("waiting", 7)];
    const html = await render({ section: "claimed", page: "1" });

    const reads = queries.filter((q) => q.table === "new_client_waitlist_entries" && q.columns !== "id,name" && q.columns !== "id,name,released_at");
    expect(reads).toHaveLength(5);
    const listed = reads.filter((q) => q.options.head === false);
    expect(listed).toHaveLength(1);
    expect(
      listed[0]!.filters.some((f) => f[0] === "eq" && f[1] === "status" && f[2] === "claimed"),
    ).toBe(true);
    for (const q of reads) expect(q.options.count).toBe("exact");

    expect(html).not.toContain('data-entry-status="waiting"');
  });

  it("returns from a focused section to the complete waiting list through its view link", async () => {
    scenario.rows = seedSection("claimed", 150);
    const html = await render({ section: "claimed", page: "2" });
    const nav = /<nav[^>]*aria-label="Waitlist views"[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1];
    expect(nav).toBeTruthy();
    expect(nav).toMatch(/<a\b[^>]*href="\/waitlist"[^>]*>Waiting</);
  });

  it("renders prev/next only where there is somewhere to go", async () => {
    scenario.rows = seedSection("claimed", 150);
    const first = await render({ section: "claimed", page: "1" });
    expect(first).not.toContain('data-testid="waitlist-page-prev"');
    expect(first).toContain('href="/waitlist?section=claimed&amp;page=2"');

    reset();
    scenario.rows = seedSection("claimed", 150);
    const second = await render({ section: "claimed", page: "2" });
    expect(second).toContain('data-testid="waitlist-page-prev"');
    expect(second).not.toContain('data-testid="waitlist-page-next"');

    reset();
    scenario.rows = seedSection("claimed", 40);
    const only = await render({ section: "claimed", page: "1" });
    expect(only).not.toContain('data-testid="waitlist-page-prev"');
    expect(only).not.toContain('data-testid="waitlist-page-next"');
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

  it("a terminal status is not a section, even though it is a real status", async () => {
    scenario.rows = seedSection("waiting", 2);
    const html = await render({ section: "removed" });
    expect(html).toContain('data-view="waiting"');
    expect(html).not.toContain('data-entry-status="removed"');
    expect(html).toContain('data-entry-status="waiting"');
  });

  it("a junk, zero or negative page lands on page ONE, never on nothing", async () => {
    for (const bad of ["0", "-3", "abc", ""]) {
      reset();
      scenario.rows = seedSection("claimed", 150);
      const html = await render({ section: "claimed", page: bad });
      expect(html, bad).toContain(">Person 1<");
      expect(html, bad).toContain("Showing 1–100 of 150.");
    }
  });

  it("a repeated param takes the first value rather than joining them", async () => {
    scenario.rows = seedSection("claimed", 150);
    const html = await render({ section: ["claimed", "waiting"], page: ["2", "9"] });
    expect(html).toContain("Showing 101–150 of 150.");
  });

  it("PAST THE END says so, and offers the way back", async () => {
    scenario.rows = seedSection("claimed", 150);
    const html = await render({ section: "claimed", page: "7" });
    expect(html).toContain("That page is past the end of this group");
    expect(html).toContain('data-testid="waitlist-page-first"');
    expect(html).not.toContain("Nobody is in this group right now.");
    expect(html).toContain(">(150)<");
  });

  it("an EMPTY focused group answers, rather than vanishing", async () => {
    scenario.rows = seedSection("waiting", 3);
    const html = await render({ section: "released" });
    expect(html).toContain("Nobody is in this group right now.");
    expect(html).not.toContain("That page is past the end");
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
  it("a WAITING row offers no Claim, and the word appears nowhere", async () => {
    scenario.rows = [entry({ id: "w1", status: "waiting", name: "Ada Waiting" })];
    const html = await render();

    expect(html).toContain(">Ada Waiting<");
    expect(rowActions(html, "w1")).toEqual([]);
    expect(visibleText(html)).not.toMatch(/\bclaim/i);
  });

  it("NO section, in any state, renders the word", async () => {
    scenario.rows = [
      entry({ id: "w1", status: "waiting" }),
      entry({ id: "c1", status: "claimed" }),
      entry({ id: "i1", status: "invited" }),
      entry({ id: "x1", status: "expired" }),
      entry({ id: "r1", status: "released" }),
    ];
    scenario.liveInvitations = liveInvitationFor("i1");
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
});

describe("what each state and control is CALLED", () => {
  it("a claimed row is shown as READY TO INVITE", async () => {
    scenario.rows = [entry({ id: "c1", status: "claimed", name: "Bo Ready" })];
    const html = await render();

    expect(html).toContain("Ready to invite");
    expect(html).toContain(">Bo Ready<");
    expect(html).toContain('data-testid="waitlist-section-claimed"');
    expect(visibleText(html)).not.toMatch(/\bheld\b/i);
  });

  it("a claimed row's release control reads SET ASIDE, not a false promise", async () => {
    scenario.rows = [entry({ id: "c1", status: "claimed" })];
    const html = await render();

    expect(rowActions(html, "c1")).toContain("release");
    const row = rowMarkup(html, "c1")!;
    expect(row).toContain("Set aside");
    expect(row).not.toContain("Return to waitlist");
    expect(row).not.toMatch(/>Release</);
    expect(row).not.toContain("Cancel invitation");

    expect(row).toContain('data-testid="waitlist-action-help-release"');
    expect(row).toContain("You can return them to the waitlist later.");
  });

  it("an invited row's release control reads CANCEL INVITATION", async () => {
    scenario.rows = [entry({ id: "i1", status: "invited" })];
    scenario.liveInvitations = liveInvitationFor("i1");
    const html = await render({ section: "invited" });

    expect(rowActions(html, "i1")).toContain("release");
    const row = rowMarkup(html, "i1")!;
    expect(row).toContain("Cancel invitation");
    expect(row).not.toContain("Return to waitlist");
    expect(row).not.toMatch(/>Release</);
  });

  it("the three lifecycle actions keep distinct labels across views", async () => {
    scenario.rows = [
      entry({ id: "c1", status: "claimed" }),
      entry({ id: "i1", status: "invited" }),
      entry({ id: "r1", status: "released" }),
    ];
    scenario.liveInvitations = liveInvitationFor("i1");
    const claimed = rowMarkup(await render(), "c1");
    const invited = rowMarkup(await render({ section: "invited" }), "i1");
    const released = rowMarkup(await render({ section: "released" }), "r1");

    expect(claimed).toContain("Set aside");
    expect(invited).toContain("Cancel invitation");
    expect(released).toContain("Return to waitlist");

    expect(claimed).not.toContain("Return to waitlist");
    expect(invited).not.toContain("Return to waitlist");
    expect(claimed).not.toContain("Cancel invitation");
    expect(released).not.toContain("Set aside");
  });

  it("requeue reads RETURN TO WAITLIST on expired and released rows", async () => {
    scenario.rows = [
      entry({ id: "x1", status: "expired" }),
      entry({ id: "r1", status: "released" }),
    ];
    const html = await render({ tab: "history" });

    for (const id of ["x1", "r1"]) {
      expect(rowActions(html, id), id).toContain("requeue");
      expect(rowMarkup(html, id), id).toContain("Return to waitlist");
      expect(rowMarkup(html, id), id).not.toContain("Return to queue");
    }
  });
});

describe("the wiring underneath is untouched", () => {
  it("both claim server actions still exist and are still exported", async () => {
    const actions = await import("@/app/(app)/settings/waitlist/actions");
    expect(typeof actions.claimWaitlistEntryAction).toBe("function");
    expect(typeof actions.claimNextWaitlistEntriesAction).toBe("function");
  });

  it("every lifecycle command is still reached by the action layer", async () => {
    const src = readFileSync(
      path.resolve(__dirname, "../../../app/(app)/settings/waitlist/actions.ts"),
      "utf8",
    );
    for (const command of [
      "claim_new_client_waitlist_entry",
      "claim_new_client_waitlist_entries",
      "release_new_client_waitlist_entry",
      "expire_new_client_waitlist_invitation",
      "requeue_new_client_waitlist_entry",
      "remove_new_client_waitlist_entry",
    ]) {
      expect(src, command).toContain(command);
    }
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    for (const deferred of [
      "issue_new_client_waitlist_invitation",
      "redeem_new_client_waitlist_invitation",
      "record_new_client_waitlist_conversion",
    ]) {
      expect(code, deferred).not.toContain(deferred);
    }
    expect(code).toContain("createAdminClient");
  });

  it("the PAGE no longer invokes either claim action", async () => {
    const src = readFileSync(
      path.resolve(__dirname, "../../../app/(app)/settings/waitlist/page.tsx"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toContain("claimWaitlistEntryAction");
    expect(src).not.toContain("claimNextWaitlistEntriesAction");
    expect(src).toContain("releaseWaitlistEntryAction");
    expect(src).toContain("requeueWaitlistEntryAction");
  });
});

describe("WAIT-04A — what the queue may claim about a row", () => {
  it("a public-form joiner renders a join date AND a wait", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    const html = await render();

    expect(html).toContain('data-testid="joined-known"');
    expect(html).toContain("Joined");
    expect(html).toMatch(/waiting/);
    expect(html).not.toContain('data-testid="joined-note"');
    expect(html).not.toContain('data-testid="entry-origin"');
  });

  it("an operator-supplied date renders the wait AND says where the date came from", async () => {
    scenario.rows = [
      entry({
        source: "legacy_import",
        joined_at_provenance: "operator_supplied",
        joined_at: "2025-03-04T09:00:00.000Z",
      }),
    ];
    scenario.count = 1;
    const html = await render();

    expect(html).toContain('data-testid="joined-known"');
    expect(html).toContain("from studio records");
    expect(html).toMatch(/2025/);
    expect(html).toContain('data-testid="entry-origin"');
    expect(html).toContain("From studio records");
  });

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

  it("DIFFERENTIAL CONTROL — the same row and date render differently by provenance alone", async () => {
    const joined_at = "2026-09-16T12:00:00.000Z";

    scenario.rows = [entry({ source: "legacy_import", joined_at_provenance: "unknown", joined_at })];
    scenario.count = 1;
    const unknownHtml = await render();

    reset();
    scenario.rows = [entry({ joined_at })];
    scenario.count = 1;
    const formHtml = await render();

    expect(unknownHtml).not.toEqual(formHtml);
    expect(formHtml).toContain('data-testid="joined-known"');
    expect(unknownHtml).toContain('data-testid="joined-unknown"');
  });

  it("an unrecognised provenance fails to UNKNOWN, never to a confident date", async () => {
    scenario.rows = [entry({ source: "legacy_import", joined_at_provenance: "from_the_future" })];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain('data-testid="joined-unknown"');
  });

  it("a practitioner-added row says who put them there", async () => {
    scenario.rows = [entry({ source: "practitioner", joined_at_provenance: "operator_supplied" })];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain("Added by the studio");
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

  it("asks for nothing at all when no row is listed", async () => {
    scenario.rows = [];
    scenario.count = 0;
    await render();
    expect(queries.some((q) => q.table === "new_client_waitlist_entry_preferences")).toBe(false);
  });

  it("an unrecorded preference offers the control with NOTHING pre-selected", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    const html = await render();

    expect(html).toContain('data-testid="availability-unrecorded"');
    expect(html).toContain("Availability not recorded");
    expect(html).toMatch(/<option value="" selected="">Choose/);
    expect(html).toContain(">Record<");
  });

  it("a recorded preference renders the value and when it was last confirmed", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    scenario.preferences = [
      {
        entry_id: "entry-1",
        preference: "weekends",
        confirmed_at: "2026-09-01T09:00:00.000Z",
      },
    ];
    const html = await render();

    expect(html).toContain('data-testid="availability-current"');
    expect(html).toMatch(/Available weekends/i);
    expect(html).toContain('data-testid="availability-confirmed"');
    expect(html).toContain(">Update<");
    expect(html).toMatch(/<option value="weekends" selected="">/);
  });

  it("a preference value outside the three the CHECK permits is not rendered", async () => {
    scenario.rows = [entry()];
    scenario.count = 1;
    scenario.preferences = [
      { entry_id: "entry-1", preference: "alternate tuesdays", confirmed_at: null },
    ];
    const html = await render();
    expect(html).not.toContain("alternate tuesdays");
    expect(html).toContain('data-testid="availability-unrecorded"');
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

describe("WAIT-04A — the two ways a person reaches the queue", () => {
  it("offers both, and tells the owner what each does to queue position", async () => {
    scenario.rows = [];
    scenario.count = 0;
    const html = await render();

    expect(html).toContain('data-testid="add-to-waitlist"');
    expect(html).toContain("They asked today");
    expect(html).toContain("They were already waiting");
    expect(html).toContain("back of the queue");
  });

  it("the import form makes 'I have no date' a first-class answer, not a blank field", async () => {
    scenario.rows = [];
    scenario.count = 0;
    const html = await render();
    expect(html).toContain('data-testid="add-tab-import"');
  });

  it("the owner panel forecasts NOTHING to a prospect", async () => {
    scenario.rows = [];
    scenario.count = 0;
    const html = await render();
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
});

describe("WAIT-04A — truncation copy is provenance-neutral", () => {
  function truncated(rows: Array<Record<string, unknown>>, total: number) {
    scenario.rows = rows;
    scenario.count = total;
  }

  it("an UNKNOWN imported row cannot coexist with a 'longest-waiting' claim", async () => {
    truncated(
      [
        entry({ id: "entry-0", name: "Ada" }),
        entry({
          id: "entry-1",
          name: "Grace",
          source: "legacy_import",
          joined_at_provenance: "unknown",
          joined_at: "2026-09-16T12:00:00.000Z",
        }),
      ],
      140,
    );
    const html = await render();

    expect(html).toContain("Showing the first 2 of 140, in queue order.");
    expect(html).not.toContain("longest-waiting");
    expect(html).not.toMatch(/longest|waited longest|been waiting longest/i);
  });

  it("the neutral sentence still appears when every row IS a known joiner", async () => {
    truncated(
      Array.from({ length: 3 }, (_, i) => entry({ id: `entry-${i}`, name: `P${i}` })),
      99,
    );
    const html = await render();
    expect(html).toContain("Showing the first 3 of 99, in queue order.");
    expect(html).not.toContain("longest-waiting");
  });

  it("PER-ROW truth is unchanged: the known row keeps its date and wait, the unknown row has neither", async () => {
    truncated(
      [
        entry({ id: "entry-0", name: "Ada", joined_at: "2025-01-05T09:00:00.000Z" }),
        entry({
          id: "entry-1",
          name: "Grace",
          source: "legacy_import",
          joined_at_provenance: "unknown",
          joined_at: "2026-09-16T12:00:00.000Z",
        }),
      ],
      140,
    );
    const html = await render();

    const known = html.match(/<li[^>]*data-entry-id="entry-0"[\s\S]*?<\/li>/)?.[0];
    const unknown = html.match(/<li[^>]*data-entry-id="entry-1"[\s\S]*?<\/li>/)?.[0];
    expect(known, "the known row did not render").toBeTruthy();
    expect(unknown, "the unknown row did not render").toBeTruthy();

    expect(known!).toContain('data-testid="joined-known"');
    expect(known!).toContain("Joined ");
    expect(known!).toMatch(/2025/);

    expect(unknown!).toContain('data-testid="joined-unknown"');
    expect(unknown!).not.toContain("Joined ");
    expect(unknown!).not.toMatch(/\b2026\b/);
  });

  it("an unknown row does not acquire an ordinal from the surrounding copy", async () => {
    truncated(
      [
        entry({
          id: "entry-1",
          name: "Grace",
          source: "legacy_import",
          joined_at_provenance: "unknown",
        }),
      ],
      250,
    );
    const html = await render();
    const row = html.match(/<li[^>]*data-entry-id="entry-1"[\s\S]*?<\/li>/)?.[0];
    expect(row).toBeTruthy();
    for (const forbidden of [/\bposition\b/i, /\brank\b/i, /\b#\d+\b/, /\b\d+(st|nd|rd|th)\b/i]) {
      expect(row!, `ordinal leaked: ${forbidden}`).not.toMatch(forbidden);
    }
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
      "Texts: consent recorded by the studio on Aug 22, 2026 · they agreed on Mar 1, 2026",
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
      "Texts: consent recorded by the studio on Aug 22, 2026 · they agreed on a day not known",
    );
  });

  it("a row with no mobile says so, and offers no form", async () => {
    const row = await rowOf({ phone: null });
    expect(standing(row)).toBe("Texts: no consent on record · no mobile number on file");
    expect(row).not.toContain('data-testid="sms-consent-form"');
  });

  it("the read never asks for the owner's evidence note, the recorder or the scope", async () => {
    await rowOf({});
    for (const column of [
      "sms_consent_evidence_ref",
      "sms_consent_recorded_by_practitioner_id",
      "sms_consent_scope",
      "sms_consent_text_version",
    ]) {
      expect(entriesQuery().columns).not.toContain(column);
    }
  });
});

describe("closed admission blocks the owner's invite until 0323 is applied (0204 invited_book refuses it)", () => {
  afterEach(() => {
    admissionHolder.stored = null;
    admissionHolder.rule = "absent";
  });

  it("shows NO block under Closed once 0323 is applied (the marker answers true)", async () => {
    admissionHolder.stored = "closed";
    admissionHolder.rule = "applied";
    scenario.rows = [entry({ id: "w1", status: "waiting" })];
    scenario.count = 1;
    const html = await render();
    expect(html).not.toContain("invites-blocked-admission");
    expect(html).toContain('data-testid="invites-closed-invited-only"');
    expect(html).toContain(INVITE_CLOSED_INVITED_ONLY_COPY);
    expect(html).toMatch(/data-testid="invites-closed-invited-only"[^>]*class="[^"]*neutral/);
    expect(html).not.toMatch(/data-testid="invites-closed-invited-only"[^>]*class="[^"]*amber/);
    expect(INVITE_CLOSED_INVITED_ONLY_COPY).toContain("Closed");
    expect(INVITE_CLOSED_INVITED_ONLY_COPY).toMatch(/New clients can’t book or join your waitlist online/);
    expect(INVITE_CLOSED_INVITED_ONLY_COPY).toMatch(/invite here can still book/);
    expect(html).not.toContain(INVITE_ADMISSION_CLOSED_BANNER_COPY);
    expect(html).not.toContain(INVITE_ADMISSION_UNREADABLE_COPY);
  });

  it("the information note is absent whenever Closed is blocked, unreadable, or not Closed", async () => {
    scenario.rows = [entry({ id: "w1", status: "waiting" })];
    scenario.count = 1;
    for (const [stored, rule] of [["closed", "absent"], ["closed", "error"], ["not-a-mode", "applied"], ["waitlist", "applied"], ["open", "applied"]] as const) {
      admissionHolder.stored = stored;
      admissionHolder.rule = rule;
      expect(await render(), `${stored}/${rule}`).not.toContain("invites-closed-invited-only");
    }
  });

  it("a marker failure other than 'absent' pauses invitations without claiming Closed", async () => {
    admissionHolder.stored = "closed";
    admissionHolder.rule = "error";
    scenario.rows = [entry({ id: "w1", status: "waiting" })];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain('data-testid="invites-blocked-admission"');
    expect(html).toContain("We couldn’t check new-client admission, so invitations are paused.");
    expect(html).not.toContain("set to Closed");
  });

  it("says so, names Settings → Booking, and links to it", async () => {
    admissionHolder.stored = "closed";
    scenario.rows = [entry({ id: "w1", status: "waiting" })];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain('data-testid="invites-blocked-admission"');
    expect(html).toContain("New-client admission is set to Closed");
    expect(html).toContain("Settings → Booking");
    expect(html).toContain('href="/settings/booking#new-client-admission"');
    expect(html).not.toContain("No invitation was created");
  });

  it("an UNREADABLE mode pauses invitations without claiming it is Closed", async () => {
    admissionHolder.stored = "not-a-mode";
    scenario.rows = [entry({ id: "w1", status: "waiting" })];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain('data-testid="invites-blocked-admission"');
    expect(html).toContain("We couldn’t check new-client admission, so invitations are paused. Check Settings → Booking.");
    expect(html).not.toContain("set to Closed");
  });

  it.each(["waitlist", "open"])("shows no block under %s", async (mode) => {
    admissionHolder.stored = mode;
    scenario.rows = [entry({ id: "w1", status: "waiting" })];
    scenario.count = 1;
    expect(await render()).not.toContain("invites-blocked-admission");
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

  it("Replies to review (n) is accessible from Responses with an empty waitlist", async () => {
    vi.stubEnv("WAITLIST_TIMES_FEEDBACK", "1");
    followUp.replies = { kind: "ok", n: 2 };
    empty();
    const html = await render({ tab: "responses" });
    expect(html).toContain('data-view="responses"');
    expect(html).toContain("Replies to review (2)");
  });

  it("Needs your attention (n) is accessible from Responses with an empty waitlist", async () => {
    followUp.attention = { kind: "ok", total: 3, shown: [{ id: "a", name: "A" }] };
    empty();
    const html = await render({ tab: "responses" });
    expect(html).toContain('data-view="responses"');
    expect(html).toContain("Needs your attention (3)");
  });

  it("Declined the offered times (n) is accessible from Responses with an empty waitlist", async () => {
    followUp.declined = { kind: "ok", total: 1, shown: [{ id: "d", name: "D" }], ids: new Set(["d"]) };
    empty();
    const html = await render({ tab: "responses" });
    expect(html).toContain('data-view="responses"');
    expect(html).toContain("Declined the offered times (1)");
  });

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

  it("shows the deadline in the studio's zone, the time left, and a summary of the next expiry", async () => {
    scenario.rows = [
      entry({ id: "e-a", status: "invited" }),
      entry({ id: "e-b", status: "invited" }),
      entry({ id: "e-c", status: "invited" }),
    ];
    scenario.count = 3;
    scenario.liveInvitations = [
      { entry_id: "e-a", expires_at: at("2026-08-23T13:30:00Z") }, // 4 h 30 min
      { entry_id: "e-b", expires_at: at("2026-08-24T08:59:00Z") }, // inside 24 h
      { entry_id: "e-c", expires_at: at("2026-08-26T09:00:00Z") }, // 3 days
    ];
    const html = await render({ section: "invited" });
    expect(html).toContain("9:30 AM EDT");
    expect(html).toContain("in 4 h 30 min");
    expect(html).toContain("in 3 days");
    const summary = html.match(/data-testid="invitation-expiry-summary"[^>]*>(.*?)<\/p>/s)?.[1] ?? "";
    expect(summary).toContain("9:30 AM EDT");
    expect(summary).toContain("in 4 h 30 min");
    expect(summary).toContain("2 expire within 24 hours");
    expect(summary).toContain("As of");
    expect((html.match(/data-testid="row-invitation-expiry"/g) ?? []).length).toBe(3);
  });

  it("THE SUMMARY IS STUDIO-WIDE: an earlier expiry OFF this page is the next one, and is counted", async () => {
    scenario.rows = [entry({ id: "e-on-page", status: "invited" })];
    scenario.count = 150;
    scenario.liveInvitations = [{ entry_id: "e-on-page", expires_at: at("2026-08-28T09:00:00Z") }];
    scenario.studioExpiries = [
      { expires_at: at("2026-08-28T09:00:00Z") },
      { expires_at: at("2026-08-23T11:00:00Z") }, // off the page, 2 h
      { expires_at: at("2026-08-23T20:00:00Z") }, // off the page, 11 h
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

  it("exactly 1000 live invitations with an exact count of 1000 IS complete and shows the summary", async () => {
    scenario.rows = [entry({ id: "e-on-page", status: "invited" })];
    scenario.count = 1;
    scenario.liveInvitations = [{ entry_id: "e-on-page", expires_at: at("2026-08-28T09:00:00Z") }];
    scenario.studioExpiries = Array.from({ length: 1000 }, () => ({ expires_at: at("2026-08-28T09:00:00Z") }));
    const html = await render({ section: "invited" });
    expect(html).toContain("invitation-expiry-summary");
  });

  it("an unreadable exact count shows no summary", async () => {
    scenario.rows = [entry({ id: "e-on-page", status: "invited" })];
    scenario.count = 1;
    scenario.liveInvitations = [{ entry_id: "e-on-page", expires_at: at("2026-08-28T09:00:00Z") }];
    scenario.studioExpiryCount = Number.NaN;
    const html = await render({ section: "invited" });
    expect(html).not.toContain("invitation-expiry-summary");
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

  it("a deadline that has passed says so, and is not counted as about to expire", async () => {
    scenario.rows = [entry({ id: "e-old", status: "invited" }), entry({ id: "e-new", status: "invited" })];
    scenario.count = 2;
    scenario.liveInvitations = [
      { entry_id: "e-old", expires_at: at("2026-08-23T08:00:00Z") },
      { entry_id: "e-new", expires_at: at("2026-08-23T10:00:00Z") },
    ];
    const html = await render({ section: "invited" });
    expect(html).toContain('data-state="deadline_passed"');
    expect(html).toContain("It has passed.");
    expect(visibleText(html)).not.toMatch(/in -|-\d+ min/);
    expect(html).toContain("1 expires within 24 hours");
  });

  it("with no open invitation there is no summary line", async () => {
    scenario.rows = [entry({ id: "e-old", status: "invited" })];
    scenario.count = 1;
    scenario.liveInvitations = [{ entry_id: "e-old", expires_at: at("2026-08-23T08:00:00Z") }];
    const html = await render({ section: "invited" });
    expect(html).not.toContain("invitation-expiry-summary");
  });

  it("an UNREADABLE invitation read shows no expiry text at all (never a guess)", async () => {
    scenario.rows = [entry({ id: "e-x", status: "invited" })];
    scenario.count = 1;
    scenario.invitationsError = { code: "57014" };
    const html = await render({ section: "invited" });
    expect(html).not.toContain("row-invitation-expiry");
    expect(html).not.toContain("invitation-expiry-summary");
    expect(html).toContain("could not be checked");
  });

  it("a redeemed entry (no live row) shows no expiry", async () => {
    scenario.rows = [entry({ id: "e-used", status: "invited" })];
    scenario.count = 1;
    scenario.liveInvitations = [];
    scenario.redeemedInvitations = [{ entry_id: "e-used" }];
    const html = await render({ section: "invited" });
    expect(html).not.toContain("row-invitation-expiry");
  });

  it("RULE, not spelling: the expiry text is built only from the live read's expires_at", () => {
    const src = readFileSync(
      path.join(process.cwd(), "app/(app)/settings/waitlist/page.tsx"),
      "utf8",
    );
    const writes = [...src.matchAll(/expiryByEntry\.set\(([^)]*)\)/g)].map((m) => m[1]!.replace(/\s+/g, ""));
    expect(writes).toEqual(["inv.entry_id,inv.expires_at"]);
    expect(src).toMatch(/rowExpiry\(\s*raw,/);
    expect(src).toMatch(/expirySummary\(\s*studioExpiries,/);
    expect(src).not.toMatch(/expirySummary\(\s*\[\.\.\.expiryByEntry/);
    const helper = readFileSync(
      path.join(process.cwd(), "lib/waitlist/invitation-expiry-display.ts"),
      "utf8",
    );
    expect(helper).not.toMatch(/issued_at|issuedAt|TTL|setHours|setDate/);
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

  it("the summary counts PEOPLE (not invitations), links to the view, and carries no name or contact", async () => {
    seed();
    const html = await render();
    const line = html.match(/data-testid="declined-summary"[^>]*>(.*?)<\/p>/s)?.[1] ?? "";
    expect(line).toContain("2 people have declined.");
    expect(line).toContain('href="/waitlist?view=declined"');
    for (const secret of ["Alex", "Bo Tanaka", "alex@example.invalid", "+14165550100", "bo@example.invalid"]) expect(html, secret).not.toContain(secret);
    expect(html).not.toContain('data-testid="declined-people"');
  });

  it("nobody declined: the count says 0 and offers no link", async () => {
    scenario.rows = [entry({ id: "w1", status: "waiting" })];
    scenario.count = 1;
    const html = await render();
    expect(html).toContain("0 people have declined.");
    expect(html).not.toContain("declined-view-link");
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

  it("the declined view lists each person once: name, when they declined in the studio's zone, and an entry link only where it can land", async () => {
    seed();
    const html = await render({ view: "declined" });
    expect(html).toContain('data-testid="declined-people"');
    expect((html.match(/data-testid="declined-row"/g) ?? []).length).toBe(2);
    expect(html).toContain("Alex Rivers");
    expect(html).toContain("Declined Aug 21, 2026, 6:00 AM EDT");
    expect(html).toContain('href="/waitlist?section=waiting#entry-e-a"');
    expect(html).not.toContain("#entry-e-b");
    expect(html).toContain("Their entry is no longer on the waitlist.");
    expect(html.indexOf("Bo Tanaka")).toBeLessThan(html.indexOf("Alex Rivers"));
  });

  it("the three outcomes stay separate: the note names all three, and 'declined' is never said of a passed deadline or a release", async () => {
    seed();
    scenario.rows = [entry({ id: "w1", status: "invited" })];
    scenario.liveInvitations = [{ entry_id: "w1", expires_at: new Date("2026-08-23T08:00:00Z").toISOString() }];
    const html = await render({ view: "declined" });
    expect(html).toContain("“Expired”");
    expect(html).toContain("“Released — reason not recorded”");
    expect((html.match(/data-testid="declined-row"/g) ?? []).length).toBe(2);
    expect(html).not.toContain("Jo Smith");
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

  describe("with the answers gate ON: the page list is not the whole truth", () => {
    const fuRow = (invitationId: string, entryId: string, over: Record<string, unknown> = {}) => ({
      followupId: `f-${invitationId}`, kind: "decline", invitationId, entryId, clientName: "X", openedAt: "2026-08-21T10:00:00.000Z", status: "open",
      whyNotWork: "Mornings are hard", betterTimes: "Weekday evenings", answersErasedAt: null, submittedAt: "2026-08-21T10:00:00.000Z", closedAt: null, eraseBy: null, ...over,
    });
    const withGate = async (list: unknown) => {
      process.env.WAITLIST_DECLINE_ANSWERS = "1";
      followUp.followUps = list;
      try {
        return await render({ view: "declined" });
      } finally {
        delete process.env.WAITLIST_DECLINE_ANSWERS;
        followUp.followUps = null;
      }
    };
    const rowOf = (html: string, id: string) => html.match(new RegExp(`<li[^>]*data-entry-id="${id}"[^>]*data-testid="declined-row"[\\s\\S]*?</li>`))?.[0] ?? "";

    it("a CLOSED follow-up whose answers were erased (which the page list leaves out) reads as removed, never 'No answers on record'", async () => {
      seed();
      followUp.scoped = { i3: { kind: "ok", rows: [fuRow("i3", "e-b", { status: "handled", whyNotWork: null, betterTimes: null, answersErasedAt: "2026-09-01T00:00:00.000Z", closedAt: "2026-08-25T00:00:00.000Z" })] } };
      const html = await withGate({ kind: "ok", rows: [fuRow("i2", "e-a")] });
      const bo = rowOf(html, "e-b");
      expect(bo).toContain("Answer erased");
      expect(bo).not.toContain("Answer not collected");
      expect(followUp.scopedCalls).toEqual(["i3"]);
      expect(rowOf(html, "e-a")).toContain("Mornings are hard");
    });
    it("a person the scoped read finds NO decline follow-up for reads 'Answer not collected'", async () => {
      seed();
      const html = await withGate({ kind: "ok", rows: [fuRow("i2", "e-a")] });
      expect(rowOf(html, "e-b")).toContain("Answer not collected");
      expect(rowOf(html, "e-b")).not.toContain("Answer erased");
    });
    it("a failed scoped read says the answers could not be loaded, never 'none'", async () => {
      seed();
      followUp.scoped = { i3: { kind: "unknown" } };
      const html = await withGate({ kind: "ok", rows: [fuRow("i2", "e-a")] });
      const bo = rowOf(html, "e-b");
      expect(bo).toContain("We couldn’t load their answers just now.");
      expect(bo).not.toContain("Answer not collected");
    });
    it("an unreadable page list does not stop the scoped reads from answering", async () => {
      seed();
      followUp.scoped = { i3: { kind: "ok", rows: [fuRow("i3", "e-b", { whyNotWork: "Too far" })] } };
      const html = await withGate({ kind: "unknown" });
      expect(rowOf(html, "e-b")).toContain("Too far");
      expect(followUp.scopedCalls.sort()).toEqual(["i2", "i3"]);
    });
    it("with the gate OFF no scoped read is made at all", async () => {
      seed();
      await render({ view: "declined" });
      expect(followUp.scopedCalls).toEqual([]);
    });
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

    it("page 1 of 120 people: the 50 newest, with a Next link; reads are 50 scoped, 50 positions, 50 facts, 50 contacts", async () => {
      seed120();
      const html = await renderGated({ view: "declined" });
      expect(rowsIn(html)).toEqual(ids.slice(0, 50));
      expect(html).toContain("Showing 1–50 of 120, newest first. Page 1 of 3.");
      expect(html).toContain('href="/waitlist?view=declined&amp;dpage=2"');
      expect(html).not.toContain("declined-prev");
      expect(followUp.scopedCalls.length).toBe(50);
      expect(queries.filter((q) => q.table === "new_client_waitlist_entries" && q.filters.some((f) => f[0] === "or")).length).toBe(50);
      expect(factIds()).toEqual(ids.slice(0, 50));
      const contactIds = (queries.find((q) => q.columns === "id,email,phone")?.filters.find((f) => f[0] === "in" && f[1] === "id")?.[2] ?? []) as string[];
      expect(contactIds).toEqual(ids.slice(0, 50));
    });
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
    it("a page past the end shows the last page, and an unreadable page number shows page 1", async () => {
      seed120();
      expect(rowsIn(await renderGated({ view: "declined", dpage: "99" }))).toEqual(ids.slice(100));
      expect(rowsIn(await renderGated({ view: "declined", dpage: "0" }))).toEqual(ids.slice(0, 50));
      expect(rowsIn(await renderGated({ view: "declined", dpage: "abc" }))).toEqual(ids.slice(0, 50));
    });
    it("no name or contact detail is in any paging address", async () => {
      seed120();
      const html = await renderGated({ view: "declined", dpage: "2" });
      const nav = html.match(/data-testid="declined-pages"[\s\S]*?<\/nav>/)?.[0] ?? "";
      expect(nav).not.toBe("");
      for (const m of nav.matchAll(/href="([^"]*)"/g)) expect(m[1]!).toMatch(/^\/waitlist\?view=declined(&amp;dpage=\d+)?$/);
    });
    it("50 or fewer people: no paging controls", async () => {
      seed();
      const html = await render({ view: "declined" });
      expect(html).not.toContain("declined-pages");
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
    it("page = floor(entries ahead / 100) + 1, on the entry's own section, with the page only past the first", async () => {
      seedLinks({ "e-a": 250, "e-b": 99 });
      const html = await render({ view: "declined" });
      expect(html).toContain('href="/waitlist?section=waiting&amp;page=3#entry-e-a"');
      expect(html).toContain('href="/waitlist?section=invited#entry-e-b"');
      expect(html).not.toContain("first page of its section");
    });
    it("exactly 100 ahead is page 2", async () => {
      seedLinks({ "e-a": 100, "e-b": 0 });
      expect(await render({ view: "declined" })).toContain("section=waiting&amp;page=2#entry-e-a");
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
      const html = await render({ view: "declined" });
      expect(html).not.toContain("declined-entry-link");
      expect(html).not.toContain("#entry-e-a");
      expect(html).toContain("its page could not be worked out just now");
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
    const html = await render({ view: "declined" });
    expect(html).toContain("A person on the waitlist");
    expect(html).toContain("Their entry could not be read.");
  });

  it("with the answers gate off the rows say answers are not collected (not 'none on record')", async () => {
    seed();
    const html = await render({ view: "declined" });
    expect(html).toContain("Answer not collected");
  });

  it("an unreadable decline read in the view says so, and never 'nobody declined'", async () => {
    seed();
    scenario.declinedError = { code: "57014" };
    const html = await render({ view: "declined" });
    expect(html).toContain('data-testid="declined-unknown"');
    expect(html).not.toContain("Nobody has declined");
  });

  it("a non-owner never reaches the view", async () => {
    seed();
    scenario.role = "practitioner";
    const html = await render({ view: "declined" });
    expect(html).not.toContain("declined-people");
    expect(html).not.toContain("Alex Rivers");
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
