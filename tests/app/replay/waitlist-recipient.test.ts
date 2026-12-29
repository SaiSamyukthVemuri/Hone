import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pairBarrier, replayPair } from "../../helpers/replay";
import * as recipient from "@/app/invitation/[token]/actions";

const token = "a".repeat(64);
const code = "c".repeat(64);
const capability = "b".repeat(64);
const issued = "2030-01-01T10:00:00Z";
const expiresAt = "2030-01-01T10:15:00Z";
const slot = "2030-01-02T11:00:00Z";
const previous = { maskedContact: "t***@example.test", expiresAt };
const invited = {
  invitation_id: "invitation", studio_id: "studio", entry_id: "entry", scope_service_id: "consult",
  scope_start_date: "2030-01-01", scope_end_date: "2030-01-03", scope_allowed_weekdays: null,
  recipient_contact_hash: "d".repeat(64), expires_at: "2030-01-03T10:00:00Z",
};

let status: string;
let beforeResolve: (() => Promise<void>) | undefined;
const jar = new Map<string, string>();
const writes: string[] = [];
const effects: string[] = [];
const tasks: Array<() => Promise<void>> = [];
const rpc = vi.fn<(name: string, args: Record<string, unknown>) => unknown>();
const send = vi.fn();
const owner = vi.fn();
const book = vi.fn();

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => ({ value: jar.get(name) }),
    set: (name: string, value: string) => { writes.push(name); jar.set(name, value); },
  }),
}));
vi.mock("next/server", () => ({ after: (task: () => Promise<void>) => tasks.push(task) }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitPublicSlots: async () => ({ allowed: true }),
  limitWaitlistProofRequest: async () => ({ allowed: true }),
}));
vi.mock("@/lib/booking/new-client-admission", () => ({
  NEW_CLIENT_ADMISSION_REFUSAL_CODE: "closed",
  getNewClientAdmissionMode: async () => "waitlist", invitedBookingRefusalKind: async () => null,
}));
vi.mock("@/lib/waitlist/times-feedback", () => ({
  waitlistTimesFeedbackEnabled: () => true, TIMES_FEEDBACK_NOTE_MAX: 500,
}));
vi.mock("@/lib/waitlist/decline-owner-email", () => ({
  dispatchDeclineOwnerEmail: (...args: unknown[]) => owner(...args),
}));
vi.mock("@/lib/waitlist/delivery/send", () => ({ sendWaitlistRecipientProofEmail: (args: unknown) => send(args) }));
vi.mock("@/app/book/[slug]/actions", () => ({ publicBookAppointmentAction: (fd: FormData) => book(fd) }));
vi.mock("@/lib/booking/public-slot-range", () => ({
  fetchPublicSlotsForDates: async ({ dates }: { dates: string[] }) => ({
    ok: true, slots: [{ start: slot, end: "2030-01-02T11:45:00Z" }], scanned: dates, skippedOutsideHorizon: [],
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === "resolve_new_client_waitlist_invitation" && args.p_raw_token === token) {
        await beforeResolve?.();
        return { data: [{ result: status, ...invited }] };
      }
      if (name === "resolve_waitlist_invitation_recipient_identity" && args.p_raw_token === token && args.p_raw_capability === capability) {
        return { data: [{ result: "resolved", name: "Test", email: "test@example.test", phone: "555 0100" }] };
      }
      return rpc(name, args);
    },
    from: (table: string) => {
      const q = { select: () => q, eq: () => q, maybeSingle: async () => ({
        data: table === "studios"
          ? { studio_managed_appointments: false, slug: "test", name: "Test", timezone: "UTC" }
          : { name: "Consultation", default_duration_minutes: 45, modality: "consultation", active: true },
      }) };
      return q;
    },
  }),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(issued));
  vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "synthetic-only-replay-signer-123456789");
  vi.stubEnv("WAITLIST_DECLINE_ANSWERS", "0");
  status = "live";
  beforeResolve = undefined;
  effects.length = writes.length = tasks.length = 0;
  jar.clear();
  vi.resetAllMocks();
  send.mockResolvedValue({ disposition: { delivered: "yes" } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it.each([
  [6221, "00000000-0000-4000-8000-000000000001"],
  [6222, undefined],
] as const)("[seed %i] requestInvitationProofAction limits an overlapping request to one proof email", async (_, requestId) => {
  // 0192 always replaces the challenge. 0714 records a receipt in the same
  // transaction and returns no code or delivery address to the losing caller.
  const receipts = new Set<unknown>();
  rpc.mockImplementation((name, args) => {
    if (args.p_raw_token !== token || args.p_ttl_minutes !== 15) throw new Error("unexpected proof scope");
    if (name === "begin_waitlist_invitation_proof_once") {
      const key = args.p_request_id;
      if (receipts.has(key)) return { data: [{ result: "challenge_pending", expires_at: expiresAt }] };
      receipts.add(key);
    } else if (name !== "begin_waitlist_invitation_proof") throw new Error(name);
    effects.push("issued");
    return { data: [{
      result: "challenge_issued", raw_challenge: code, challenge_id: "challenge", issued_at: issued,
      delivery_contact: "test@example.test", expires_at: expiresAt,
    }] };
  });
  const result = await replayPair(() => recipient.requestInvitationProofAction(token, requestId));
  expect(effects).toEqual(["issued"]);
  expect([...receipts]).toEqual([requestId ?? null]);
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code, invitationId: "invitation" }));
  expect(result).toContainEqual(expect.objectContaining({ stage: expect.objectContaining({ kind: "sent" }) }));
  expect(result).toContainEqual(expect.objectContaining({ stage: expect.objectContaining({ kind: "requested" }) }));
  expect(JSON.stringify(result)).not.toContain(code);
  if (requestId) {
    await recipient.requestInvitationProofAction(token, "00000000-0000-4000-8000-000000000002");
    expect(send).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 3_600_000);
    await recipient.requestInvitationProofAction(token, requestId);
    expect(send).toHaveBeenCalledTimes(2);
  }
});

async function submit() {
  return recipient.submitInvitationProofAction(token, code, previous);
}
function prepareProof() {
  rpc.mockImplementation((name, args) => {
    if (name !== "complete_waitlist_invitation_proof" || args.p_raw_token !== token || args.p_raw_challenge !== code) throw new Error("unexpected proof");
    if (effects.length) return { data: [{ result: "no_challenge" }] };
    effects.push("verified");
    return { data: [{ result: "verified", raw_capability: capability, expires_at: expiresAt }] };
  });
}
async function prove() {
  prepareProof();
  expect(await submit()).toMatchObject({ kind: "offer" });
  effects.length = 0;
  rpc.mockReset();
}

it("[seed 6223] submitInvitationProofAction grants one capability and preserves its cookie", async () => {
  prepareProof();
  const results = await replayPair(submit);
  expect(results.map(r => r.kind).sort()).toEqual(["offer", "proof"]);
  expect(effects).toEqual(["verified"]);
  expect(writes).toEqual(["wl_proof_capability"]);
  expect(jar.get("wl_proof_capability")).toBeTruthy();
  expect(JSON.stringify(results)).not.toContain(capability);
});

it.each([
  [6224, "declineInvitationAction", "decline_new_client_waitlist_invitation", () => recipient.declineInvitationAction(token)],
  [6225, "noTimesWorkAction", "decline_waitlist_invitation_with_answers", () => recipient.noTimesWorkAction(token, "Morning work", "Afternoons")],
  [6226, "noLongerNeedAction", "request_waitlist_withdrawal", () => recipient.noLongerNeedAction(token)],
  [6227, "timesDontWorkAction", "decline_waitlist_invitation_times_unsuitable", () => recipient.timesDontWorkAction(token, "Afternoons")],
] as const)("[seed %i] %s consumes a proven offer once", async (_, action, command, run) => {
  await prove();
  const answers = action === "noTimesWorkAction";
  vi.stubEnv("WAITLIST_DECLINE_ANSWERS", answers || action === "noLongerNeedAction" ? "1" : "0");
  const barrier = pairBarrier();
  rpc.mockImplementation(async (name, args) => {
    if (name !== command || args.p_raw_token !== token || args.p_raw_capability !== capability) throw new Error("unexpected scope");
    await barrier();
    const duplicate = status !== "live";
    if (!duplicate) effects.push(command);
    status = "declined";
    if (action === "timesDontWorkAction") return { data: duplicate ? "invalid_token" : "returned_to_waiting" };
    if (action === "noLongerNeedAction") return { data: [{ result: duplicate ? "proof_invalid" : "recorded" }] };
    if (duplicate) return { data: [{ result: answers ? "already_declined" : "not_live" }] };
    return { data: [{ result: "declined", invitation_id: invited.invitation_id, entry_id: invited.entry_id }] };
  });
  const results = await replayPair(run);
  await Promise.all(tasks.map(task => task()));
  expect(results.map(r => r.kind)).toContain("declined");
  expect(effects).toEqual([command]);
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(owner).toHaveBeenCalledTimes(answers ? 1 : 0);
  expect(jar.get("wl_proof_capability")).toBe("");
});

it("[seed 6228] bookInvitationSlotAction spends the invitation on one appointment", async () => {
  await prove();
  // Vitest bypasses the mock on a concurrent dynamic import. Let one
  // request finish the import, then rendezvous at the booking command.
  const loaded = Promise.withResolvers<void>();
  let first = true;
  beforeResolve = async () => {
    if (!first) await loaded.promise;
    first = false;
  };
  const barrier = pairBarrier();
  book.mockImplementation(async (fd: FormData) => {
    loaded.resolve();
    await barrier();
    expect(Object.fromEntries(fd)).toMatchObject({ invitation_token: token, invitation_capability: capability,
      service_id: "consult", starts_at: slot, email: "test@example.test" });
    if (status !== "live") return { ok: false, code: "invitation_consumed" };
    status = "already_redeemed";
    effects.push(String(fd.get("starts_at")));
    return { ok: true };
  });
  const run = () => recipient.bookInvitationSlotAction(token, slot);
  expect((await replayPair(run)).map(r => r.kind).sort()).toEqual(["booked", "closed"]);
  vi.setSystemTime(Date.now() + 3_600_000);
  expect(await run()).toMatchObject({ kind: "closed" });
  expect(effects).toEqual([slot]);
  expect(book).toHaveBeenCalledTimes(2);
});
