import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <hello@example.test>", getResendTransport: () => null }));

import { deliverStudioMessage, drainStudioMessages, invitationRecipientAllowed, studioInvitationPayload, type InvitationMailDeps } from "@/lib/email/send-studio-invitation";
import { buildStatement } from "@/lib/commercial/statement";
import { buildStudioInvitationEmail } from "@/lib/email/templates/studio-invitation";

const KAPPA = "https://twin.example.test", PRODUCTION = "https://hone.care";
const statement = buildStatement({ plan: "studio", practitioners: 3, receptionists: 1, arrangement: "complimentary", freeThrough: null }, true);
const params = { studioId: "11111111-1111-4111-8111-111111111111", studioName: "Example Studio", ownerFirstName: "Test", statement, origin: KAPPA };
type Answer = { data?: { id?: string } | null; error: { name?: string } | null };

function setup(answer: Answer | "throws", to = "delivered@resend.dev", over: Partial<InvitationMailDeps> = {}) {
  const send = vi.fn<(...args: unknown[]) => Promise<Answer>>(async () => { if (answer === "throws") throw new Error("socket"); return answer; });
  const finished: Record<string, unknown>[] = [];
  let left = 1;
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    if (fn === "claim_studio_message") return { data: left-- > 0 ? { id: "m1", lease: "l1", payload: studioInvitationPayload({ ...params, to }) } : null, error: null };
    finished.push(args);
    return { data: args.p_outcome === "retry" ? "pending" : args.p_outcome, error: null };
  };
  const deps = { rpc, transport: { emails: { send } }, origin: KAPPA, ...over } as unknown as InvitationMailDeps;
  return { deps, send, finished };
}
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); });

describe("sending one invitation", () => {
  it("sends exactly the stored message, which is exactly the preview, under a key of its own", async () => {
    const { deps, send, finished } = setup({ data: { id: "re_1" }, error: null });
    expect(await deliverStudioMessage("m1", deps)).toBe("sent");
    const preview = buildStudioInvitationEmail(params);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      { from: "Hone <hello@example.test>", to: "delivered@resend.dev", subject: preview.subject, html: preview.html, text: preview.text },
      { idempotencyKey: "hone-studio-invitation/m1" });
    expect(finished).toEqual([{ p_message: "m1", p_lease: "l1", p_outcome: "sent", p_provider_id: "re_1", p_error: null }]);
  });

  it.each([
    ["throws" as const, "uncertain", "no_answer"],
    [{ data: null, error: { name: "application_error" } }, "uncertain", "transport"],
    [{ data: {}, error: null }, "uncertain", "no_message_id"],
    [{ data: null, error: { name: "invalid_idempotent_request" } }, "uncertain", "invalid_idempotent_request"],
    [{ data: null, error: { name: "validation_error" } }, "failed", "validation_error"],
    [{ data: null, error: { name: "rate_limit_exceeded" } }, "pending", "rate_limit_exceeded"],
  ])("%o is stored as %s", async (answer, state, code) => {
    const { deps, finished } = setup(answer);
    expect(await deliverStudioMessage("m1", deps)).toBe(state);
    expect(finished[0].p_error).toBe(code);
  });

  it("sends nothing to an address this site may not write to, and says so", async () => {
    const { deps, send, finished } = setup({ data: { id: "re_1" }, error: null }, "owner@example.test");
    expect(await deliverStudioMessage("m1", deps)).toBe("failed");
    expect(send).not.toHaveBeenCalled();
    expect(finished[0].p_error).toBe("recipient_not_allowed");
    const listed = setup({ data: { id: "re_1" }, error: null }, "owner@example.test", { testRecipients: "owner@example.test" });
    expect(await deliverStudioMessage("m1", listed.deps)).toBe("sent");
  });

  it("an answer that could not be stored is uncertain, never sent", async () => {
    const { deps } = setup({ data: { id: "re_1" }, error: null });
    const rpc = deps.rpc;
    deps.rpc = async (fn, args) => (fn === "finish_studio_message" ? { data: null, error: { message: "x" } } : rpc(fn, args));
    expect(await deliverStudioMessage("m1", deps)).toBe("uncertain");
  });

  it("the worker stops when nothing is due", async () => {
    const { deps, send } = setup({ data: { id: "re_1" }, error: null });
    expect(await drainStudioMessages(deps)).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("who may get mail", () => {
  it("on a test site: the provider's inbox and exact listed addresses, and one bad entry empties the list", () => {
    expect(invitationRecipientAllowed(KAPPA, "delivered@resend.dev", undefined)).toBe(true);
    expect(invitationRecipientAllowed(KAPPA, "owner@example.test", undefined)).toBe(false);
    expect(invitationRecipientAllowed(KAPPA, "Owner@Example.test", "owner@example.test")).toBe(true);
    expect(invitationRecipientAllowed(KAPPA, "owner@example.test", "owner@example.test, @example.test")).toBe(false);
  });

  it("in production the list changes nothing", () => {
    expect(invitationRecipientAllowed(PRODUCTION, "anyone@example.test", undefined)).toBe(true);
    expect(invitationRecipientAllowed(PRODUCTION, "a@harness.local", "a@harness.local")).toBe(false);
  });
});
