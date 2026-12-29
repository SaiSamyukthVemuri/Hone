import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pairBarrier, replayPair } from "../../helpers/replay";
import * as life from "@/app/(app)/settings/waitlist/actions";
import * as profile from "@/app/(app)/settings/waitlist/profile-actions";
import { acknowledgeReplyAction } from "@/app/(app)/settings/waitlist/replies/actions";
import { inviteToBookAction, inviteToBookFormAction } from "@/app/(app)/settings/waitlist/invite-actions";
import * as batch from "@/app/(app)/settings/waitlist/over-invite/actions";
import { OVER_INVITE_NOTICES } from "@/lib/waitlist/over-invite-result";

// Simulated database boundary. The owner commands, adapters, retry worker and
// their delivery decisions all run against the same rows across requests.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [studio, user, entry, service, invitation, batchId, item, replacement] = Array.from({ length: 8 }, (_, i) => id(i + 1));
const actor = { p_studio_id: studio, p_actor_user_id: user };
const rpc = vi.fn<(name: string, args: Record<string, unknown>) => unknown>();
const read = vi.fn();
const notice = vi.fn();
const email = vi.fn();
const sms = vi.fn();
const deliver = vi.fn();
const tasks: Promise<void>[] = [];
const issued = {
  invitation_id: invitation, raw_token: "a".repeat(64), issued_at: "2030-01-01T10:00:00Z",
  expires_at: "2030-01-03T10:00:00Z", delivery_email: "recipient@example.test",
};
function form(values: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
}
function client() {
  const query = { select: () => query, eq: () => query, maybeSingle: read };
  return { rpc, from: () => query };
}
class Redirect extends Error {}
async function redirectOf(run: () => Promise<void>) {
  try { await run(); } catch (e) {
    if (e instanceof Redirect) return e.message;
    throw e;
  }
}
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Redirect(url); } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: notice, delete: vi.fn() }) }));
vi.mock("next/server", () => ({ after: (task: Promise<void>) => tasks.push(task) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => client() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({
  practitioner: { role: "owner", user_id: user }, studio: { id: studio, timezone: "UTC" },
}) }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://studio.example.test" }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn() }));
vi.mock("@/lib/booking/new-client-admission", () => ({
  getNewClientAdmissionMode: async () => "waitlist", invitedBookingRefusalKind: async () => null,
}));
vi.mock("@/app/(app)/settings/waitlist/window-capacity-actions", () => ({
  estimateWindowCapacityAction: async () => ({ ok: true, open: 1 }),
}));
vi.mock("@/lib/waitlist/send-time-fit", () => ({ computeConsultationFit: async () => ({ ok: true, fit: 1 }) }));
vi.mock("@/lib/waitlist/delivery/send", () => ({ sendWaitlistInvitationEmail: (args: unknown) => email(args) }));
vi.mock("@/lib/waitlist/delivery/sms", () => ({ sendWaitlistInvitationSms: (args: unknown) => sms(args) }));
vi.mock("@/lib/waitlist/over-invite-deliver", () => ({ deliverIssued: (...args: unknown[]) => deliver(...args) }));
vi.mock("@/lib/waitlist/over-invite-shown", () => ({
  asReader: (db: unknown) => db,
  loadRefusedTargets: async () => [{ entryId: entry, itemId: item }],
  loadUnknownTargets: async () => [{ entryId: entry, itemId: item }],
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  tasks.length = 0;
  deliver.mockResolvedValue("accepted");
  email.mockResolvedValue({ disposition: { delivered: "yes", providerAttempted: true } });
});
afterEach(() => { vi.restoreAllMocks(); });

it.each([
  [6201, "removeWaitlistEntryAction", "remove_new_client_waitlist_entry", "removed", "remove.already_removed"],
  [6202, "claimWaitlistEntryAction", "claim_new_client_waitlist_entry", "claimed", "claim.not_waiting"],
  [6203, "releaseWaitlistEntryAction", "release_new_client_waitlist_entry", "released", "release.not_releasable"],
  [6204, "expireWaitlistInvitationAction", "expire_new_client_waitlist_invitation", "expired", "expire.not_invited"],
  [6205, "requeueWaitlistEntryAction", "requeue_new_client_waitlist_entry", "requeued", "requeue.not_requeueable"],
  [6206, "closeUnbookedWaitlistInvitationAction", "close_unbooked_new_client_waitlist_invitation", "closed", "close.already_closed"],
] as const)("[seed %i] %s transitions once and surfaces the stale command", async (_, action, command, target, stale) => {
  const barrier = pairBarrier();
  const effects: string[] = [];
  rpc.mockImplementation(async (name, args) => {
    expect(args).toEqual({ ...actor, p_entry_id: entry });
    if (name === "resolve_waitlist_invitation_followup") {
      effects.push("resolved");
      return { data: "resolved" };
    }
    expect(name).toBe(command);
    await barrier();
    if (effects.length) return { data: stale.split(".")[1] };
    effects.push(target);
    return { data: target };
  });
  const result = await replayPair(() => redirectOf(() => life[action](form({ entry_id: entry }))));
  expect(result).toContain("/waitlist");
  expect(effects).toEqual(target === "closed" ? ["closed", "resolved"] : [target]);
  expect(notice.mock.calls.map(c => c[1])).toEqual(target === "removed" ? ["remove.removed", stale] : [stale]);
});

it("[seed 6207] acknowledgeReplyAction consumes one reply and reports a stale second click", async () => {
  const replies = new Set([invitation, replacement]);
  rpc.mockImplementation((name, args) => {
    expect(name).toBe("acknowledge_waitlist_times_feedback");
    expect(args).toEqual({ ...actor, p_invitation_id: invitation });
    return { data: replies.delete(String(args.p_invitation_id)) ? "acknowledged" : "not_found" };
  });
  const results = await replayPair(() => redirectOf(() => acknowledgeReplyAction(form({ invitationId: invitation }))));
  expect(results.sort()).toEqual(["/waitlist/replies", "/waitlist/replies?ack=failed"]);
  expect([...replies]).toEqual([replacement]);
});

it("[seed 6208] setWaitlistAvailabilityFormAction confirms the same preference", async () => {
  let preference: unknown;
  rpc.mockImplementation((name, args) => {
    expect(name).toBe("set_waitlist_entry_availability");
    expect(args).toEqual({ ...actor, p_entry_id: entry, p_preference: "weekdays" });
    if (preference === args.p_preference) return { data: "confirmed" };
    preference = args.p_preference;
    return { data: "stated" };
  });
  const responses = await replayPair(() => profile.setWaitlistAvailabilityFormAction(null, form({ entry_id: entry, preference: "weekdays" })));
  expect(responses).toEqual([{ ok: true }, { ok: true }]);
  expect(preference).toBe("weekdays");
});

it.each([
  [6209, "addWaitlistEntryFormAction", "create_practitioner_waitlist_entry", "created"],
  [6210, "importLegacyWaitlistEntryFormAction", "import_legacy_waitlist_entry", "imported"],
] as const)("[seed %i] %s retains one active entry per address", async (_, action, command, result) => {
  const people = new Map<string, unknown>();
  rpc.mockImplementation((name, args) => {
    expect(name).toBe(command);
    expect(args).toMatchObject({ ...actor, p_name: "Test", p_email: issued.delivery_email });
    const key = String(args.p_email);
    if (people.has(key)) return { data: [{ result: "already_waiting" }] };
    people.set(key, args.p_name);
    return { data: [{ result }] };
  });
  const responses = await replayPair(() => profile[action](null, form({ name: "Test", email: issued.delivery_email, provenance: "unknown" })));
  expect(responses.filter(r => r.ok)).toHaveLength(1);
  expect([...people]).toEqual([[issued.delivery_email, "Test"]]);
});

it.each([
  [6211, "inviteToBookAction", inviteToBookAction],
  [6212, "inviteToBookFormAction", inviteToBookFormAction],
] as const)("[seed %i] %s dispatches only the winning admission", async (_, __, action) => {
  const effects: string[] = [];
  rpc.mockImplementation((command, args) => {
    if (command === "record_waitlist_invitation_delivery") {
      expect(args).toEqual({ p_studio_id: studio, p_invitation_id: invitation, p_disposition: "accepted" });
      effects.push("accepted");
      return { data: "recorded" };
    }
    expect(command).toBe("admit_new_client_waitlist_entry");
    expect(args).toMatchObject({ ...actor, p_entry_id: entry, p_service_id: service, p_allowed_weekdays: [1, 2, 3, 4, 5] });
    if (effects.length) return { data: [{ result: "already_invited" }] };
    effects.push("admitted");
    return { data: [{ result: "admitted", ...issued }] };
  });
  await replayPair(async () => { await action(form({ entry_id: entry, service_id: service, window_days: "7", allowed_days_preset: "weekdays" })); });
  await Promise.all(tasks);
  expect(effects).toEqual(["admitted", "accepted"]);
  expect(email).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ invitationId: invitation, recipientEmail: issued.delivery_email }));
  expect(sms).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ invitationId: invitation }));
});

it("[seed 6213] stopBatchAction cancels pending items exactly once", async () => {
  let pending = 3;
  rpc.mockImplementation((name, args) => {
    expect(name).toBe("stop_waitlist_batch");
    expect(args).toMatchObject({ ...actor, p_batch_id: batchId });
    const cancelled = pending;
    pending = 0;
    return { data: [{ result: cancelled ? "stopped" : "nothing_pending", cancelled }] };
  });
  const results = await replayPair(() => batch.stopBatchAction({ state: "idle" }, form({ batchId })));
  expect(results).toContainEqual({ state: "notice", notice: OVER_INVITE_NOTICES.stopped(3) });
  expect(results).toContainEqual({ state: "notice", notice: OVER_INVITE_NOTICES.nothingToStop });
  expect(pending).toBe(0);
});

it("[seed 6214] sendOverInviteAction races two workers on the same batch key", async () => {
  const keys = new Set<string>();
  const transitions: string[] = [];
  read.mockResolvedValue({ data: { id: service } });
  rpc.mockImplementation((name, args) => {
    switch (name) {
      case "preview_waitlist_over_invite":
        return { data: [{ result: "ok", live_count: 0, expiring_within_24h: 0, selected: 1, admissible: 1 }] };
      case "create_waitlist_invitation_batch": {
        expect(args).toMatchObject({ ...actor, p_batch_key: batchId, p_entry_ids: [entry], p_service_id: service });
        const key = String(args.p_batch_key);
        const exists = keys.has(key);
        keys.add(key);
        return { data: [{ result: exists ? "exists" : "created", batch_id: batchId, quantity: 1 }] };
      }
      case "claim_waitlist_batch_items":
        expect(args).toMatchObject({ p_batch_id: batchId, p_actor_user_id: user });
        if (transitions.length) return { data: [] };
        transitions.push("claimed");
        return { data: [{ item_id: item, batch_id: batchId, studio_id: studio, entry_id: entry, actor_user_id: user,
          service_id: service, ttl_hours: 48, start_date: "2030-01-01", end_date: "2030-01-07" }] };
      case "admit_new_client_waitlist_entry":
        expect(args).toMatchObject({ ...actor, p_entry_id: entry, p_service_id: service });
        transitions.push("issued");
        return { data: [{ result: "admitted", ...issued }] };
      case "settle_waitlist_batch_item":
        expect(args).toMatchObject({ p_expected_invitation_id: invitation, p_item_id: item });
        transitions.push(String(args.p_outcome));
        return { data: "settled" };
      default: throw new Error(name);
    }
  });
  const results = await replayPair(() => batch.sendOverInviteAction({ state: "idle" }, form({
    batchKey: batchId, serviceId: service, entryId: entry, windowDays: "7", shownFit: "1",
    shownActive: "0", shownExtra: "1", confirmed: "on",
  })));
  expect(results.every(r => r.state === "progress")).toBe(true);
  expect([...keys]).toEqual([batchId]);
  expect(transitions).toEqual(["claimed", "issued", "sent"]);
  expect(deliver).toHaveBeenCalledTimes(1);
});

it.each([
  [6215, "retryFailedDeliveriesAction", "confirmRetry", "failed", "delivery_refused"],
  [6216, "retryUnknownDeliveriesAction", "confirmRetryUnknown", "unknown", "delivery_unknown"],
] as const)("[seed %i] %s only delivers the winning replacement", async (_, action, confirmation, initial, reason) => {
  const row = { state: String(initial), invitation_id: invitation, reason_class: String(reason) as string | null };
  const barrier = pairBarrier();
  read.mockImplementation(async () => {
    const data = { ...row };
    await barrier();
    return { data };
  });
  rpc.mockImplementation((name, args) => {
    if (name === "replace_waitlist_invitation") {
      expect(args).toMatchObject({ ...actor, p_entry_id: entry, p_expected_invitation_id: invitation });
      if (row.invitation_id !== args.p_expected_invitation_id) return { data: [{ result: "state_changed" }] };
      row.invitation_id = replacement;
      return { data: [{ ...issued, result: "replaced", invitation_id: replacement }] };
    }
    expect(name).toBe("settle_waitlist_batch_item");
    expect(args).toMatchObject({ p_item_id: item, p_entry_id: entry, p_studio_id: studio });
    if (args.p_expected_invitation_id !== row.invitation_id ||
        (args.p_expected_state !== null && args.p_expected_state !== row.state)) return { data: "state_changed" };
    row.state = String(args.p_outcome);
    row.reason_class = args.p_reason_class as string | null;
    return { data: "settled" };
  });
  // Load a second module graph so the process-local inFlight set cannot
  // serialize two workers before they read the same retryable item.
  vi.resetModules();
  const second = await import("@/app/(app)/settings/waitlist/over-invite/actions");
  const workers = [batch, second];
  const results = await replayPair(() => workers.shift()![action]({ state: "idle" }, form({ [confirmation]: "on" })));
  expect(read).toHaveBeenCalledTimes(2);
  expect(results.filter(r => r.state === "progress" && r.sent === 1)).toHaveLength(1);
  expect(row).toEqual({ state: "sent", invitation_id: replacement, reason_class: null });
  expect(deliver).toHaveBeenCalledExactlyOnceWith(studio, expect.objectContaining({ invitationId: replacement }), entry, expect.anything());
});
