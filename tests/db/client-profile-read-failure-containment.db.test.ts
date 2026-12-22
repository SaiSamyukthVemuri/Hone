import { randomUUID } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  E2E_SERVICE_ROLE_KEY,
  E2E_SUPABASE_URL,
  E2E_WEB_SERVER_ENV,
} from "@/e2e/helpers/local-env";
import { adminQuery, adminTx, seedSession, seedStudio } from "@/tests/db/helpers/harness";

// 0542 records who corrected an audited clinical field, so a fixture edit runs as a studio practitioner.
const editAs = (userId: string, text: string, params: unknown[]) =>
  adminTx(async (q) => {
    await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
    return q(text, params);
  });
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
class NotFoundSignal extends Error {}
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
  usePathname: () => "/clients/containment",
  useParams: () => ({}),
  useSelectedLayoutSegment: () => null,
  notFound: () => {
    throw new NotFoundSignal("notFound");
  },
}));
const svcFault = vi.hoisted(() => ({ target: 0, seen: 0 }));
vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createClient: async (...args: unknown[]) => {
      const immediate = (new Error().stack ?? "").split("\n").slice(2)[0] ?? "";
      if (/clients\/\[id\]\/page\.tsx/.test(immediate)) {
        svcFault.seen += 1;
        if (svcFault.target === -1 || svcFault.target === svcFault.seen) {
          throw new TypeError("PERF02C-INJECTED-CLIENT-FAILURE");
        }
      }
      return (actual.createClient as (...a: unknown[]) => Promise<unknown>)(...args);
    },
  };
});
// Constraint: the clinical-notes summary must not be contained; swallowing its failure would hide the briefing silently.
const notesFault = vi.hoisted(() => ({
  mode: "off" as "off" | "null" | "undefined" | "error",
  seen: 0,
}));
vi.mock("@/lib/clinical-notes/queries", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getClinicalNotesSummary: async (...args: unknown[]) => {
      if (notesFault.mode !== "off") {
        notesFault.seen += 1;
        if (notesFault.mode === "null") return Promise.reject(null);
        if (notesFault.mode === "undefined") return Promise.reject(undefined);
        return Promise.reject(new Error("PERF02C-INJECTED-NOTES-FAILURE"));
      }
      return (
        actual.getClinicalNotesSummary as (...a: unknown[]) => Promise<unknown>
      )(...args);
    },
  };
});
const AREA_TOKEN = "TOKENCONTAINMENTAREA";
const UNAVAILABLE = "could not be loaded";
const CONFIDENT_ABSENCE = [
  "No recorded visits yet.",
  "No charted treatment history yet.",
  "No charted treatments yet.",
];
let clientId = "";
let renderPage: (props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) => Promise<unknown>;
function visibleText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
async function renderOverview(): Promise<{
  text: string;
  didThrow: boolean;
  thrown: unknown;
}> {
  try {
    const el = await renderPage({
      params: Promise.resolve({ id: clientId }),
      searchParams: Promise.resolve({ tab: "overview" }),
    });
    const { renderToStaticMarkup } = await import("react-dom/server");
    return {
      text: visibleText(renderToStaticMarkup(el as never)),
      didThrow: false,
      thrown: undefined,
    };
  } catch (e) {
    return { text: "", didThrow: true, thrown: e };
  }
}
function injectReadError(target: { summary?: boolean; intel?: boolean }): () => void {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    if (url.includes("/rest/v1/session_blocks")) {
      const dec = decodeURIComponent(url);
      const hit = dec.includes("sort_order")
        ? target.summary
        : dec.includes("machine_frequency")
          ? target.intel
          : false;
      if (hit) {
        return new Response(
          JSON.stringify({
            code: "PERF02C-INJECTED",
            message: "injected read failure",
            details: null,
            hint: null,
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        );
      }
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
  return () => void (globalThis.fetch = realFetch);
}
describe("PERF-02C — one clinical read failing cannot take down the wave", () => {
  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
    process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
    const seed = await seedStudio(`perf02c-${randomUUID().slice(0, 6)}`);
    clientId = seed.clientId;
    const { blockId } = await seedSession(seed);
    await editAs(seed.userId, "update public.session_blocks set primary_area = $2 where id = $1", [
      blockId,
      AREA_TOKEN,
    ]);
    const email = `perf02c-${randomUUID().slice(0, 8)}@harness.local`;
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
      [seed.practitionerId, authUser.id, email],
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
    renderPage = (await import("@/app/(app)/clients/[id]/page")).default as typeof renderPage;
  }, 120_000);
  it("baseline: an undisturbed overview shows its real charted data", async () => {
    const { text, didThrow } = await renderOverview();
    expect(didThrow).toBe(false);
    expect(text).toContain(AREA_TOKEN);
    expect(text.toLowerCase()).not.toContain(UNAVAILABLE);
  });
  it("summary read returns an error alone: intelligence still shows real data", async () => {
    const restore = injectReadError({ summary: true });
    let out: Awaited<ReturnType<typeof renderOverview>>;
    try {
      out = await renderOverview();
    } finally {
      restore();
    }
    expect(out.didThrow).toBe(false);
    expect(out.text.toLowerCase()).toContain(UNAVAILABLE);
    expect(out.text).toContain(AREA_TOKEN);
    for (const claim of CONFIDENT_ABSENCE) expect(out.text).not.toContain(claim);
  });
  it("intelligence read returns an error alone: last visit still shows real data", async () => {
    const restore = injectReadError({ intel: true });
    let out: Awaited<ReturnType<typeof renderOverview>>;
    try {
      out = await renderOverview();
    } finally {
      restore();
    }
    expect(out.didThrow).toBe(false);
    expect(out.text.toLowerCase()).toContain(UNAVAILABLE);
    expect(out.text).toContain(AREA_TOKEN);
    for (const claim of CONFIDENT_ABSENCE) expect(out.text).not.toContain(claim);
  });
  it("both reads return errors: two unavailable states, no confident absence", async () => {
    const restore = injectReadError({ summary: true, intel: true });
    let out: Awaited<ReturnType<typeof renderOverview>>;
    try {
      out = await renderOverview();
    } finally {
      restore();
    }
    expect(out.didThrow).toBe(false);
    expect(out.text.toLowerCase()).toContain(UNAVAILABLE);
    for (const claim of CONFIDENT_ABSENCE) expect(out.text).not.toContain(claim);
  });
  it("summary unit REJECTS: the page still renders and the sibling read survives", async () => {
    svcFault.target = 1;
    svcFault.seen = 0;
    let out: Awaited<ReturnType<typeof renderOverview>>;
    try {
      out = await renderOverview();
    } finally {
      svcFault.target = 0;
    }
    expect(
      svcFault.seen,
      "the throw seam never fired: no createClient call was attributed to the page, so this case proved nothing",
    ).toBeGreaterThan(0);
    expect(out.didThrow, "a rejecting unit took the whole page down").toBe(false);
    expect(out.text.toLowerCase()).toContain(UNAVAILABLE);
    expect(out.text).toContain(AREA_TOKEN);
    for (const claim of CONFIDENT_ABSENCE) expect(out.text).not.toContain(claim);
  });
  it("intelligence unit REJECTS: the page still renders and the sibling read survives", async () => {
    svcFault.target = 2;
    svcFault.seen = 0;
    let out: Awaited<ReturnType<typeof renderOverview>>;
    try {
      out = await renderOverview();
    } finally {
      svcFault.target = 0;
    }
    expect(svcFault.seen, "the throw seam never fired").toBeGreaterThan(1);
    expect(out.didThrow, "a rejecting unit took the whole page down").toBe(false);
    expect(out.text.toLowerCase()).toContain(UNAVAILABLE);
    expect(out.text).toContain(AREA_TOKEN);
    for (const claim of CONFIDENT_ABSENCE) expect(out.text).not.toContain(claim);
  });
  it("both units REJECT: still contained, and still no confident absence", async () => {
    svcFault.target = -1;
    svcFault.seen = 0;
    let out: Awaited<ReturnType<typeof renderOverview>>;
    try {
      out = await renderOverview();
    } finally {
      svcFault.target = 0;
    }
    expect(svcFault.seen, "the throw seam never fired").toBeGreaterThan(0);
    expect(out.didThrow, "two rejecting units took the page down").toBe(false);
    expect(out.text.toLowerCase()).toContain(UNAVAILABLE);
    for (const claim of CONFIDENT_ABSENCE) expect(out.text).not.toContain(claim);
  });
  for (const [label, mode, expected] of [
    ["null", "null", null],
    ["undefined", "undefined", undefined],
  ] as const) {
    it(`notes summary rejects with ${label}: the page still fails loudly`, async () => {
      notesFault.mode = mode;
      notesFault.seen = 0;
      let out: Awaited<ReturnType<typeof renderOverview>>;
      try {
        out = await renderOverview();
      } finally {
        notesFault.mode = "off";
      }
      expect(notesFault.seen, "the notes seam never fired").toBeGreaterThan(0);
      expect(
        out.didThrow,
        `a ${label} rejection was swallowed: the page rendered without the clinical briefing and said nothing`,
      ).toBe(true);
      expect(out.thrown).toBe(expected);
    });
  }
  it("notes summary rejects with an ordinary Error: the page still fails loudly", async () => {
    notesFault.mode = "error";
    notesFault.seen = 0;
    let out: Awaited<ReturnType<typeof renderOverview>>;
    try {
      out = await renderOverview();
    } finally {
      notesFault.mode = "off";
    }
    expect(notesFault.seen).toBeGreaterThan(0);
    expect(out.didThrow).toBe(true);
    expect((out.thrown as Error)?.message).toBe("PERF02C-INJECTED-NOTES-FAILURE");
  });
  it("a null notes rejection still fails loudly when a sibling read ALSO failed", async () => {
    notesFault.mode = "null";
    notesFault.seen = 0;
    const restore = injectReadError({ summary: true });
    let out: Awaited<ReturnType<typeof renderOverview>>;
    try {
      out = await renderOverview();
    } finally {
      restore();
      notesFault.mode = "off";
    }
    expect(notesFault.seen).toBeGreaterThan(0);
    expect(out.didThrow, "a contained sibling masked the notes rejection").toBe(true);
    expect(out.thrown).toBe(null);
  });
  it("the sibling block reads stay independently contained while notes is healthy", async () => {
    svcFault.target = -1;
    svcFault.seen = 0;
    let out: Awaited<ReturnType<typeof renderOverview>>;
    try {
      out = await renderOverview();
    } finally {
      svcFault.target = 0;
    }
    expect(svcFault.seen).toBeGreaterThan(0);
    expect(out.didThrow, "the notes fix leaked fail-loud onto the block reads").toBe(false);
    expect(out.text.toLowerCase()).toContain(UNAVAILABLE);
    for (const claim of CONFIDENT_ABSENCE) expect(out.text).not.toContain(claim);
  });
  it("recovers: the next render after a contained failure is healthy again", async () => {
    const { text, didThrow } = await renderOverview();
    expect(didThrow).toBe(false);
    expect(text).toContain(AREA_TOKEN);
    expect(text.toLowerCase()).not.toContain(UNAVAILABLE);
  });
});
