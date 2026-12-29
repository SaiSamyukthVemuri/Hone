import { replayPair } from "../../helpers/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Args = Record<string, unknown>;
const h = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  answers: {} as Record<string, unknown>,
  rows: {} as Record<string, unknown>,
  unread: "",
  log: vi.fn<(...args: unknown[]) => Promise<undefined>>(async () => undefined),
  send: vi.fn<(...args: unknown[]) => Promise<{ data: { id: string }; error: null }>>(async () => ({ data: { id: "re_1" }, error: null })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: h.user }, error: null }) } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: (u: { email: string } | null) => u?.email === "operator@example.test" }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: h.log }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://twin.example.test" }));
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <hello@example.test>", getResendTransport: () => ({ emails: { send: h.send } }) }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const b: Args = {};
      for (const key of ["select", "eq", "order", "limit"]) b[key] = () => b;
      b.maybeSingle = async () => (table === h.unread ? { data: null, error: { code: "57014" } } : { data: h.rows[table] ?? null, error: null });
      return b;
    },
    rpc: async (fn: string, args: Args) => {
      h.calls.push({ fn, args });
      const pending = h.answers[fn];
      const answer = Array.isArray(pending) ? pending.shift() : pending;
      if (answer instanceof Error) return { data: null, error: { message: answer.message, code: "HN012" } };
      if (answer !== undefined) return { data: answer, error: null };
      if (fn === "claim_studio_message") {
        const message = h.calls.map((c) => c.args.p_message).find((m) => m && typeof m === "object");
        return { data: { id: args.p_message, lease: "l1", payload: message }, error: null };
      }
      return { data: fn === "finish_studio_message" ? args.p_outcome : null, error: null };
    },
  }),
}));

import { createStudioAction, discardStudioDraftAction, saveStudioDraftAction } from "@/app/admin/studios/new/actions";
import { extendFreeAccessAction, reviseOfferAction, sendOfferAction, withdrawInvitationAction } from "@/app/admin/studios/[id]/agreement-actions";
import { EMPTY_FORM, type StudioForm } from "@/lib/commercial/offer";
import { buildStatement } from "@/lib/commercial/statement";
import { buildStudioInvitationEmail } from "@/lib/email/templates/studio-invitation";

const ID = "11111111-1111-4111-8111-111111111111", OFFER = "22222222-2222-4222-8222-222222222222", MSG = "33333333-3333-4333-8333-333333333333";
const form: StudioForm = {
  ...EMPTY_FORM, name: "Example Studio", slug: "example-studio", ownerFirstName: "Test", ownerLastName: "Owner", ownerEmail: "owner@resend.dev",
  country: "CA", region: "BC", timezone: "America/Vancouver", plan: "studio", arrangement: "complimentary", internalNotes: "Private to Hone",
};
const create = (over: Partial<Parameters<typeof createStudioAction>[0]> = {}) => createStudioAction({ draftId: ID, revision: 0, form, send: true, secondStudio: false, ...over });
const names = () => h.calls.map((c) => c.fn);

beforeEach(() => {
  h.user = { id: "operator-1", email: "operator@example.test" };
  h.calls = [];
  h.unread = "";
  h.answers = { create_studio_from_draft: { status: "created", studio_id: ID, agreement_id: OFFER, message_id: MSG } };
  h.rows = {
    studios: { name: "Example Studio", slug: "example-studio", timezone: "America/Vancouver", address: null, owner_email: "Owner@resend.dev" },
    hone_studio_accounts: { owner_first_name: "Test", business_country: "CA", region: "BC" },
    hone_studio_agreements: {
      id: OFFER, version: 1, state: "sent", plan: "studio", practitioner_limit: 4, receptionist_limit: 1, arrangement: "free_until", free_through: "2090-06-30", grace_days: 7,
      statement: buildStatement({ plan: "studio", practitioners: 4, receptionists: 1, arrangement: "free_until", freeThrough: "2090-06-30" }, false),
    },
  };
  vi.clearAllMocks();
});

describe("who may run an operator command", () => {
  const commands: [string, () => Promise<unknown>][] = [
    ["save", () => saveStudioDraftAction(ID, 0, form)],
    ["discard", () => discardStudioDraftAction(ID)],
    ["create", () => create()],
    ["revise", () => reviseOfferAction({ studioId: ID, base: OFFER, form, send: true, secondStudio: false })],
    ["send", () => sendOfferAction({ studioId: ID, agreementId: OFFER, after: null, secondStudio: false })],
    ["withdraw", () => withdrawInvitationAction(ID, OFFER)],
    ["extend", () => extendFreeAccessAction({ studioId: ID, base: OFFER, until: null, reason: "Agreed" })],
  ];
  it.each(commands)("%s: refuses a studio owner and a signed-out visitor before any database command, and records the try", async (_name, run) => {
    for (const user of [{ id: "owner-1", email: "owner@example.test" }, null]) {
      h.user = user;
      await expect(run()).rejects.toThrow("Not authorized.");
    }
    expect(h.calls).toEqual([]);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.log.mock.calls.map(([entry]) => (entry as Args).outcome)).toEqual(["blocked", "blocked"]);
  });
});

describe("create", () => {
  it("sends the previewed email once, to the owner, for the studio with the draft's id", async () => {
    expect(await create()).toEqual({ status: "created", studioId: ID, mail: "sent" });
    const preview = buildStudioInvitationEmail({
      studioId: ID, studioName: "Example Studio", ownerFirstName: "Test", origin: "https://twin.example.test",
      statement: buildStatement({ plan: "studio", practitioners: 3, receptionists: 1, arrangement: "complimentary", freeThrough: null }, false),
    });
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send.mock.calls[0][0]).toMatchObject({ to: "owner@resend.dev", subject: preview.subject, html: preview.html, text: preview.text });
    expect(h.calls[0].args).toMatchObject({ p_studio: ID, p_draft: ID, p_second_studio: false, p_actor: "operator-1", p_actor_email: "operator@example.test" });
    expect(JSON.stringify(h.calls[0].args.p_message)).not.toContain("Private to Hone");
  });

  it("without sending: no message is made and no email goes out", async () => {
    h.answers.create_studio_from_draft = { status: "created", studio_id: ID, agreement_id: OFFER, message_id: null };
    expect(await create({ send: false })).toEqual({ status: "created", studioId: ID, mail: null });
    expect(h.calls[0].args.p_message).toBeNull();
    expect(names()).toEqual(["create_studio_from_draft"]);
  });

  it("a mail failure keeps the studio and is reported", async () => {
    h.send.mockRejectedValueOnce(new Error("socket"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await create()).toEqual({ status: "created", studioId: ID, mail: "uncertain" });
  });

  it("checks the form on the server and passes refusals on", async () => {
    expect(await create({ form: { ...form, plan: "" } })).toEqual({ status: "invalid", errors: { plan: "Choose a plan." } });
    expect(h.calls).toEqual([]);
    for (const [answer, result] of [
      [{ status: "needs_confirmation", revision: 1 }, { status: "needs_confirmation", revision: 1 }],
      [{ status: "checkout_open", revision: 1 }, { status: "checkout_open", revision: 1 }],
      [{ status: "already_created", studio_id: ID }, { status: "already_created", studioId: ID }],
      [{ status: "slug_taken", revision: 1 }, { status: "invalid", errors: { slug: expect.any(String) }, revision: 1 }],
      [{ status: "changed" }, { status: "changed" }],
    ] as const) {
      h.answers.create_studio_from_draft = answer;
      expect(await create()).toEqual(result);
    }
    h.answers.create_studio_from_draft = new Error("relation secret_table");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await create()).toEqual({ status: "failed" });
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe("drafts", () => {
  it("saving creates no studio and sends nothing, whatever is missing", async () => {
    h.answers.save_studio_draft = { status: "saved", revision: 3 };
    expect(await saveStudioDraftAction(ID, 2, { ...EMPTY_FORM, name: "Half" })).toEqual({ status: "saved", revision: 3 });
    expect(names()).toEqual(["save_studio_draft"]);
    expect(h.send).not.toHaveBeenCalled();
    h.answers.save_studio_draft = { status: "changed" };
    expect(await saveStudioDraftAction(ID, 2, EMPTY_FORM)).toEqual({ status: "changed" });
    expect(await saveStudioDraftAction("nope", 0, EMPTY_FORM)).toEqual({ status: "failed" });
  });
});

describe("an offer that exists", () => {
  it("changing it keeps the studio's own name, country and timezone, whatever was posted", async () => {
    h.answers.revise_studio_offer = { status: "revised", agreement_id: OFFER, message_id: MSG };
    const r = await reviseOfferAction({ studioId: ID, base: OFFER, form: { ...form, name: "Other", country: "US", region: "NY", timezone: "UTC", plan: "solo" }, send: true, secondStudio: false });
    expect(r).toEqual({ status: "revised", mail: "sent" });
    expect(h.calls[0].args).toMatchObject({ p_base: OFFER, p_details: { name: "Example Studio", business_country: "CA", timezone: "America/Vancouver" }, p_terms: { plan: "solo", practitioner_limit: 1 } });
  });

  it("sending again uses the stored agreement and names the newest message on the screen", async () => {
    h.answers.send_studio_offer = { status: "queued", message_id: MSG };
    expect(await sendOfferAction({ studioId: ID, agreementId: OFFER, after: MSG, secondStudio: false })).toEqual({ status: "queued", mail: "sent" });
    expect(h.calls[0].args).toMatchObject({ p_after_message: MSG, p_message: { to: "owner@resend.dev", text: expect.stringContaining("June 30, 2090") } });
    h.answers.send_studio_offer = { status: "in_progress" };
    expect(await sendOfferAction({ studioId: ID, agreementId: OFFER, after: MSG, secondStudio: false })).toEqual({ status: "in_progress" });
    h.answers.send_studio_offer = { status: "checkout_open" };
    expect(await sendOfferAction({ studioId: ID, agreementId: OFFER, after: MSG, secondStudio: false })).toEqual({ status: "checkout_open" });
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("a changed or longer offer names Hone's fee as it is for this studio, and is not made when that cannot be read", async () => {
    h.answers.revise_studio_offer = { status: "revised", agreement_id: OFFER, message_id: null };
    h.answers.extend_free_access = { status: "extended", agreement_id: OFFER };
    const revise = () => reviseOfferAction({ studioId: ID, base: OFFER, form, send: false, secondStudio: false });
    const extend = () => extendFreeAccessAction({ studioId: ID, base: OFFER, until: null, reason: "Agreed by phone" });
    h.rows.studio_platform_fee_exemptions = { exempt: true };
    await revise();
    await extend();
    expect(h.calls.map((c) => JSON.stringify(c.args.p_terms))).toEqual([expect.stringContaining("Your studio is exempt from"), expect.stringContaining("Your studio is exempt from")]);
    h.calls = [];
    h.unread = "studio_platform_fee_settings";
    expect([await revise(), await extend()]).toEqual([{ status: "failed" }, { status: "failed" }]);
    expect(h.calls).toEqual([]);
  });

  it("sending an older offer again keeps the words it was saved with, whatever the fee is now", async () => {
    const old = "Hone takes no fee on them today. Hone's fee of 0.5% can start only after you accept it in Hone.";
    const row = h.rows.hone_studio_agreements as { statement: { sentences: string[] } };
    row.statement = { ...row.statement, sentences: [old] };
    h.rows.studio_platform_fee_exemptions = { exempt: true };
    h.answers.send_studio_offer = { status: "queued", message_id: MSG };
    await sendOfferAction({ studioId: ID, agreementId: OFFER, after: MSG, secondStudio: false });
    const { text } = h.calls[0].args.p_message as { text: string };
    expect(text).toContain(old);
    expect(text).not.toContain("exempt");
  });

  it("free time only gets longer, with a reason, and keeps plan and seats", async () => {
    h.answers.extend_free_access = { status: "extended", agreement_id: OFFER };
    const extend = (until: string | null, reason = "Agreed by phone") => extendFreeAccessAction({ studioId: ID, base: OFFER, until, reason });
    expect(await extend("2090-06-30")).toMatchObject({ status: "invalid", field: "until" });
    expect(await extend(null, " ")).toMatchObject({ status: "invalid", field: "reason" });
    expect(h.calls).toEqual([]);
    expect(await extend("2090-07-01")).toEqual({ status: "extended" });
    expect(await extend(null)).toEqual({ status: "extended" });
    expect(h.calls.map((c) => c.args.p_terms)).toMatchObject([{ arrangement: "free_until", free_through: "2090-07-01", practitioner_limit: 4 }, { arrangement: "complimentary", free_through: null, practitioner_limit: 4 }]);
    expect(h.send).not.toHaveBeenCalled();
  });
});

it.each([
  [6722, "create_studio_from_draft", () => create(), { status: "created", studio_id: ID, agreement_id: OFFER, message_id: MSG }, "already_created", 1],
  [6723, "save_studio_draft", () => saveStudioDraftAction(ID, 2, form), { status: "saved", revision: 3 }, "changed", 0],
  [6724, "revise_studio_offer", () => reviseOfferAction({ studioId: ID, base: OFFER, form: { ...form, plan: "solo" }, send: true, secondStudio: false }), { status: "revised", agreement_id: OFFER, message_id: MSG }, "changed", 1],
  [6725, "send_studio_offer", () => sendOfferAction({ studioId: ID, agreementId: OFFER, after: MSG, secondStudio: false }), { status: "queued", message_id: MSG }, "in_progress", 1],
  [6726, "extend_free_access", () => extendFreeAccessAction({ studioId: ID, base: OFFER, until: null, reason: "Agreed" }), { status: "extended", agreement_id: OFFER }, "changed", 0],
] as const)("[seed %i] %s keeps one winning version and its mail count", async (_seed, fn, run, winner, loser, sends) => {
  h.answers[fn] = [winner, { status: loser, studio_id: ID }];
  const results = await replayPair(async () => (await run()).status);
  expect(results.sort()).toEqual([winner.status, loser].sort());
  expect(h.calls.filter(call => call.fn === fn)).toHaveLength(2);
  expect(h.send).toHaveBeenCalledTimes(sends);
  expect(h.calls.filter(call => call.fn === "finish_studio_message")).toHaveLength(sends);
});
