import { replayPair } from "../../helpers/replay";
import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Args = Record<string, unknown>;
const h = vi.hoisted(() => ({
  user: { id: "operator-1", email: "operator@example.test" } as { id: string; email: string } | null,
  role: "owner",
  answers: {} as Record<string, { data: unknown; error?: unknown }>,
  calls: [] as { by: string; fn: string; args: Record<string, unknown> }[],
  log: vi.fn(async () => true),
}));
const STUDIO = "11111111-1111-4111-8111-111111111111", SESSION = "22222222-2222-4222-8222-222222222222";
const rpc = (by: string) => async (fn: string, args: Args) => { h.calls.push({ by, fn, args }); if (fn === "request_support_access" && h.calls.length > 1 && (h.answers[fn]?.data as Args)?.status === "asked") return { error: null, data: { status: "already" } }; if (h.answers[fn]?.error === "lost") throw new Error("lost"); return { error: null, ...(h.answers[fn] ?? { data: null }) }; };
// The real one writes the time only in the browser.
vi.mock("@/components/formatted-date-time", () => ({ FormattedDateTime: ({ iso }: { iso: string }) => iso }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email: string } | null) => u?.email === "operator@example.test" }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: h.log }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: h.user }, error: null }) }, rpc: rpc("person") }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => {
  const q: Args = { maybeSingle: async () => ({ data: { name: "Example Studio", timezone: "America/Vancouver" }, error: null }) };
  for (const step of ["select", "eq"]) q[step] = () => q;
  return { from: () => q, rpc: rpc("server") };
} }));
vi.mock("@/lib/supabase/queries", () => {
  const who = async () => ({ practitioner: { id: "p1", role: h.role }, studio: { id: STUDIO, name: "Example Studio", timezone: "America/Vancouver" } });
  return { getCurrentPractitionerWithStudio: who, requirePractitionerWithStudio: who };
});

import { requestSupportAction, stopSupportAction } from "@/app/admin/studios/[id]/support/actions";
import SupportPage from "@/app/admin/studios/[id]/support/page";
import SupportPartPage from "@/app/admin/studios/[id]/support/[session]/[part]/page";
import { answerSupportRequestAction, stopSupportAccessAction } from "@/app/(app)/settings/support-access/actions";
import OwnerPage from "@/app/(app)/settings/support-access/page";
import { OwnerSupportNotice } from "@/lib/support-access/OwnerSupportNotice";
import { supportHistory } from "@/lib/support-access/support";

const row = (over: Args = {}) => ({
  id: SESSION, operator: "operator@example.test", reason: "The booking page shows no free times", parts: ["schedule", "messages"], minutes: 30, state: "waiting", asked_at: "2026-12-24T10:00:00.123456+00:00",
  answer_by: "2026-12-31T10:00:00+00:00", answered_at: null, ends_at: null, stopped_at: null, stopped_side: null, answered_by: null, stopped_by: null, views: [], ...over,
});
const open = (over: Args = {}) => row({ state: "open", answered_by: "owner@example.test", answered_at: "2026-12-24T10:05:00+00:00", ends_at: "2026-12-24T10:35:00+00:00", views: [{ part: "schedule", at: "2026-12-24T10:06:00+00:00" }], ...over });
const html = async (node: Promise<React.ReactNode> | React.ReactNode) => (await new Response(await renderToReadableStream(await node)).text()).replaceAll("<!-- -->", "");
const adminPage = (before?: string) => html(SupportPage({ params: Promise.resolve({ id: STUDIO }), searchParams: Promise.resolve({ before }) }));
const partPage = (part = "schedule") => html(SupportPartPage({ params: Promise.resolve({ id: STUDIO, session: SESSION, part }) }));
const ownerPage = (before?: string) => html(OwnerPage({ searchParams: Promise.resolve({ before }) }));
const request = (over: Args = {}) => requestSupportAction({ studioId: STUDIO, reason: "The booking page shows no free times", parts: ["schedule"], minutes: 30, ...over } as never);

beforeEach(() => { h.user = { id: "operator-1", email: "operator@example.test" }; h.role = "owner"; h.answers = {}; h.calls = []; h.log.mockClear(); });

describe("the operator", () => {
  it("only an operator asks or ends, and a refused try is recorded", async () => {
    h.user = { id: "owner-1", email: "owner@example.test" };
    await expect(request()).rejects.toThrow("Not authorized.");
    await expect(stopSupportAction(STUDIO, SESSION)).rejects.toThrow("Not authorized.");
    await expect(adminPage()).rejects.toThrow("NOT_FOUND");
    await expect(partPage()).rejects.toThrow("NOT_FOUND");
    expect(h.calls).toEqual([]);
    expect(h.log).toHaveBeenCalledTimes(2);
  });

  it("asks with exactly what was chosen, in the operator's name", async () => {
    h.answers.request_support_access = { data: { status: "asked", id: SESSION } };
    expect(await request()).toEqual({ ok: true });
    expect(h.calls).toEqual([{ by: "server", fn: "request_support_access", args: { p_studio: STUDIO, p_reason: "The booking page shows no free times", p_parts: ["schedule"], p_minutes: 30, p_actor: "operator-1", p_actor_email: "operator@example.test" } }]);
  });

  it("stops before the database without a reason, a known part or a known length", async () => {
    for (const bad of [{ reason: " short " }, { reason: "x".repeat(501) }, { parts: [] }, { parts: ["clients"] }, { parts: ["constructor"] }, { minutes: 60 }]) expect((await request(bad)).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("says why a request was not made", async () => {
    h.answers.request_support_access = { data: { status: "no_owner" } };
    expect(await request()).toEqual({ ok: false, error: "This studio has no other owner who can sign in, so nobody can allow it." });
    h.answers.request_support_access = { data: { status: "already" } };
    expect(await request()).toMatchObject({ error: expect.stringContaining("already") });
  });

  it("links to a part only while it is open, and only for the person who asked", async () => {
    const link = `/admin/studios/${STUDIO}/support/${SESSION}/schedule`;
    h.answers.hone_support_history = { data: [row()] };
    expect(await adminPage()).not.toContain(link);
    h.answers.hone_support_history = { data: [open()] };
    const page = await adminPage();
    expect(page).toContain(link);
    expect(page).not.toContain("/settings\"");
    expect(page).not.toContain("Ask the owner</button>");
    h.answers.hone_support_history = { data: [open({ operator: "second@example.test" })] };
    const other = await adminPage();
    expect(other).not.toContain(link);
    expect(other).toContain("Only second@example.test can open these parts.");
  });

  it("offers the form when nothing is running, and never on a failed read", async () => {
    h.answers.hone_support_history = { data: [open({ state: "ended" })] };
    expect(await adminPage()).toContain("Ask the owner</button>");
    h.answers.hone_support_history = { data: null, error: { code: "57014" } };
    const page = await adminPage();
    expect(page).toContain("Support access could not be read");
    expect(page).not.toContain("Ask the owner</button>");
  });

  it("a part shows what the database answers and nothing when it refuses", async () => {
    h.answers.open_support_part = { data: { status: "open", ends_at: "2099-01-01T00:00:00Z", timezone: "UTC", data: { rows: [{ starts_at: "2026-12-24T10:00:00Z", ends_at: "2026-12-24T10:30:00Z", status: "no_show", practitioner: "Example Person" }] } } };
    const page = await partPage();
    expect(page).toContain("Example Person");
    expect(page).toContain("30 min");
    expect(h.calls.at(-1)).toMatchObject({ by: "server", args: { p_studio: STUDIO, p_session: SESSION, p_part: "schedule", p_actor: "operator-1" } });
    for (const [status, text] of [["stopped", "This access was stopped."], ["ended", "The time is over."], ["part_not_allowed", "The owner did not allow this part."], ["waiting", "The owner has not answered yet."]]) {
      h.answers.open_support_part = { data: { status } };
      const closed = await partPage();
      expect(closed).toContain(text);
      expect(closed).not.toContain("Example Person");
    }
    await expect(partPage("clients")).rejects.toThrow("NOT_FOUND");
  });
});

describe("the owner", () => {
  it("allows, refuses and stops as the signed-in person", async () => {
    h.answers = { answer_support_request: { data: { status: "allowed" } }, stop_my_support_access: { data: { status: "stopped" } } };
    expect(await answerSupportRequestAction({ studioId: STUDIO, sessionId: SESSION, allow: true })).toEqual({ ok: true });
    expect(await stopSupportAccessAction({ studioId: STUDIO, sessionId: SESSION })).toEqual({ ok: true });
    h.answers.answer_support_request = { data: { status: "refused" } };
    expect(await answerSupportRequestAction({ studioId: STUDIO, sessionId: SESSION, allow: false })).toEqual({ ok: true });
    expect(h.calls.map(({ by, args }) => [by, args.p_studio, args.p_allow])).toEqual([["person", STUDIO, true], ["person", STUDIO, undefined], ["person", STUDIO, false]]);
  });

  it("cannot answer a request that they made themselves, and is told who can", async () => {
    h.answers.answer_support_request = { data: { status: "own_request" } };
    expect(await answerSupportRequestAction({ studioId: STUDIO, sessionId: SESSION, allow: true })).toEqual({ ok: false, error: "You made this request yourself. Another owner of the studio has to answer it." });
  });

  it("the owner and Hone both read who allowed, refused, stopped or took back, and when", async () => {
    const past = [
      open({ id: "s1", state: "stopped", stopped_at: "2026-12-24T10:20:00+00:00", stopped_side: "studio", stopped_by: "second-owner@example.test" }),
      open({ id: "s2", state: "stopped", stopped_at: "2026-12-24T10:21:00+00:00", stopped_side: "hone", stopped_by: "second@example.test" }),
      row({ id: "s3", state: "refused", answered_at: "2026-12-24T10:05:00+00:00", answered_by: "refuser@example.test" }),
      row({ id: "s4", state: "withdrawn", stopped_at: "2026-12-24T10:06:00+00:00", stopped_side: "hone", stopped_by: "third@example.test" }),
    ];
    h.answers = { my_support_sessions: { data: past }, hone_support_history: { data: past } };
    for (const page of [await ownerPage(), await adminPage()]) {
      const words = page.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").replaceAll(" ,", ",");
      for (const text of [/Allowed 2026-12-24T10:05\S* ?, by owner@example\.test, for 30 minutes/, /Stopped 2026-12-24T10:20\S* ?, by second-owner@example\.test for the studio/, /Stopped 2026-12-24T10:21\S* ?, by second@example\.test for Hone/,
        /Refused 2026-12-24T10:05\S* ?, by refuser@example\.test/, /Taken back 2026-12-24T10:06\S* ?, by third@example\.test for Hone/]) expect(words).toMatch(text);
    }
    expect(() => supportHistory([open({ answered_by: null })])).toThrow();
  });

  it("both sides read that typed names appear as written, and no page promises a view without names", async () => {
    h.answers = { my_support_sessions: { data: [row()] }, hone_support_history: { data: [] } };
    for (const page of [await ownerPage(), await adminPage()]) {
      expect(page).toContain("no client records");
      expect(page).toContain("such as service names, appear as written");
      expect(page).not.toMatch(/No client names\./);
    }
  });

  it("a colleague, a tab of another studio and a stale answer change nothing", async () => {
    h.answers.answer_support_request = { data: { status: "changed" } };
    expect((await answerSupportRequestAction({ studioId: STUDIO, sessionId: SESSION, allow: true })).ok).toBe(false);
    h.calls = [];
    expect((await answerSupportRequestAction({ studioId: SESSION, sessionId: SESSION, allow: true })).ok).toBe(false);
    h.role = "practitioner";
    expect((await stopSupportAccessAction({ studioId: STUDIO, sessionId: SESSION })).ok).toBe(false);
    expect(h.calls).toEqual([]);
  });

  it("sees who asks, why, for what and how long, with Allow and Refuse", async () => {
    h.answers.my_support_sessions = { data: [row()] };
    const page = await ownerPage();
    for (const text of ["operator@example.test", "The booking page shows no free times", "Schedule, Messages sent", "30 minutes, from the moment it is allowed", ">Allow</button>", ">Refuse</button>"]) expect(page).toContain(text);
    expect(page).not.toContain("Stop now");
  });

  it("sees what was opened, and Stop while it is open", async () => {
    h.answers.my_support_sessions = { data: [open()] };
    const page = await ownerPage();
    expect(page).toContain("Opened once");
    expect(page).toContain(">Stop now</button>");
    expect(page).not.toContain(">Allow</button>");
  });

  it("says when the read failed, and reads on from the last one shown", async () => {
    h.answers.my_support_sessions = { data: null, error: { code: "57014" } };
    expect(await ownerPage()).toContain("Support access could not be read");
    h.answers.my_support_sessions = { data: Array.from({ length: 21 }, (_, i) => open({ id: "s" + i, state: "ended", asked_at: `2026-12-${String(24 - i).padStart(2, "0")}T10:00:00.123456+00:00` })) };
    expect(await ownerPage()).toContain("before=" + encodeURIComponent("2026-12-05T10:00:00.123456+00:00"));
    await ownerPage("2026-12-05T10:00:00.123456+00:00");
    expect(h.calls.at(-1)?.args.p_before).toBe("2026-12-05T10:00:00.123456+00:00");
    await ownerPage("nonsense");
    expect(h.calls.at(-1)?.args.p_before).toBeNull();
  });

  it("an unreadable row is an error, not a shorter history", () => {
    expect(() => supportHistory([row(), row({ state: "new_state" })])).toThrow();
    expect(() => supportHistory([row({ parts: ["charts"] })])).toThrow();
    expect(() => supportHistory(null)).toThrow();
  });
});

it("the line above every page appears only for a request or open access", async () => {
  h.answers.my_support_notice = { data: { state: "waiting", ends_at: null } };
  expect(await html(OwnerSupportNotice({ studioId: "a", timeZone: "UTC" }))).toContain("Nothing is open until you allow it.");
  h.answers.my_support_notice = { data: { state: "open", ends_at: "2026-12-24T10:35:00Z" } };
  expect(await html(OwnerSupportNotice({ studioId: "b", timeZone: "UTC" }))).toContain("See or stop it");
  h.answers.my_support_notice = { data: null, error: { code: "PGRST202" } };
  expect(await html(OwnerSupportNotice({ studioId: "c", timeZone: "UTC" }))).toBe("");
  h.answers.my_support_notice = { data: null, error: "lost" };
  expect(await html(OwnerSupportNotice({ studioId: "d", timeZone: "UTC" }))).toBe("");
});

it("[seed 7027] a second operator request cannot replace the waiting support request", async () => {
  h.answers.request_support_access = { data: { status: "asked", id: SESSION } };
  const pair = await replayPair(() => request());
  expect(pair.filter(r => r.ok)).toHaveLength(1);
  expect(pair).toContainEqual({ ok: false, error: expect.stringContaining("already") });
  expect(h.calls).toHaveLength(2);
  expect(h.calls[0]).toEqual(h.calls[1]);
});
