// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSample, sampleFromRows, sampleRows, type Sample, type SampleStudioState } from "@/lib/admin/business/sample";

const REAL = "11111111-1111-4111-8111-111111111111";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const H = vi.hoisted(() => ({ refuse: false, recent: true, sample: null as unknown, calls: [] as [string, Record<string, unknown>][], answers: {} as Record<string, Record<string, unknown>>, kept: [] as Record<string, unknown>[], audit: [] as Record<string, unknown>[], pause: "paused", told: [] as Record<string, unknown>[], closure: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({}) }));
vi.mock("@/app/(app)/dashboard/actions", () => ({ signOut: vi.fn() }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: async () => { if (H.refuse) throw new Error("NOT_FOUND"); return { id: "op", email: "op@example.test" }; } }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: async (row: Record<string, unknown>) => { H.audit.push(row); } }));
vi.mock("@/lib/auth/recent-sign-in", () => ({ signedInRecently: async () => H.recent }));
vi.mock("@/lib/admin/business/book-reads", () => ({ loadSample: async () => H.sample }));
vi.mock("@/lib/admin/billing-pause", () => ({ pauseBilling: async (...args: unknown[]) => { H.calls.push(["PAUSE", { studio: args[1] }]); return H.pause; }, resumeBilling: async () => "resumed" }));
vi.mock("@/lib/commercial/access-notice", () => ({ tellOwner: async (_operator: unknown, notice: Record<string, unknown>) => { H.told.push(notice); return "TOLD."; } }));
vi.mock("@/lib/commercial/server", () => ({
  commercialOperator: async () => {
    if (H.refuse) throw new Error("NOT_FOUND");
    return { id: "op", email: "op@example.test", admin: {
      from: (table: string) => { const q = { select: () => q, eq: () => q, is: () => q, maybeSingle: async () => ({ data: table === "studios" ? { name: "Real Studio" } : H.closure, error: null }) }; return q; },
      rpc: async (_name: string, args: Record<string, unknown>) => { H.kept.push(args); return { data: true, error: null }; },
    } };
  },
  runCommand: async (_operator: unknown, name: string, args: Record<string, unknown>) => { H.calls.push([name, args]); return H.answers[name] ?? { status: "failed" }; },
}));

const actions = await import("@/app/admin/studios/[id]/control-actions");
const { sampleStudioPage, readControl } = await import("@/lib/admin/studio-page");
const { sampleStudioRecords } = await import("@/lib/admin/studio-sample");
const { StudioView } = await import("@/app/admin/studios/[id]/studio-view");

const sample = buildSample();
const linden = sample.book.studios.find((s) => s.name === "Linden Studio")!.id;
const withState = (id: string, state: SampleStudioState): Sample => sampleFromRows([...sampleRows(sample).filter((r) => !(r.kind === "studio_state" && r.id === id)), { kind: "studio_state", id, body: state }])!;
const form = (fields: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(fields)) f.set(k, v); return f; };
const close = (over: Record<string, string> = {}) => actions.closeStudioAction(null, form({ studio: REAL, kind: "suspended", billing: "continue", reason: "Unpaid lease", name: "Real Studio", ...over }));
beforeEach(() => { Object.assign(H, { refuse: false, recent: true, sample, calls: [], kept: [], audit: [], told: [], pause: "paused", closure: { id: MEMBER }, answers: { close_studio_access: { status: "closed", closure: MEMBER }, remove_studio_member_by_hone: { status: "removed" }, request_studio_deletion: { status: "requested" }, decide_studio_deletion: { status: "approved" }, reopen_studio_access: { status: "reopened" } } }); });
const show = (control: Parameters<typeof StudioView>[0]["control"], from: Sample = sample, id = linden) => {
  const page = sampleStudioPage(from, id, 1)!;
  const doc = new DOMParser().parseFromString(renderToStaticMarkup(createElement(StudioView, { page, control }) as ReactNode), "text/html");
  return { doc, text: doc.body.textContent! };
};

describe("the studio page", () => {
  it("shows the approved figures and controls", () => {
    const { text } = show("suspend");
    for (const part of ["Linden Studio", "Studio plan", "Toronto, Ontario", "Eastern time", "Access active", "Paid", "$99 / mo", "Studio plan in USD", "Jan 8", "Auto-renew on", "2 of 3", "Owner included", "1 of 1", "All seats in use",
      "Prepare a new price for the owner to accept.", "Suspend Linden Studio?", "End sessions and block sign-ins here.", "Stop new bookings. Keep 18 appointments.", "Hold 12 scheduled reminders for review.", "Reminders that are still due go out by themselves when the studio reopens.", "Continue at $99 USD per month", "Next, add a reason and confirm your identity.", "Choose billing to continue"]) expect(text, part).toContain(part);
  });
  it("chooses no answer about billing by itself", () => {
    const { doc } = show("suspend");
    expect(doc.querySelectorAll('input[name="billing"]:checked')).toHaveLength(0);
    expect([...doc.querySelectorAll("button")].find((b) => b.textContent === "Choose billing to continue")!.disabled).toBe(true);
  });
  it("the last owner cannot be chosen for removal", () => {
    const { doc, text } = show("member");
    expect(doc.querySelectorAll('input[name="member"]:disabled')).toHaveLength(1);
    expect(text).toContain("The last owner has to stay.");
  });
  it("a suspended studio offers the way back, and a deletion says that nothing is deleted", () => {
    const closed = withState(linden, { closure: { kind: "suspended", billing: "pause", reason: "Lease", at: "2026-12-20T15:00:00Z", by: "op@example.test" }, pause: { reason: "Lease", at: "2026-12-20T15:00:00Z" } });
    const { text } = show("suspend", closed);
    for (const part of ["Suspended", "Billing paused", "Open Linden Studio again?", "Give it back to 3 people"]) expect(text, part).toContain(part);
    const asked = withState(linden, { deletion: { state: "requested", reason: "Closed", keepUntil: "2034-01-01", note: "Record rule", at: "2026-12-20T15:00:00Z", by: "op@example.test" } });
    expect(show("delete", asked).text).toContain("Hone has one administrator, so nobody can approve this yet.");
  });
  it("knows no other control, and no other studio", () => {
    expect([readControl("suspend"), readControl("toString"), readControl(["pause"])]).toEqual(["suspend", null, null]);
    expect(sampleStudioPage(sample, "sample-studio-zzz", 1)).toBeNull();
  });
  it("the directory and the page agree on every sample studio", () => {
    for (const row of sampleStudioRecords(sample)) {
      const page = sampleStudioPage(sample, row.id, 1)!;
      expect([page.name, page.owner.email]).toEqual([row.name, row.ownerEmail]);
      if (row.lifecycle.key === "suspended") expect(page.access.label).toBe("Suspended");
    }
  });
});

describe("the controls", () => {
  it("nobody but an administrator gets an answer", async () => {
    H.refuse = true;
    await expect(close()).rejects.toThrow("NOT_FOUND");
    expect(H.calls).toEqual([]);
  });
  it.each([["no reason", { reason: " " }, "reason"], ["a wrong name", { name: "Real" }, "name"], ["no choice about billing", { billing: "" }, "billing"]])("%s changes nothing", async (_case, over, field) => {
    expect(await close(over as Record<string, string>)).toMatchObject({ ok: false, field });
    expect(H.calls).toEqual([]);
  });
  it("an old sign-in changes nothing and is recorded", async () => {
    H.recent = false;
    const said = [await close(), await actions.removeMemberAction(null, form({ studio: REAL, reason: "x", member: "practitioner:" + MEMBER })),
      await actions.requestDeletionAction(null, form({ studio: REAL, reason: "x", name: "Real Studio", keepUntil: "2034-01-01", note: "y" })), await actions.decideDeletionAction(null, form({ studio: REAL, reason: "x", decision: "approved", request: MEMBER })),
      await actions.reopenStudioAction(null, form({ studio: REAL, reason: "x", closure: MEMBER }))];
    for (const answer of said) expect(answer).toMatchObject({ ok: false, signIn: true });
    expect(H.calls).toEqual([]);
    expect(H.audit.map((row) => row.outcome)).toEqual(Array(5).fill("blocked"));
  });
  it("suspends first and says so when the pause is not certain", async () => {
    expect(await close({ billing: "pause" })).toMatchObject({ ok: true, message: "Access is suspended. Billing is paused. TOLD." });
    expect(H.calls.map(([name]) => name)).toEqual(["close_studio_access", "PAUSE"]);
    H.pause = "unknown";
    expect(await close({ billing: "pause" })).toMatchObject({ ok: false, message: expect.stringContaining("Access is suspended. Billing is not paused yet.") });
  });
  it.each([["seats_do_not_fit", "fewer seats"], ["front_desk_seat_limit_reached", "fewer front desk seats"], ["front_desk_not_enabled", "Front Desk is off"], ["deletion_approved", "Withdraw"], ["something new", ""]])("says why the way back stopped: %s", async (status, part) => {
    H.answers.reopen_studio_access = { status };
    const said = await actions.reopenStudioAction(null, form({ studio: REAL, reason: "x", closure: MEMBER })) as { ok: boolean; message: string };
    expect(said.ok).toBe(false);
    if (part) expect(said.message).toContain(part);
    else expect(said.message).not.toMatch(/seats|Front Desk|Withdraw/);
  });
  it("tells the owner once, after the answer about billing", async () => {
    await close({ billing: "pause" });
    expect(H.told).toEqual([{ kind: "access_suspended", closure: MEMBER, studioId: REAL, studioName: "Real Studio" }]);
  });
  it("sends the missing email of a studio that is still suspended, and of no other", async () => {
    const send = (over: Record<string, string> = {}) => actions.tellOwnerAction(null, form({ studio: REAL, closure: MEMBER, ...over }));
    expect(await send()).toMatchObject({ ok: true, message: "TOLD." });
    expect(H.told).toEqual([{ kind: "access_suspended", closure: MEMBER, studioId: REAL, studioName: "Real Studio" }]);
    H.closure = null;
    expect(await send()).toMatchObject({ ok: false });
    expect(await send({ closure: "x" })).toMatchObject({ ok: false });
    expect(await send({ studio: linden })).toMatchObject({ ok: false });
    H.refuse = true;
    await expect(send()).rejects.toThrow("NOT_FOUND");
    expect(H.told).toHaveLength(1);
  });
  it("offers that email only while it is missing", () => {
    const page = sampleStudioPage(withState(linden, { closure: { kind: "suspended", billing: "none", reason: "Lease", at: "2026-12-20T15:00:00Z", by: "op@example.test" } }), linden, 1)!;
    const text = (told: boolean) => renderToStaticMarkup(createElement(StudioView, { page: { ...page, closure: { ...page.closure!, told } }, control: "suspend" }) as ReactNode);
    expect(text(false)).toContain("Send the email");
    expect(text(true)).not.toContain("Send the email");
  });
  it("tells the owner about the way back, and nobody about an archive or a sample", async () => {
    await close({ kind: "archived" });
    await close({ studio: linden, name: "Linden Studio", billing: "pause" });
    expect(H.told).toEqual([]);
    expect(await actions.reopenStudioAction(null, form({ studio: REAL, reason: "x", closure: MEMBER }))).toMatchObject({ ok: true, message: expect.stringContaining("TOLD.") });
    expect(H.told).toEqual([{ kind: "access_reopened", closure: MEMBER, studioId: REAL, studioName: "Real Studio" }]);
  });
  it("a refused suspension never touches billing", async () => {
    H.answers.close_studio_access = { status: "already" };
    expect(await close({ billing: "pause" })).toMatchObject({ ok: false });
    expect(H.told).toEqual([]);
    expect(H.calls.map(([name]) => name)).toEqual(["close_studio_access"]);
  });
  it("says in plain words why a person cannot be removed", async () => {
    H.answers.remove_studio_member_by_hone = { status: "last_owner" };
    expect(await actions.removeMemberAction(null, form({ studio: REAL, reason: "x", member: "practitioner:" + MEMBER }))).toMatchObject({ ok: false, message: "This is the last owner. A studio always needs one." });
    expect(await actions.removeMemberAction(null, form({ studio: REAL, reason: "x", member: "admin:" + MEMBER }))).toMatchObject({ ok: false, field: "member" });
  });
  it("a deletion needs a day to keep the records until", async () => {
    const ask = (keepUntil: string) => actions.requestDeletionAction(null, form({ studio: REAL, reason: "x", name: "Real Studio", keepUntil, note: "Record rule" }));
    expect(await ask("2020-01-01")).toMatchObject({ ok: false, field: "keepUntil" });
    expect(await ask("2036-01-01")).toMatchObject({ ok: true, message: expect.stringContaining("Nothing is deleted.") });
  });
  it("a sample studio is only ever saved as a sample", async () => {
    expect(await close({ studio: linden, name: "Linden Studio", billing: "pause" })).toMatchObject({ ok: true });
    expect(H.calls).toEqual([]);
    expect(H.kept[0]).toMatchObject({ p_kind: "studio_state", p_id: linden, p_body: { closure: { kind: "suspended", billing: "pause" }, pause: { reason: "Unpaid lease" } } });
    H.sample = null;
    expect(await close({ studio: linden, name: "Linden Studio" })).toMatchObject({ ok: false });
  });
});
