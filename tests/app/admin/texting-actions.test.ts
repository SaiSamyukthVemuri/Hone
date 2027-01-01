// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Rpc = { data: unknown; error: unknown };
const S = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | null },
  recent: true,
  listed: [] as string[],
  answers: {} as Record<string, Rpc>,
  asked: [] as { fn: string; args: Record<string, unknown> }[],
  audit: [] as Record<string, unknown>[],
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: S.user }, error: null }) } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email?: string | null } | null) => u?.email === "op@example.invalid" }));
vi.mock("@/lib/auth/recent-sign-in", () => ({ signedInRecently: async () => S.recent }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: async (e: Record<string, unknown>) => void S.audit.push(e) }));
vi.mock("@/lib/sms/studio-allowlist", () => ({ studioMaySendSms: (id: string) => S.listed.includes(id) }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      S.asked.push({ fn, args });
      return S.answers[fn] ?? { data: null, error: { code: "42883" } };
    },
    from: () => ({ select: () => ({ in: async (_column: string, ids: (string | null)[]) => (ids.includes(null) ? { data: null, error: { code: "22P02" } } : { data: ids.map((id) => ({ id, name: "Synthetic studio" })), error: null }) }) }),
  }),
}));
import { pauseStudioTextsAction, switchCanadaAction } from "@/app/admin/texting/actions";
import { TextingView } from "@/app/admin/texting/texting-view";
import { loadPaidNumbers, loadSharedTexting, loadTextingRows } from "@/lib/admin/texting-reads";

const OPERATOR = { id: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" };
const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};
const turn = (open: "yes" | "no", studios: string) => switchCanadaAction(null, form({ open, studios }));
const pause = (fields: Record<string, string>) => pauseStudioTextsAction(null, form({ studio: STUDIO, pause: "yes", reason: "Too many complaints", ...fields }));
const answered = (result: string, studios = 0): Rpc => ({ data: [{ result, studios }], error: null });

beforeEach(() => {
  Object.assign(S, { user: OPERATOR, recent: true, listed: [], answers: {}, asked: [], audit: [] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("the switch for Canada", () => {
  it("opens with the number of studios the page showed, under the operator's own id, and is audited", async () => {
    S.answers.set_shared_texting_open = answered("opened");
    expect(await turn("yes", "0")).toEqual({ ok: true, message: "Texting is open for Canada." });
    expect(S.asked).toEqual([{ fn: "set_shared_texting_open", args: { p_open: true, p_expected_studios: 0, p_changed_by: `admin:${OPERATOR.id}` } }]);
    expect(S.audit).toEqual([expect.objectContaining({ actorUserId: OPERATOR.id, action: "shared_texting_switched", outcome: "succeeded", metadata: { open: true, expected: 0, result: "opened", studios: 0 } })]);
  });
  it("stops, and says that emails go on; it never waits for a fresh sign-in", async () => {
    S.recent = false;
    S.answers.set_shared_texting_open = answered("closed", 4);
    expect(await turn("no", "4")).toEqual({ ok: true, message: "Texts from the shared number have stopped. Emails go on." });
  });
  it("opening needs a fresh sign-in", async () => {
    S.recent = false;
    expect((await turn("yes", "0"))?.ok).toBe(false);
    expect(S.asked).toEqual([]);
  });
  it.each<[string, Rpc, RegExp]>([
    ["another number of studios by now", answered("count_changed", 5), /number of studios changed/],
    ["an answer nobody gave", answered("closed"), /nothing changed/],
    ["a failed write", { data: null, error: { code: "08006" } }, /nothing changed/],
  ])("%s: nothing is claimed, and it is audited as failed", async (_name, answer, said) => {
    S.answers.set_shared_texting_open = answer;
    expect(await turn("yes", "0")).toMatchObject({ ok: false, message: expect.stringMatching(said) });
    expect(S.audit.map((a) => a.outcome)).toEqual(["failed"]);
  });
  it.each(["", "-1", "1.5", "many"])("the count %j is refused before the command", async (studios) => {
    expect((await turn("yes", studios))?.ok).toBe(false);
    expect(S.asked).toEqual([]);
  });
});

describe("pausing one studio", () => {
  it.each([["yes", "paused", true, "Texts are paused. Emails go on."], ["no", "resumed", false, "The studio can text again."]] as const)("pause %s", async (value, result, asked, message) => {
    S.answers.set_studio_sms_pause = { data: result, error: null };
    expect(await pause({ pause: value })).toEqual({ ok: true, message });
    expect(S.asked).toEqual([{ fn: "set_studio_sms_pause", args: { p_studio_id: STUDIO, p_pause: asked, p_actor: `admin:${OPERATOR.id}`, p_reason: "Too many complaints" } }]);
    expect(S.audit).toEqual([expect.objectContaining({ studioId: STUDIO, outcome: "succeeded", metadata: { pause: asked, result } })]);
  });
  it("the studio on Hone's list is never touched by a click", async () => {
    S.listed = [STUDIO];
    expect((await pause({}))?.ok).toBe(false);
    expect(S.asked).toEqual([]);
  });
  it.each([{ reason: "" }, { reason: "no" }, { reason: "x".repeat(501) }, { studio: "nobody" }])("%j is refused before the command", async (fields) => {
    expect((await pause(fields as unknown as Record<string, string>))?.ok).toBe(false);
    expect(S.asked).toEqual([]);
  });
  it.each<[string, Rpc]>([["an unknown answer", { data: "constructor?", error: null }], ["a failed write", { data: null, error: { code: "08006" } }]])("%s claims nothing", async (_name, answer) => {
    S.answers.set_studio_sms_pause = answer;
    expect((await pause({}))?.ok).toBe(false);
    expect(S.audit.map((a) => a.outcome)).toEqual(["failed"]);
  });
});

it.each([["a studio member", { id: "22222222-2222-4222-8222-222222222222", email: "owner@example.invalid" }], ["nobody signed in", null]])("%s can do neither, and it is logged as blocked", async (_name, user) => {
  S.user = user;
  await expect(turn("no", "0")).rejects.toThrow("Not authorized.");
  await expect(pause({})).rejects.toThrow("Not authorized.");
  await expect(loadSharedTexting()).rejects.toThrow("NOT_FOUND");
  await expect(loadPaidNumbers()).rejects.toThrow("NOT_FOUND");
  expect(S.asked).toEqual([]);
  expect(S.audit.map((a) => a.outcome)).toEqual(["blocked", "blocked"]);
});

describe("a studio with a number of its own", () => {
  const COSTS = "Number costs money, studio has no plan";
  it.each<[string, Rpc, boolean, string]>([
    ["its plan runs", { data: "runs", error: null }, false, "Own number"],
    ["its plan ended", { data: "no_plan", error: null }, false, COSTS],
    ["its plan ended and Hone paused it", { data: "no_plan", error: null }, true, `Paused by Hone. ${COSTS}`],
    ["the number was given back", { data: "no_number", error: null }, false, "Own number"],
    ["nobody can say", { data: null, error: { code: "57014" } }, false, "Could not be read"],
  ])("%s", async (_name, plan, paused, said) => {
    S.answers.shared_texting_overview = { data: { is_open: false, changed_at: null, studios_if_open: 0, studios: [], failed_this_month: {} }, error: null };
    S.answers.texting_cost_overview = { data: [{ studio_id: STUDIO, account_state: "active", parts_today: 0, parts: 0, estimated_usd: 0 }], error: null };
    S.answers.studio_sms_pause_state = { data: { paused }, error: null };
    S.answers.studio_own_number_plan = plan;
    const canada = await loadSharedTexting();
    const rows = await loadTextingRows(canada);
    expect(rows).toEqual([expect.objectContaining({ studioId: STUDIO, ownNumber: true, paused, state: said })]);
    const body = new DOMParser().parseFromString(renderToStaticMarkup(TextingView({ canada, rows, numbers: [] })), "text/html").body;
    expect(body.querySelector("tbody td")!.textContent).toBe(said);
    expect([...body.querySelectorAll("tbody button")].map((b) => b.textContent).join()).not.toMatch(/give back|release/i);
  });
});

describe("the numbers Hone pays for", () => {
  const show = async () => new DOMParser().parseFromString(renderToStaticMarkup(TextingView({ canada: null, rows: [], numbers: await loadPaidNumbers() })), "text/html").querySelector('[data-testid="paid-numbers"]')!;
  const owned = (plan: string) => {
    S.answers.texting_cost_overview = { data: [{ studio_id: STUDIO, reference: "3f2a", account_state: "active", numbers_usd: null }, { studio_id: null, reference: "9b1c", account_state: "active", numbers_usd: 2.15 }], error: null };
    S.answers.get_live_studio_sms_sender_registration_state = { data: { senders: [{ id: "s", status: "awaiting_verification", phone_number: "+18445550123", provisioned_at: "2026-12-28T15:00:00Z" }], registrations: [{ sender_id: "s", phone_number: "+18445550123", kind: "toll_free_verification", status: "pending", missing_information: null, provider_reference: "HH1", updated_at: "v1" }], campaign_bindings: [] }, error: null };
    S.answers.studio_own_number_plan = { data: plan, error: null };
    S.answers.studio_sms_pause_state = { data: { paused: false }, error: null };
  };
  it("day, price, state and one total; a deleted studio's account does not break the page", async () => {
    owned("runs");
    const text = (await show()).textContent!;
    expect(text).toContain("2 studio numbers, about $2.15 USD a month.");
    expect(text).toContain("The price of 1 of them is not known and not in this sum.");
    expect(text).toMatch(/Synthetic studio.*844.*Waiting for approval.*about \$2\.15 USD/);
    expect(text).toContain("Deleted studio, account 9b1c");
    S.answers.shared_texting_overview = { data: { is_open: false, changed_at: null, studios_if_open: 0, studios: [], failed_this_month: {} }, error: null };
    expect(await loadTextingRows(await loadSharedTexting())).toHaveLength(1);
  });
  it("without a plan it says so, and no button gives a number back", async () => {
    owned("no_plan");
    const section = await show();
    expect(section.textContent).toContain("No plan, still costs money. Waiting for approval");
    expect(section.querySelector("button, form")).toBeNull();
  });
  it("a failed read says that the numbers go on costing money, never that there are none", async () => {
    expect((await show()).textContent).toContain("could not be read. They go on costing money.");
  });
});

describe("what the page says before anyone presses", () => {
  const overview = (is_open: boolean, studios_if_open: number): Rpc => ({ data: { is_open, changed_at: null, studios_if_open, studios: [], failed_this_month: {} }, error: null });
  const page = async (answer: Rpc) => {
    S.answers.shared_texting_overview = answer;
    return new DOMParser().parseFromString(renderToStaticMarkup(TextingView({ canada: await loadSharedTexting(), rows: [], numbers: [] })), "text/html").body;
  };
  const sent = (body: HTMLElement) => Object.fromEntries([...body.querySelectorAll<HTMLInputElement>("input[type=hidden]")].map((i) => [i.name, i.value]));
  it("closed: opening starts no studio, and that number goes with the button", async () => {
    const body = await page(overview(false, 0));
    expect(body.textContent).toContain("No studio starts texting when you open it.");
    expect(body.querySelector("button")!.textContent).toBe("Open texting for Canada");
    expect(sent(body)).toEqual({ open: "yes", studios: "0" });
  });
  it("open: stopping says how many studios it stops and that emails go on", async () => {
    const body = await page(overview(true, 3));
    expect(body.textContent).toContain("Stopping ends the texts of 3 studios at once. Their emails go on.");
    expect(body.querySelector("button")!.textContent).toBe("Stop texts in Canada");
    expect(sent(body)).toEqual({ open: "no", studios: "3" });
  });
  it("reopening says how many start again", async () => {
    expect((await page(overview(false, 1))).textContent).toContain("1 studio starts texting again when you open it.");
  });
  it("unreadable: says so and offers no button", async () => {
    const body = await page({ data: null, error: { code: "57014" } });
    expect(body.textContent).toContain("could not be read");
    expect(body.querySelector("button")).toBeNull();
  });
});
