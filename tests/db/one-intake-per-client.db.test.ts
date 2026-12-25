import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createIntakeRequestForClient, ensureIntakeForClient, openIntakeForInlineView } from "@/lib/intake/queries";
import { loadIntakeForToken } from "@/lib/intake/load-for-token";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));

// The real application code against the real database. Each caller has its own request, so its own transaction.
// `holdBoth` keeps the first answers to each kind of look (forms not deleted, all forms) back until that many callers have one.
// The read that counts sent links asks by form id and is never held: only the callers that send a link make it.
type Look = "live" | "all";
let hold: Record<Look, number> = { live: 0, all: 0 };
let waiting: Record<Look, (() => void)[]> = { live: [], all: [] };
const holdBoth = (n: number) => { hold = { live: n, all: n }; };

const gated: typeof fetch = async (input, init) => {
  const answer = await fetch(input, init);
  const url = String(input instanceof Request ? input.url : input);
  const look: Look = url.includes("deleted_at=is.null") ? "live" : "all";
  if ((init?.method ?? "GET") !== "GET" || !url.includes("/client_intake_forms") || !url.includes("client_id=eq.") || hold[look] === 0) return answer;
  hold[look] -= 1;
  if (hold[look] === 0) waiting[look].splice(0).forEach((go) => go());
  else await new Promise<void>((go) => waiting[look].push(go));
  return answer;
};

const who = (s: SeededStudio) => ({ studioId: s.studioId, clientId: s.clientId, appOrigin: "https://app.test" });
const token = (url: string) => url.split("/intake/")[1]!;
const forms = async (s: SeededStudio) =>
  (await adminQuery(
    `select id, status, requested_by from public.client_intake_forms where studio_id = $1 and client_id = $2 and deleted_at is null order by created_at`,
    [s.studioId, s.clientId],
  )).rows as { id: string; status: string; requested_by: string | null }[];
const finish = (id: string) =>
  adminQuery(`update public.client_intake_forms set status = 'submitted', submitted_at = now() where id = $1`, [id]);

beforeEach(() => {
  vi.stubEnv("INTAKE_SIGNING_SECRET", "x".repeat(40));
  holdBoth(0);
  waiting = { live: [], all: [] };
  vi.mocked(createAdminClient).mockImplementation(() =>
    createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { global: { fetch: gated }, auth: { persistSession: false, autoRefreshToken: false } }));
});
afterAll(closePool);

describe("one intake form for each client", () => {
  it("two callers that both saw no form make one, twenty times out of twenty", async () => {
    const made: number[] = [];
    for (let i = 0; i < 20; i++) {
      const s = await seedStudio(`one-intake-${i}`);
      holdBoth(2);
      const [a, b] = await Promise.all([openIntakeForInlineView(who(s)), openIntakeForInlineView(who(s))]);
      const all = await forms(s);
      made.push(all.length);
      if (all.length === 1) expect([a?.id, b?.id]).toEqual([all[0]!.id, all[0]!.id]);
    }
    expect(made).toEqual(Array(20).fill(1));
  }, 60_000);

  it("a booking message and the page opening together also share one form", async () => {
    const s = await seedStudio("one-intake-mixed");
    holdBoth(4);
    const opened = await Promise.all([
      ensureIntakeForClient(who(s)), openIntakeForInlineView(who(s)), ensureIntakeForClient(who(s)), openIntakeForInlineView(who(s)),
    ]);
    const [only, ...more] = await forms(s);
    expect(more).toEqual([]);
    expect(opened.map((o) => o?.id)).toEqual(Array(4).fill(only!.id));
  });

  it("a finished form stays finished, and nothing blank appears beside it", async () => {
    const s = await seedStudio("one-intake-finished");
    holdBoth(2);
    const [a] = await Promise.all([openIntakeForInlineView(who(s)), openIntakeForInlineView(who(s))]);
    await finish(a!.id);
    expect(await Promise.all([openIntakeForInlineView(who(s)), ensureIntakeForClient(who(s))])).toEqual([null, null]);
    expect(await forms(s)).toEqual([{ id: a!.id, status: "submitted", requested_by: null }]);
  });

  it("a link sent earlier opens the same form afterwards", async () => {
    const s = await seedStudio("one-intake-link");
    const sent = await ensureIntakeForClient(who(s));
    const later = await openIntakeForInlineView(who(s));
    expect(later!.id).toBe(sent!.id);
    expect(await loadIntakeForToken(token(sent!.url))).toMatchObject({ ok: true, alreadySubmitted: false });
    await finish(sent!.id);
    expect(await loadIntakeForToken(token(sent!.url))).toMatchObject({ ok: true, alreadySubmitted: true });
  });

  it("staff can still ask for a new form on purpose", async () => {
    const s = await seedStudio("one-intake-staff");
    const first = await openIntakeForInlineView(who(s));
    await finish(first!.id);
    const asked = await createIntakeRequestForClient({ ...who(s), requestedBy: s.practitionerId });
    expect((await openIntakeForInlineView(who(s)))!.id).toBe(asked!.id);
    expect(await forms(s)).toEqual([
      { id: first!.id, status: "submitted", requested_by: null },
      { id: asked!.id, status: "in_progress", requested_by: s.practitionerId },
    ]);
  });

  it("works for a client whose earlier forms were deleted", async () => {
    const s = await seedStudio("one-intake-deleted");
    for (let i = 0; i < 2; i++) {
      const opened = await openIntakeForInlineView(who(s));
      await adminQuery(`update public.client_intake_forms set deleted_at = now() where id = $1`, [opened!.id]);
    }
    holdBoth(2);
    await Promise.all([openIntakeForInlineView(who(s)), openIntakeForInlineView(who(s))]);
    expect(await forms(s)).toHaveLength(1);
  });

  it("opens nothing for a client of another studio", async () => {
    const mine = await seedStudio("one-intake-mine");
    const theirs = await seedStudio("one-intake-theirs");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await openIntakeForInlineView({ ...who(mine), clientId: theirs.clientId })).toBeNull();
    quiet.mockRestore();
    expect(await forms(theirs)).toEqual([]);
  });
});
