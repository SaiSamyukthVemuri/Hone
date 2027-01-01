import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createServerClient } from "@supabase/ssr";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  E2E_SERVICE_ROLE_KEY,
  E2E_SUPABASE_URL,
  E2E_WEB_SERVER_ENV,
} from "@/e2e/helpers/local-env";
import { adminQuery, adminTx, seedSession, seedStudio } from "@/tests/db/helpers/harness";

// 0747 records who corrected an audited clinical field, so a fixture edit runs as a studio practitioner.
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
  usePathname: () => "/clients/behaviour",
  useParams: () => ({}),
  useSelectedLayoutSegment: () => null,
  notFound: () => {
    throw new NotFoundSignal("notFound");
  },
}));
const ALL_TABS: string[] = (() => {
  const file = path.resolve(__dirname, "../../components/profile-tab.ts");
  const src = readFileSync(file, "utf8");
  const union = src.slice(src.indexOf("export type ProfileTab"));
  const body = union.slice(0, union.indexOf(";"));
  const tabs = [...body.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  if (tabs.length === 0) throw new Error("ProfileTab union not found");
  return tabs;
})();
const T = {
  pinned: "TOKENPINNEDNOTE",
  personal: "TOKENPERSONALNOTES",
  warning: "TOKENPRIVATEWARNING",
  plan: "TOKENTREATMENTPLAN",
  messageSubject: "TOKENMESSAGESUBJECT",
  messageBody: "TOKENMESSAGEBODY",
  consultation: "TOKENCONSULTNOTE",
  skinHair: "TOKENSKINHAIRNOTE",
  budget: "TOKENBUDGETNOTES",
  goal: "TOKENGOALNOTES",
  lastTreatment: "TOKENLASTTREATMENTAREA",
  lastTreatmentDetail: "TOKENLASTTREATMENTREACTION",
  reply: "TOKENMESSAGEREPLY",
} as const;
let clientId = "";
let otherStudioClientId = "";
let chartOwner: Awaited<ReturnType<typeof seedStudio>>;
const MISSING_CLIENT_ID = "00000000-0000-4000-8000-000000000000";
let renderPage: (props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) => Promise<unknown>;
function captureTables(): { taken: string[]; restore: () => void } {
  const taken: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : (input as Request).url;
    if (url.includes("/rest/v1/")) {
      taken.push(url.replace(E2E_SUPABASE_URL, "").replace("/rest/v1/", "").split("?")[0]!);
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
  return { taken, restore: () => void (globalThis.fetch = realFetch) };
}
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
async function seen(tab: string, id = clientId): Promise<string> {
  const el = await renderPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve({ tab }),
  });
  const { renderToStaticMarkup } = await import("react-dom/server");
  return visibleText(renderToStaticMarkup(el as never));
}
const rendered: Record<string, string> = {};
describe("Client Profile — what each tab shows a practitioner", () => {
  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
    process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
    const seed = await seedStudio(`perf2b-${randomUUID().slice(0, 6)}`);
    clientId = seed.clientId;
    chartOwner = seed;
    const { blockId } = await seedSession(seed);
    await editAs(seed.userId, "update public.session_blocks set primary_area = $2, reaction_notes = $3 where id = $1", [
      blockId,
      T.lastTreatment,
      T.lastTreatmentDetail,
    ]);
    const { studioId, practitionerId } = seed;
    await adminQuery(
      `insert into public.client_pinned_notes (client_id, studio_id, text, created_by_practitioner_id)
       values ($1, $2, $3, $4)`,
      [clientId, studioId, T.pinned, practitionerId],
    );
    await adminQuery(
      `insert into public.client_personal_notes
         (client_id, studio_id, personal_notes, private_warnings, updated_by_practitioner_id)
       values ($1, $2, $3, $4, $5)`,
      [clientId, studioId, T.personal, T.warning, practitionerId],
    );
    await adminQuery(
      `insert into public.treatment_plans
         (client_id, studio_id, name, created_by_practitioner_id, suggested_visit_count)
       values ($1, $2, $3, $4, 12)`,
      [clientId, studioId, T.plan, practitionerId],
    );
    const message = await adminQuery(
      `insert into public.client_portal_messages
         (studio_id, client_id, created_by_practitioner_id, subject, body, status, published_at)
       values ($1, $2, $3, $4, $5, 'published', now())
       returning id`,
      [studioId, clientId, practitionerId, T.messageSubject, T.messageBody],
    );
    await adminQuery(
      `insert into public.client_portal_message_replies
         (studio_id, client_id, message_id, body, created_by)
       values ($1, $2, $3, $4, 'client')`,
      [studioId, clientId, (message.rows[0] as { id: string }).id, T.reply],
    );
    await adminQuery(
      `insert into public.client_clinical_notes (client_id, studio_id, practitioner_id, kind, body)
       values ($1, $2, $3, 'consultation', $4), ($1, $2, $3, 'skin_hair_analysis', $5)`,
      [clientId, studioId, practitionerId, T.consultation, T.skinHair],
    );
    await adminQuery(
      `insert into public.client_budget_context
         (client_id, studio_id, budget_level, budget_notes, updated_by_practitioner_id)
       values ($1, $2, 'somewhat_limited', $3, $4)`,
      [clientId, studioId, T.budget, practitionerId],
    );
    await adminQuery(
      `insert into public.treatment_goals (client_id, studio_id, estimated_total_minutes, notes, created_by)
       values ($1, $2, 4800, $3, $4)`,
      [clientId, studioId, T.goal, practitionerId],
    );
    await adminQuery(
      `insert into public.client_intake_forms
         (studio_id, client_id, status, current_step, responses, started_at, submitted_at)
       values ($1, $2, 'submitted', 5, '{}'::jsonb, now(), now())`,
      [studioId, clientId],
    );
    const other = await seedStudio(`perf2b-other-${randomUUID().slice(0, 6)}`);
    otherStudioClientId = other.clientId;
    const email = `perf2b-${randomUUID().slice(0, 8)}@harness.local`;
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
      [practitionerId, authUser.id, email],
    );
    const token = await fetch(`${E2E_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: ANON, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (!token.ok) throw new Error(`local sign-in failed: ${token.status}`);
    const session = (await token.json()) as { access_token: string; refresh_token: string };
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
    for (const tab of ALL_TABS) rendered[tab] = await seen(tab);
  }, 120_000);
  it("renders every tab in the product contract", () => {
    expect(Object.keys(rendered).sort()).toEqual([...ALL_TABS].sort());
    for (const tab of ALL_TABS) expect(rendered[tab]).toContain("Log session");
  });
  it("shows each tab the data that tab owns", () => {
    expect(rendered.overview).toContain(T.pinned);
    expect(rendered.notes).toContain(T.pinned);
    expect(rendered.notes).toContain(T.personal);
    expect(rendered.notes, "private warnings stay unmounted until opened").not.toContain(T.warning);
    expect(rendered.notes).toContain(T.plan);
    expect(rendered.messages).toContain(T.messageSubject);
    expect(rendered.messages).toContain(T.messageBody);
    expect(rendered.messages).toContain(T.reply);
    expect(rendered.notes).toContain(T.consultation);
    expect(rendered.notes).toContain(T.skinHair);
    expect(rendered.notes).toContain(T.budget);
    expect(rendered.sessions).toContain(T.goal);
    expect(rendered.overview).toContain("Needs review");
    expect(rendered.messages).toContain("Intake submitted. Review it from Health & Forms.");
    expect(rendered.messages).not.toContain("Intake not yet submitted");
    expect(rendered.health).toContain("Awaiting review");
    expect(rendered.billing).toContain("Original payment amounts, newest first.");
    expect(rendered.billing).toContain("No receipts yet.");
  });
  it("keeps Overview's deliberately shared dependencies rendering", () => {
    expect(rendered.overview).toContain(T.consultation);
    expect(rendered.overview).toContain(T.skinHair);
    expect(rendered.health).toContain(T.consultation);
    expect(rendered.health).toContain(T.skinHair);
    expect(rendered.messages).toContain("1 unread portal message");
    expect(rendered.messages).not.toContain("No pending portal tasks");
    expect(rendered.overview).not.toContain("unread portal message");
    expect(rendered.overview).toContain(T.lastTreatmentDetail);
    expect(rendered.sessions).toContain(T.lastTreatmentDetail);
  });
  it("shows the last charted areas in the stats above the tab row on every tab", () => {
    // HON-69 approved design: the visit stats render on every tab, and "Last charted" names its areas. Only the area
    // name is shared; the treatment card's detail (its skin response and the rest) stays on Overview and Sessions, pinned below.
    for (const tab of ALL_TABS) expect(rendered[tab], `stats on "${tab}"`).toContain(T.lastTreatment);
  });
  it("does not carry a tab's own data onto tabs that defer it", () => {
    const deferred: Array<[string, string[]]> = [
      [T.personal, ALL_TABS.filter((t) => t !== "notes")],
      [T.warning, ALL_TABS.filter((t) => t !== "notes")],
      [T.plan, ALL_TABS.filter((t) => t !== "notes")],
      [T.messageSubject, ALL_TABS.filter((t) => t !== "messages")],
      [T.messageBody, ALL_TABS.filter((t) => t !== "messages")],
      [T.budget, ALL_TABS.filter((t) => t !== "notes")],
      [T.goal, ALL_TABS.filter((t) => t !== "sessions")],
      [T.pinned, ALL_TABS.filter((t) => t !== "overview" && t !== "notes")],
      [T.reply, ALL_TABS.filter((t) => t !== "messages")],
      [T.lastTreatmentDetail, ALL_TABS.filter((t) => t !== "overview" && t !== "sessions")],
      // HON-69 approved design: Health & Forms has its own Consultation and Skin & hair panels.
      [T.consultation, ALL_TABS.filter((t) => t !== "notes" && t !== "overview" && t !== "health")],
      [T.skinHair, ALL_TABS.filter((t) => t !== "notes" && t !== "overview" && t !== "health")],
    ];
    for (const [token, tabs] of deferred) {
      for (const tab of tabs) {
        expect(rendered[tab], `${token} must not render on "${tab}"`).not.toContain(token);
      }
    }
  });
  it("shows deferred data as soon as the owning tab is opened", async () => {
    for (const [away, owner, token] of [
      ["overview", "notes", T.personal],
      ["overview", "notes", T.plan],
      ["overview", "messages", T.messageSubject],
      ["notes", "sessions", T.goal],
      ["sessions", "notes", T.budget],
      ["notes", "messages", T.reply],
      ["notes", "sessions", T.lastTreatmentDetail],
    ] as const) {
      expect(await seen(away)).not.toContain(token);
      expect(await seen(owner)).toContain(token);
    }
  }, 120_000);
  it("does no profile work for a client it must not serve, on ANY tab", async () => {
    for (const id of [MISSING_CLIENT_ID, otherStudioClientId]) {
      for (const tab of ALL_TABS) {
        const cap = captureTables();
        let signal = "rendered";
        try {
          await seen(tab, id);
        } catch (err) {
          signal = err instanceof NotFoundSignal ? "notFound" : `threw:${(err as Error).name}`;
        } finally {
          cap.restore();
        }
        expect(signal, `tab "${tab}" must refuse this client`).toBe("notFound");
        expect(cap.taken, `tab "${tab}" read more than identity + client`).toEqual([
          "practitioners",
          "clients",
        ]);
      }
    }
  }, 120_000);

  it("opens a practitioner's chart in one read with ordered areas and live passes", async () => {
    const { getSessionWithBlocks } = await import("@/lib/supabase/queries");
    const { sessionId, blockId } = await seedSession(chartOwner);
    const empty = await getSessionWithBlocks(sessionId);
    expect(empty?.blocks.map(b => b.id)).toEqual([blockId]);
    expect(empty?.blocks[0].structured_areas).toEqual([]);
    expect(empty?.blocks[0].electrolysis_entries).toEqual([]);

    const [first, second] = [randomUUID(), randomUUID()].sort();
    await adminQuery(
      `insert into public.session_block_areas (session_block_id, studio_id, area, laterality, display_order)
       values ($1,$2,'Sideburn','right',1), ($1,$2,'Cheek','left',0)`,
      [blockId, chartOwner.studioId],
    );
    await adminQuery(
      `insert into public.electrolysis_entries (id, session_id, block_id, area, pulse_count, created_at, deleted_at)
       values ($1,$3,$4,'Cheek',1,now(),null), ($2,$3,$4,'Cheek',1,now(),null),
              (gen_random_uuid(),$3,$4,'Cheek',1,now(),now())`,
      [second, first, sessionId, blockId],
    );

    const cap = captureTables();
    try {
      const chart = await getSessionWithBlocks(sessionId);
      expect(cap.taken).toEqual(["sessions"]);
      expect(chart?.session.id).toBe(sessionId);
      expect(chart?.session.studio_id).toBe(chartOwner.studioId);
      expect(chart?.blocks.map(b => b.id)).toEqual([blockId]);
      expect(chart?.blocks[0].structured_areas.map(a => a.area)).toEqual(["Cheek", "Sideburn"]);
      expect(chart?.blocks[0].electrolysis_entries.map(e => e.id)).toEqual([first, second]);
      expect(chart?.orphan_entries).toEqual([]);
    } finally {
      cap.restore();
    }
  }, 30_000);
});
