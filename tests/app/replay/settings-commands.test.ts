import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import * as tax from "@/app/(app)/settings/payments/tax-actions";
import * as followUp from "@/app/(app)/settings/waitlist/follow-up-actions";
import * as hours from "@/app/(app)/settings/availability/actions";
import * as profile from "@/app/(app)/settings/profile/actions";
import * as team from "@/app/(app)/settings/team/actions";
import * as record from "@/app/(app)/records/actions";
import * as support from "@/app/(app)/settings/support-access/actions";
import * as cancellation from "@/app/(app)/settings/payments/cancellation-fee-actions";
import { setReceptionistActiveAction } from "@/app/(app)/settings/team/receptionist-actions";
import { editPortalPresentation } from "@/app/(app)/settings/studio/client-portal/actions";
import { setStudioManagedAppointmentsAction } from "@/app/(app)/settings/studio/actions";
import { updateNewClientAdmissionModeAction } from "@/app/(app)/settings/booking/actions";
import { moveServiceAction } from "@/app/(app)/settings/services/actions";

const studioId = "20000000-0000-4000-8000-000000000001";
const owner = "20000000-0000-4000-8000-000000000002";
const target = "20000000-0000-4000-8000-000000000003";
const actor = {
  studio: { id: studioId, timezone: "UTC", practitioner_capacity_enabled: true, studio_managed_appointments: false },
  practitioner: { id: owner, user_id: "auth-owner", active: true, role: "owner" },
};
vi.mock("@/lib/billing/tax/settings-card-server", () => ({ studioTaxesEnabled: async () => true }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => structuredClone(actor) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => client() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));

type Row = Record<string, unknown>;
const date = "2026-09-15";
const monday = { day_of_week: 1, is_open: true, open_time: "09:00", close_time: "17:00" };
const policyHash = "a".repeat(64);
let commands: Array<{ name: string; args: Row }>;
let state: Row;
let calendar: Map<string, unknown>;
const stale = () => Response.json({ code: "40001" }, { status: 409 });

function client() {
  return createClient("https://db.example.test", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      const name = pathname.split("/").at(-1)!;
      if (init?.method === "GET" && searchParams.get("studio_id") === "eq." + studioId) {
        if (name === "practitioners" && searchParams.get("id") === "eq." + target) return Response.json([{ id: target }]);
        if (name === "studio_availability_default") return Response.json([monday]);
        if (name === "studio_recurring_break_rules" && searchParams.get("id") === "eq." + target) return Response.json([state.rule]);
      }
      if (!pathname.includes("/rpc/") || init?.method !== "POST") throw new Error(name);
      const args: Row = JSON.parse(String(init.body));
      commands.push({ name, args });
      const { p_scope_practitioner_id: scope, p_day_of_week: day, p_effective_date: on } = args;
      const slot = (key: unknown) => `${scope ?? "studio"}:${key}`;
      const times = { is_open: args.p_is_open, open_time: args.p_open_time, close_time: args.p_close_time };
      switch (name) {
        case "upsert_availability_day_locked": calendar.set(slot(day), times); break;
        case "upsert_availability_override_locked": calendar.set(slot(on), times); break;
        case "delete_availability_override_locked": calendar.delete(slot(on ?? args.p_id)); break;
        case "delete_availability_day_locked":
          if (day === null) for (let i = 0; i < 7; i++) calendar.delete(slot(i));
          else calendar.delete(slot(day));
          break;
        case "save_weekly_availability":
          for (const { day_of_week, ...hours } of args.p_days as Row[]) calendar.set(slot(day_of_week), hours);
          break;
        case "update_recurring_break_rule_and_rematerialize":
          state.rule = { label: args.p_label, days_of_week: args.p_days_of_week, start_local_time: args.p_start_local_time,
            end_local_time: args.p_end_local_time, practitioner_id: args.p_practitioner_id, active: args.p_active };
          break;
        case "delete_recurring_break_rule": state.rule = null; break;
        case "update_own_practitioner_profile":
          state.displayName = args.p_display_name ?? state.displayName;
          state.color = args.p_color ?? state.color;
          return Response.json(owner);
        case "set_own_calendar_feed_token_hash": state.feed = args.p_token_hash; return Response.json(owner);
        case "set_studio_managed_appointments": state.managed = args.p_enabled; return Response.json(state.managed);
        case "set_new_client_admission_mode": state.admission = args.p_mode; return Response.json([{ outcome: "ok" }]);
        case "set_session_aftercare_explained": state.explained = args.p_explained; break;
        case "set_sterile_item_used_up": {
          const changed = state.used !== args.p_used_up;
          state.used = args.p_used_up;
          return Response.json([{ result: changed ? "marked" : "unchanged" }]);
        }
        case "set_practitioner_active_locked": state.active = args.p_active; break;
        case "set_studio_receptionist_active": {
          const changed = state.active !== args.p_active;
          state.active = args.p_active;
          return Response.json(changed ? "updated" : "no_change");
        }
        case "reorder_studio_service": {
          const order = state.order as string[];
          const pos = order.indexOf(String(args.p_service_id));
          if (args.p_expected_position !== pos) return stale();
          if (args.p_move !== "down") throw new Error("Unexpected direction");
          order.splice(pos + 1, 0, ...order.splice(pos, 1));
          return Response.json(order);
        }
        case "answer_support_request":
        case "stop_my_support_access":
          if (state.support !== (name === "answer_support_request" ? "pending" : "allowed")) return Response.json({ status: "stale" });
          state.support = name === "stop_my_support_access" ? "stopped" : args.p_allow ? "allowed" : "refused";
          return Response.json({ status: state.support });
        case "edit_studio_portal_presentation":
          if (state.revision !== args.p_revision) return stale();
          state.mode = args.p_operation;
          state.revision = Number(state.revision) + 1;
          return Response.json(state.revision);
        case "save_cancellation_fee_rules":
        case "set_cancellation_fee_rules_enabled":
          if (state.revision !== args.p_expected_revision) return stale();
          if (name === "save_cancellation_fee_rules") {
            state = { notice_hours: args.p_notice_hours, notice_mode: args.p_notice_mode, notice_value: args.p_notice_value,
              same_day_mode: args.p_same_day_mode, same_day_value: args.p_same_day_value, enabled: false,
              policy_snapshot_hash: args.p_presented_policy_hash, revision: 1 };
          } else state.enabled = args.p_enabled;
          state.revision = Number(state.revision) + 1;
          return Response.json([state]);
        case "end_studio_tax":
          if (state.end) return Response.json([{ result: "already_ended" }]);
          state.end = args.p_effective_to;
          return Response.json([{ result: "ended" }]);
        case "withdraw_studio_tax":
          if (!state.tax) return Response.json([{ result: "not_found" }]);
          state.tax = null;
          return Response.json([{ result: "withdrawn" }]);
        case "confirm_studio_tax_collection":
        case "set_studio_tax_collection": {
          if (state.version !== args.p_expected_version) return Response.json([{ result: "stale" }]);
          const enabling = args.p_accept_responsibility === true;
          state.version = Number(state.version) + (enabling ? 3 : 1);
          state.enabled = enabling || args.p_on;
          return Response.json([{ result: state.enabled ? "on" : "off" }]);
        }
        case "set_studio_tax_service_choice":
          state.choice = { service: args.p_service_id, tax: args.p_studio_tax_id, mode: args.p_pricing_mode };
          return Response.json([{ result: "saved" }]);
        case "mark_waitlist_decline_handled":
        case "keep_waitlist_withdrawal":
        case "link_waitlist_followup_appointment":
        case "erase_waitlist_decline_answers": {
          const [first, repeated] = {
            mark_waitlist_decline_handled: ["handled", "already_handled"],
            keep_waitlist_withdrawal: ["kept", "already_resolved"],
            link_waitlist_followup_appointment: ["booked", "already_booked"],
            erase_waitlist_decline_answers: ["erased", "already_erased"],
          }[name];
          if (state.done) return Response.json([{ result: repeated }]);
          state.done = first;
          if (first === "booked") state.appointment = args.p_appointment_id;
          return Response.json([{ result: first }]);
        }
        default: throw new Error("Unexpected command " + name);
      }
      return Response.json("ok");
    } },
  });
}

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, value] of Object.entries(fields)) fd.set(k, value);
  return fd;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 8, 15) });
  commands = [];
  state = { active: true, feed: "old", displayName: "Original", color: "rose", managed: false, explained: false, used: false };
  calendar = new Map();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type Run = () => Promise<{ ok: boolean } | void>;
const commandsByTarget: Array<[string, Run, string, Row, Row]> = [
  ["updateOwnProfileAction", () => profile.updateOwnProfileAction(form({ display_name: "New" })), "update_own_practitioner_profile", { p_studio_id: studioId }, { displayName: "New", color: "rose" }],
  ["updatePractitionerColorAction", () => profile.updatePractitionerColorAction(form({ color: "sky" })), "update_own_practitioner_profile", { p_studio_id: studioId }, { displayName: "Original", color: "sky" }],
  ["clearCalendarFeedTokenAction", () => profile.clearCalendarFeedTokenAction(), "set_own_calendar_feed_token_hash", { p_studio_id: studioId }, { feed: null }],
  ["setStudioManagedAppointmentsAction", () => setStudioManagedAppointmentsAction(form({ studio_managed_appointments: "true" })), "set_studio_managed_appointments", { p_studio_id: studioId }, { managed: true }],
  ["removePractitionerAction", () => team.removePractitionerAction(form({ id: target })), "set_practitioner_active_locked", { p_studio_id: studioId, p_target_practitioner_id: target, p_actor_practitioner_id: owner }, { active: false }],
  ["setReceptionistActiveAction", () => setReceptionistActiveAction(form({ id: target, active: "false" })), "set_studio_receptionist_active", { p_studio_id: studioId, p_receptionist_id: target, p_owner_practitioner_id: owner }, { active: false }],
  ["setSterileItemUsedUpAction", () => record.setSterileItemUsedUpAction(target, true), "set_sterile_item_used_up", { p_studio_id: studioId, p_item_id: target }, { used: true }],
  ["setServiceTaxAction", () => tax.setServiceTaxAction(form({ service_id: "svc", studio_tax_id: target })), "set_studio_tax_service_choice", { p_studio_id: studioId }, { choice: { service: "svc", tax: target, mode: "exclusive" } }],
  ["markAftercareExplainedAction", () => record.markAftercareExplainedAction(form({ session_id: target, explained: "true" })), "set_session_aftercare_explained", { p_session_id: target }, { explained: true }],
  ["updateNewClientAdmissionModeAction", async () => {
    await expect(updateNewClientAdmissionModeAction(form({ new_client_admission_mode: "closed" }))).rejects.toThrow("/settings/booking/link?saved=1");
  }, "set_new_client_admission_mode", { p_studio_id: studioId }, { admission: "closed" }],
];

it.each(commandsByTarget)("%s converges with separate clients and a delayed retry", async (_name, invoke, name, args, expected) => {
  const check = async () => {
    const outcome = await invoke();
    if (outcome !== undefined) expect(outcome).toMatchObject({ ok: true });
  };
  await replayPair(check);
  expect(state).toMatchObject(expected);
  const saved = structuredClone(state);
  vi.setSystemTime(Date.now() + 3_600_000);
  await check();
  expect(state).toEqual(saved);
  expect(commands).toHaveLength(3);
  for (const command of commands) expect(command).toMatchObject({ name, args });
});

const rules = { revision: 1, enabled: false, notice_hours: 24, notice_mode: "fixed", notice_value: 1500, same_day_mode: "percent", same_day_value: 4000, policy_snapshot_hash: policyHash };
const targetSession = { studioId, sessionId: target };
const guarded: Array<[string, Run, Row, Row, Row]> = [
  ["endStudioTaxAction", () => tax.endStudioTaxAction(form({ studio_tax_id: target })), { end: null }, { end: "2026-09-14" }, { p_studio_id: studioId, p_studio_tax_id: target }],
  ["withdrawStudioTaxAction", () => tax.withdrawStudioTaxAction(form({ studio_tax_id: target })), { tax: target }, { tax: null }, { p_studio_id: studioId, p_studio_tax_id: target }],
  ["confirmTaxCollectionAction", () => tax.confirmTaxCollectionAction(form({ responsibility: "on", version: "1" })), { version: 1, enabled: false }, { version: 4, enabled: true }, { p_studio_id: studioId, p_accept_responsibility: true }],
  ["disableTaxCollectionAction", () => tax.disableTaxCollectionAction(form({ disable: "on", version: "1" })), { version: 1, enabled: true }, { version: 2, enabled: false }, { p_studio_id: studioId, p_on: false }],
  ["saveCancellationFeeRulesAction", () => cancellation.saveCancellationFeeRulesAction({ expectedRevision: 1, noticeHours: 12, noticeMode: "fixed", noticeValue: 2000, sameDayMode: "percent", sameDayValue: 5000, policyHash, policyReviewed: true }),
    rules, { ...rules, notice_hours: 12, notice_value: 2000, same_day_value: 5000, revision: 2 }, { p_studio_id: studioId }],
  ["setCancellationFeeRulesEnabledAction", () => cancellation.setCancellationFeeRulesEnabledAction({ expectedRevision: 1, enabled: true }),
    rules, { ...rules, revision: 2, enabled: true }, { p_studio_id: studioId }],
  ["answerSupportRequestAction", () => support.answerSupportRequestAction({ ...targetSession, allow: true }),
    { support: "pending" }, { support: "allowed" }, { p_studio: studioId, p_session: target }],
  ["stopSupportAccessAction", () => support.stopSupportAccessAction(targetSession), { support: "allowed" }, { support: "stopped" }, { p_studio: studioId, p_session: target }],
  ["editPortalPresentation", () => editPortalPresentation(studioId, 1, "publish"), { revision: 1 }, { revision: 2, mode: "publish" }, { p_studio_id: studioId }],
  ["moveServiceAction", () => moveServiceAction({ id: target, move: "down", expectedPosition: 0 }), { order: [target, "second", "third"] }, { order: ["second", target, "third"] }, { p_studio_id: studioId }],
];
it.each(guarded)("%s accepts one transition and rejects out-of-date commands", async (_name, invoke, initial, expected, scope) => {
  state = structuredClone(initial);
  expect((await replayPair(invoke)).filter(r => r?.ok)).toHaveLength(1);
  expect(state).toEqual(expected);
  vi.setSystemTime(Date.now() + 3_600_000);
  expect(await invoke()).toMatchObject({ ok: false });
  expect(state).toEqual(expected);
  expect(commands).toHaveLength(3);
  for (const command of commands) expect(command.args).toMatchObject(scope);
});

const times = { is_open: "true", open_time: "09:00", close_time: "17:00" };
const scope = { practitioner_id: target };
const settings: Array<[(fd: FormData) => Promise<{ ok: boolean }>, Record<string, string>, string | null, string, "day" | "week" | "reset"]> = [
  [hours.upsertDayDefaultAction, { day_of_week: "1", ...times }, null, "1", "day"],
  [hours.saveWeeklyDefaultsAction, { is_open_1: "true", open_time_1: "09:00", close_time_1: "17:00" }, null, "1", "week"],
  [hours.upsertOverrideAction, { effective_date: date, ...times }, null, date, "day"],
  [hours.deleteOverrideAction, { id: target }, null, target, "reset"],
  [hours.upsertScopedDayDefaultAction, { ...scope, day_of_week: "1", ...times }, target, "1", "day"],
  [hours.resetPractitionerDayAction, { ...scope, day_of_week: "1" }, target, "1", "reset"],
  [hours.customizePractitionerWeekAction, scope, target, "1", "week"],
  [hours.resetPractitionerWeekAction, scope, target, "1", "reset"],
  [hours.upsertScopedOverrideAction, { ...scope, effective_date: date, ...times }, target, date, "day"],
  [hours.resetPractitionerOverrideAction, { ...scope, effective_date: date }, target, date, "reset"],
];
it.each(settings.map(([action, fields, practitioner, slot, kind]) => ({ name: action.name, action, fields, practitioner, slot, kind })))("$name keeps one schedule per scope", async ({ action, fields, practitioner, slot, kind }) => {
  const key = `${practitioner ?? "studio"}:${slot}`;
  if (kind === "reset") calendar.set(key, monday);
  calendar.set("other:1", "untouched");
  const invoke = async () => expect(await action(form(fields))).toMatchObject({ ok: true });
  await replayPair(invoke);
  if (kind === "reset") expect(calendar.has(key)).toBe(false);
  else expect(calendar.get(key)).toEqual({ is_open: true, open_time: "09:00", close_time: "17:00" });
  expect(calendar.size).toBe(kind === "reset" ? 1 : kind === "week" ? 8 : 2);
  expect(calendar.get("other:1")).toBe("untouched");
  const saved = structuredClone(calendar);
  vi.setSystemTime(Date.now() + 3_600_000);
  await invoke();
  expect(calendar).toEqual(saved);
  expect(commands).toHaveLength(3);
  for (const command of commands) expect(command.args).toMatchObject({ p_studio_id: studioId, p_scope_practitioner_id: practitioner });
});

it.each([
  [hours.updateRecurringBreakRuleAction, { label: "Lunch", days_of_week: "1", start_local: "12:00", end_local: "13:00" }, { label: "Lunch", active: true }],
  [hours.toggleRecurringBreakRuleActiveAction, { active: "false" }, { label: "Break", active: false }],
  [hours.deleteRecurringBreakRuleAction, {}, null],
] as const)("%o retains the scoped recurring rule state", async (action, input, expected) => {
  state.rule = { label: "Break", days_of_week: [1], start_local_time: "12:00", end_local_time: "13:00", practitioner_id: target, active: true };
  const invoke = async () => expect(await action(form({ id: target, ...input }))).toMatchObject({ ok: true });
  await replayPair(invoke);
  if (expected === null) expect(state.rule).toBeNull();
  else expect(state.rule).toMatchObject(expected);
  const saved = structuredClone(state);
  await invoke();
  expect(state).toEqual(saved);
  for (const command of commands) expect(command.args).toMatchObject({ p_studio_id: studioId, p_rule_id: target });
});

it.each([
  ["markHandledAction", followUp.markHandledAction, "handled"],
  ["keepWithdrawalAction", followUp.keepWithdrawalAction, "kept"],
  ["linkAppointmentAction", followUp.linkAppointmentAction, "booked"],
  ["eraseAnswersAction", followUp.eraseAnswersAction, "erased"],
] as const)("%s reports exactly one waitlist transition", async (_name, action, done) => {
  vi.stubEnv("WAITLIST_DECLINE_ANSWERS", "1");
  const invoke = async () => {
    try {
      await action(form({ followupId: target, appointmentId: owner }));
      throw new Error("Missing redirect");
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return error.message;
    }
  };
  expect((await replayPair(invoke)).sort()).toEqual(["/waitlist?fu=already#follow-up", "/waitlist?fu=done#follow-up"]);
  const saved = structuredClone(state);
  expect(state.done).toBe(done);
  if (done === "booked") expect(state.appointment).toBe(owner);
  vi.setSystemTime(Date.now() + 3_600_000);
  expect(await invoke()).toBe("/waitlist?fu=already#follow-up");
  expect(state).toEqual(saved);
  expect(commands).toHaveLength(3);
  for (const command of commands) expect(command.args).toMatchObject({ p_studio_id: studioId, p_actor_user_id: "auth-owner", p_followup_id: target });
});
