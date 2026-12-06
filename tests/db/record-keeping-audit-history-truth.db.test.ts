import { randomUUID } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  E2E_SERVICE_ROLE_KEY,
  E2E_SUPABASE_URL,
  E2E_WEB_SERVER_ENV,
} from "@/e2e/helpers/local-env";
import { adminQuery, seedStudio } from "@/tests/db/helpers/harness";

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}

const ANON = E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const jar = vi.hoisted(() => new Map<string, string>());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRouter: () => ({
    push: () => {},
    replace: () => {},
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/records",
  useParams: () => ({}),
  useSelectedLayoutSegment: () => null,
}));

const UNAVAILABLE = "could not be loaded";

const CONFIDENT_ABSENCE = "No history recorded yet.";

const HISTORY_PATH = "/rest/v1/record_keeping_audit_events";

const ITEMS = 60;

let studioA = "";
let studioB = "";
let itemIds: string[] = [];
let emptyHistoryItemId = "";
let studioBItemIds: string[] = [];

let getAuditEventsByRecord: typeof import("@/lib/record-keeping/queries").getAuditEventsByRecord;
let AUDIT_HISTORY_ID_CHUNK = 0;
let AUDIT_EVENT_READ_LIMIT = 0;
let renderPage: (props: {
  searchParams: Promise<Record<string, string | undefined>>;
}) => Promise<unknown>;
let renderPrint: (props: {
  searchParams: Promise<Record<string, string | undefined>>;
}) => Promise<unknown>;

const seenHistoryUrls: string[] = [];

function injectHistoryFailure(failIdsContaining: string | null): {
  restore: () => void;
  failed: () => number;
} {
  const realFetch = globalThis.fetch;
  let failed = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    if (href.includes(HISTORY_PATH)) {
      seenHistoryUrls.push(decodeURIComponent(href));
      if (failIdsContaining && href.includes(failIdsContaining)) {
        failed += 1;
        return new Response(
          JSON.stringify({
            code: "RK-HISTORY-INJECTED",
            message: "injected read failure",
            details: null,
            hint: null,
          }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        );
      }
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
  return {
    restore: () => void (globalThis.fetch = realFetch),
    failed: () => failed,
  };
}

function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function renderRecords(): Promise<string> {
  return toHtml(await renderPage({ searchParams: Promise.resolve({}) }));
}

async function toHtml(el: unknown): Promise<string> {
  const { renderToPipeableStream } = await import("react-dom/server");
  const { Writable } = await import("node:stream");
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const stream = renderToPipeableStream(el as never, {
      onAllReady() {
        const sink = new Writable({
          write(c: Buffer, _e: unknown, cb: () => void) {
            chunks.push(Buffer.from(c));
            cb();
          },
          final(cb: () => void) {
            resolve(Buffer.concat(chunks).toString("utf8"));
            cb();
          },
        });
        stream.pipe(sink);
      },
      onError: reject,
    });
  });
}

async function renderPrintWithHistory(): Promise<string> {
  const el = await renderPrint({
    searchParams: Promise.resolve({ section: "sterile", history: "1" }),
  });
  return toHtml(el);
}

async function seedItems(studioId: string, count: number): Promise<string[]> {
  await adminQuery(
    `insert into public.record_keeping_sterile_items
       (studio_id, date_purchased, item_description, manufacturer_name, lot_number)
     select $1, current_date - (g % 300), 'Truth pack ' || lpad(g::text, 4, '0'),
            'Truth Supplies', 'LOT' || lpad(g::text, 6, '0')
       from generate_series(1, $2::int) g`,
    [studioId, count],
  );
  const rows = await adminQuery(
    `select id from public.record_keeping_sterile_items
      where studio_id = $1 order by item_description`,
    [studioId],
  );
  return rows.rows.map((r: { id: string }) => r.id);
}

describe("record-keeping audit history — a failed read is never an absence", () => {
  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
    process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;

    const a = await seedStudio(`rkhist-a-${randomUUID().slice(0, 6)}`);
    const b = await seedStudio(`rkhist-b-${randomUUID().slice(0, 6)}`);
    studioA = a.studioId;
    studioB = b.studioId;
    await seedItems(studioA, ITEMS);
    studioBItemIds = await seedItems(studioB, 2);

    const ordered = await adminQuery(
      `select id from public.record_keeping_sterile_items
        where studio_id = $1 order by date_purchased desc, created_at desc`,
      [studioA],
    );
    itemIds = ordered.rows.map((r: { id: string }) => r.id);
    expect(itemIds.length).toBe(ITEMS);

    emptyHistoryItemId = itemIds[itemIds.length - 1];
    await adminQuery(
      `delete from public.record_keeping_audit_events
        where studio_id = $1 and record_id = $2`,
      [studioA, emptyHistoryItemId],
    );

    const email = `rkhist-${randomUUID().slice(0, 8)}@harness.local`;
    const password = `Pw-${randomUUID()}`;
    const created = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
      method: "POST",
      headers: {
        apikey: E2E_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    if (!created.ok) throw new Error(`local GoTrue createUser failed: ${created.status}`);
    const authUser = (await created.json()) as { id: string };
    await adminQuery(
      "update public.practitioners set user_id = $2, email = $3 where id = $1",
      [a.practitionerId, authUser.id, email],
    );

    const token = await fetch(`${E2E_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: ANON, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (!token.ok) throw new Error(`local sign-in failed: ${token.status}`);
    const session = (await token.json()) as {
      access_token: string;
      refresh_token: string;
    };
    const writer = createServerClient(E2E_SUPABASE_URL, ANON, {
      cookies: {
        getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
        setAll: (list: Array<{ name: string; value: string }>) =>
          list.forEach(({ name, value }) => jar.set(name, value)),
      },
    });
    await writer.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });
    if (jar.size === 0) throw new Error("no auth cookie was written");

    const mod = await import("@/lib/record-keeping/queries");
    getAuditEventsByRecord = mod.getAuditEventsByRecord;
    AUDIT_HISTORY_ID_CHUNK = mod.AUDIT_HISTORY_ID_CHUNK;
    AUDIT_EVENT_READ_LIMIT = mod.AUDIT_EVENT_READ_LIMIT;
    renderPage = (await import("@/app/(app)/records/page"))
      .default as typeof renderPage;
    renderPrint = (await import("@/app/(app)/records/print/page"))
      .default as typeof renderPrint;
  }, 180_000);

  it("baseline: the healthy read returns real history and reports nothing missing", async () => {
    const out = await getAuditEventsByRecord(studioA, "sterile_item", itemIds);
    expect(out.byRecord.size).toBe(ITEMS - 1);
    expect(out.unavailableRecordIds.size).toBe(0);
    expect(out.byRecord.get(itemIds[0])?.length).toBeGreaterThan(0);
  });

  it("a record that genuinely has no history is EMPTY, not unavailable", async () => {
    const out = await getAuditEventsByRecord(studioA, "sterile_item", itemIds);
    expect(out.byRecord.has(emptyHistoryItemId)).toBe(false);
    expect(out.unavailableRecordIds.has(emptyHistoryItemId)).toBe(false);
  });

  it("one chunk fails: only that chunk is UNKNOWN, every other chunk keeps its real events", async () => {
    expect(ITEMS).toBeGreaterThan(AUDIT_HISTORY_ID_CHUNK);
    const doomed = itemIds.slice(0, AUDIT_HISTORY_ID_CHUNK);
    const survivors = itemIds.slice(AUDIT_HISTORY_ID_CHUNK);

    const gate = injectHistoryFailure(doomed[0]);
    let out: Awaited<ReturnType<typeof getAuditEventsByRecord>>;
    try {
      out = await getAuditEventsByRecord(studioA, "sterile_item", itemIds);
    } finally {
      gate.restore();
    }

    expect(gate.failed()).toBe(1);

    for (const id of doomed) {
      expect(out.unavailableRecordIds.has(id)).toBe(true);
      expect(out.byRecord.has(id)).toBe(false);
    }
    for (const id of survivors) {
      expect(out.unavailableRecordIds.has(id)).toBe(false);
    }
    expect(out.byRecord.size).toBe(survivors.length - 1);
  });

  it("THE UI: a failed chunk never adds an absence claim, and says what happened", async () => {
    const count = (hay: string, needle: string) => hay.split(needle).length - 1;

    const healthy = visibleText(await renderRecords());
    const healthyAbsence = count(healthy, CONFIDENT_ABSENCE);
    expect(healthyAbsence).toBe(1);
    expect(count(healthy.toLowerCase(), UNAVAILABLE)).toBe(0);

    const doomed = itemIds.slice(0, AUDIT_HISTORY_ID_CHUNK);
    const gate = injectHistoryFailure(doomed[0]);
    let failingHtml = "";
    try {
      failingHtml = await renderRecords();
    } finally {
      gate.restore();
    }
    expect(gate.failed()).toBe(1);

    const failing = visibleText(failingHtml);
    expect(count(failing, CONFIDENT_ABSENCE)).toBe(healthyAbsence);
    expect(count(failing.toLowerCase(), UNAVAILABLE)).toBe(
      AUDIT_HISTORY_ID_CHUNK,
    );
  }, 120_000);

  it("THE PRINTED DOCUMENT: an unreadable history prints a line, it does not vanish", async () => {
    const count = (hay: string, needle: string) => hay.split(needle).length - 1;

    const healthy = visibleText(await renderPrintWithHistory());
    expect(count(healthy.toLowerCase(), UNAVAILABLE)).toBe(0);
    expect(healthy).toContain("History");

    const doomed = itemIds.slice(0, AUDIT_HISTORY_ID_CHUNK);
    const gate = injectHistoryFailure(doomed[0]);
    let failing = "";
    try {
      failing = visibleText(await renderPrintWithHistory());
    } finally {
      gate.restore();
    }
    expect(gate.failed()).toBe(1);

    expect(count(failing.toLowerCase(), UNAVAILABLE)).toBe(
      AUDIT_HISTORY_ID_CHUNK,
    );
  }, 120_000);

  it("chunking does not widen tenancy: another studio's ids return nothing, and leak nothing", async () => {
    const proof = await adminQuery(
      `select count(*)::int n from public.record_keeping_audit_events
        where studio_id = $1 and record_id = any($2)`,
      [studioB, studioBItemIds],
    );
    expect(proof.rows[0].n).toBeGreaterThan(0);

    seenHistoryUrls.length = 0;
    const gate = injectHistoryFailure(null);
    let out: Awaited<ReturnType<typeof getAuditEventsByRecord>>;
    try {
      out = await getAuditEventsByRecord(studioA, "sterile_item", studioBItemIds);
    } finally {
      gate.restore();
    }

    expect(out.byRecord.size).toBe(0);
    expect(out.unavailableRecordIds.size).toBe(0);

    expect(seenHistoryUrls.length).toBeGreaterThan(0);
    for (const url of seenHistoryUrls) {
      expect(url).toContain(`studio_id=eq.${studioA}`);
      expect(url).toContain("record_type=eq.sterile_item");
      expect(url).not.toContain(`studio_id=eq.${studioB}`);
    }
  });

  it("every chunked request carries the studio filter, at full caller size", async () => {
    seenHistoryUrls.length = 0;
    const gate = injectHistoryFailure(null);
    try {
      await getAuditEventsByRecord(studioA, "sterile_item", itemIds);
    } finally {
      gate.restore();
    }
    expect(seenHistoryUrls.length).toBe(
      Math.ceil(ITEMS / AUDIT_HISTORY_ID_CHUNK),
    );
    for (const url of seenHistoryUrls) {
      expect(url).toContain(`studio_id=eq.${studioA}`);
    }
  });

  it("THE THRESHOLD, measured: the gateway refuses an over-long id list with HTTP 414", async () => {
    const url = (n: number) => {
      const qs = new URLSearchParams();
      qs.append("select", "*");
      qs.append("studio_id", `eq.${studioA}`);
      qs.append("record_type", "eq.sterile_item");
      qs.append(
        "record_id",
        `in.(${Array.from(
          { length: n },
          (_, i) => `${String(i).padStart(8, "0")}-1111-4222-8333-444444444444`,
        ).join(",")})`,
      );
      qs.append("order", "created_at.desc");
      qs.append("limit", String(AUDIT_EVENT_READ_LIMIT));
      return `${E2E_SUPABASE_URL}${HISTORY_PATH}?${qs.toString()}`;
    };
    const call = async (n: number) =>
      (
        await fetch(url(n), {
          headers: {
            apikey: E2E_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`,
          },
        })
      ).status;

    expect(await call(205)).toBe(200);
    expect(await call(206)).toBe(414);

    expect(await call(AUDIT_HISTORY_ID_CHUNK)).toBe(200);
  }, 60_000);

  it("a response cut off at the row ceiling leaves its record-less ids UNKNOWN, not empty", async () => {
    await adminQuery(
      `insert into public.record_keeping_disinfectants
         (studio_id, date_prepared, disinfectant_name, concentration)
       values ($1, current_date, 'Truth disinfectant loud', '1%'),
              ($1, current_date, 'Truth disinfectant quiet', '2%')`,
      [studioA],
    );
    const rows = await adminQuery(
      `select id from public.record_keeping_disinfectants
        where studio_id = $1 order by disinfectant_name`,
      [studioA],
    );
    const ids = rows.rows.map((r: { id: string }) => r.id);
    expect(ids.length).toBe(2);
    const [loud, quiet] = ids;

    await adminQuery(
      `update public.record_keeping_audit_events
          set created_at = now() - interval '10 years'
        where studio_id = $1 and record_id = $2`,
      [studioA, quiet],
    );
    await adminQuery(
      `insert into public.record_keeping_audit_events
         (studio_id, record_type, record_id, action, changed_fields, changes, created_at)
       select $1, 'disinfectant', $2, 'updated', array['notes'], '{}'::jsonb,
              now() + (g || ' seconds')::interval
         from generate_series(1, $3::int) g`,
      [studioA, loud, AUDIT_EVENT_READ_LIMIT],
    );

    const out = await getAuditEventsByRecord(studioA, "disinfectant", ids);
    expect(out.byRecord.get(loud)?.length).toBe(AUDIT_EVENT_READ_LIMIT);
    expect(out.byRecord.has(quiet)).toBe(false);
    expect(out.unavailableRecordIds.has(quiet)).toBe(true);
  }, 60_000);
});
