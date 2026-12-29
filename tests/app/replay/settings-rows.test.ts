import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import { deleteBlockoutAction, deleteTimedBlockAction, updateTimedBlockAction } from "@/app/(app)/settings/availability/actions";
import * as studio from "@/app/(app)/settings/studio/actions";
import { setStudioSmsSettingsAction } from "@/app/(app)/settings/studio/sms-settings-actions";
import * as services from "@/app/(app)/settings/services/actions";
import * as consent from "@/app/(app)/settings/consent/actions";
import * as records from "@/app/(app)/records/actions";
import * as tracking from "@/app/(app)/settings/tracking/actions";
import * as team from "@/app/(app)/settings/team/actions";
import * as fees from "@/app/(app)/settings/payments/fee-settings-actions";
import { updateStudioFeeAmountsAction } from "@/app/(app)/settings/payments/fee-amounts-actions";
import { updateStudioBookingPrefsAction } from "@/app/(app)/settings/booking/actions";
import { markAllNotificationsAsReadAction, markNotificationReadAction } from "@/app/(app)/notifications/actions";

const studioId = "10000000-0000-4000-8000-000000000001";
const ownerId = "10000000-0000-4000-8000-000000000002";
const id = "10000000-0000-4000-8000-000000000003";
const other = "10000000-0000-4000-8000-000000000004";
const actor = {
  practitioner: { id: ownerId, active: true, role: "owner", email: "owner@example.test" },
  studio: { id: studioId, timezone: "UTC", name: "Synthetic", created_at: "2025-01-01T00:00:00Z" },
};
const send = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "test@example.test", getResendTransport: () => ({ emails: { send } }) }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://example.test" }));
vi.mock("@/lib/rate-limit/public", () => ({ limitStudioInvitations: async () => ({ allowed: true }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => structuredClone(actor) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => client() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let affected: string[];

function matches(row: Row, key: string, value: string) {
  if (key === "select") return true;
  if (key === "or" && value.startsWith("(event_type.neq.appointment_cancelled,")) return row.event_type !== "appointment_cancelled";
  if (value.startsWith("eq.")) return String(row[key]) === value.slice(3);
  if (value.startsWith("ilike.")) return String(row[key]).toLowerCase() === value.slice(6).toLowerCase();
  if (value.startsWith("lte.")) return String(row[key]) <= value.slice(4);
  if (value === "is.null") return row[key] == null;
  throw new Error(`Unhandled filter ${key}`);
}

// Each request owns a different Supabase client. Only the synthetic rows are shared.
function client() {
  return createClient("https://db.example.test", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      const table = pathname.split("/").at(-1)!;
      const rows = tables[table];
      if (!rows) throw new Error(`Unexpected table ${table}`);
      const body = init?.body && JSON.parse(String(init.body));
      if (init?.method === "POST" && table === "pending_invitations") {
        if (rows.some(row => row.email === body.email && row.studio_id === body.studio_id && row.status === "pending")) {
          return Response.json({ code: "23505" }, { status: 409 });
        }
        rows.push({ id: rows.length === 0 ? id : other, ...body });
        return new Response(null, { status: 201 });
      }
      const selected = rows.filter(row => Array.from(searchParams).every(([key, value]) => matches(row, key, value)));
      if (init?.method === "DELETE") {
        tables[table] = rows.filter(row => !selected.includes(row));
        affected.push(...selected.map(row => String(row.id)));
        return searchParams.has("select") ? Response.json(selected) : new Response(null, { status: 204 });
      }
      if (init?.method === "PATCH") {
        for (const row of selected) {
          affected.push(String(row.id));
          Object.assign(row, body);
        }
        if (!searchParams.has("select")) return new Response(null, { status: 204 });
      } else if (init?.method !== "GET") throw new Error(`Unexpected method ${init?.method}`);
      const fields = searchParams.get("select");
      return Response.json(!fields || fields === "*" ? selected : selected.map(row =>
        Object.fromEntries(fields.split(",").map(key => [key, row[key]]))));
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
  send.mockClear();
  tables = {};
  affected = [];
});
afterEach(() => { vi.useRealTimers(); });

type Save = (data: FormData) => Promise<{ ok: boolean } | void>;
const updates: Array<[Save, string, Row, Record<string, string>, Row]> = [
  [studio.updateStudioAction, "studios", {}, { name: "Updated" }, { name: "Updated" }],
  [studio.updateStudioDisplayPreferencesAction, "studios", {}, { birthday_reminder_color: "blue", time_format: "24h" }, { birthday_reminder_color: "blue", time_format_preference: "24h" }],
  [studio.setStudioEmailSettingsAction, "studios", {}, { send_confirmation_emails: "true" }, { send_confirmation_emails: true, send_2h_reminders: false }],
  [studio.setClientSelfServiceAction, "studios", {}, { client_cancellation_enabled: "false", client_reschedule_enabled: "true" }, { client_cancellation_enabled: false, client_reschedule_enabled: true }],
  [studio.updateStudioPolicyAction, "studios", {}, { cancellation_policy_text: "Change" }, { cancellation_policy_text: "Change", policy_version: "2026-09-15T00:00:00.000Z" }],
  [studio.updateStudioPostcareAction, "studios", {}, { postcare_aftercare_text: "After", postcare_delivery_mode: "auto_on_complete" }, { postcare_aftercare_text: "After", postcare_delivery_mode: "auto_on_complete" }],
  [setStudioSmsSettingsAction, "studios", {}, { send_confirmation_sms: "true", send_24h_sms_reminders: "false", send_2h_sms_reminders: "false" }, { send_confirmation_sms: true, send_24h_sms_reminders: false }],
  [updateStudioBookingPrefsAction, "studios", {}, { default_appointment_duration_minutes: "45" }, { default_appointment_duration_minutes: 45 }],
  [updateStudioFeeAmountsAction, "studios", {}, { late_cancel_dollars: "12.55", no_show_dollars: "30" }, { late_cancel_fee_cents: 1255, no_show_fee_cents: 3000 }],
  [services.updateServiceAction, "services", {}, { id, name: "Updated", default_duration_minutes: "45", price_dollars: "20" }, { name: "Updated", default_duration_minutes: 45, price_cents: 2000 }],
  [services.toggleServiceActiveAction, "services", { active: true }, { id, active: "false" }, { active: false }],
  [consent.setConsentTemplateStatusAction, "consent_form_templates", { status: "active", is_live: true }, { id, status: "archived" }, { status: "archived", is_live: false }],
  [consent.setConsentTemplateLiveAction, "consent_form_templates", { status: "active", is_live: false }, { id, is_live: "true" }, { is_live: true }],
  [consent.setConsentTemplateBookingRequirementAction, "consent_form_templates", {}, { id, booking_requirement: "before_booking" }, { booking_requirement: "before_booking" }],
  [records.updateSterileItemRecordAction, "record_keeping_sterile_items", {}, { record_id: id, date_purchased: "2026-09-15", item_description: "Updated" }, { item_description: "Updated" }],
  [records.updateDisinfectantRecordAction, "record_keeping_disinfectants", {}, { record_id: id, date_prepared: "2026-09-15", disinfectant_name: "Updated" }, { disinfectant_name: "Updated" }],
  [records.updateExposureIncidentRecordAction, "record_keeping_exposure_incidents", {}, { record_id: id, incident_date: "2026-09-15", exposed_person_full_name: "Test", action_taken: "Updated" }, { action_taken: "Updated" }],
  [team.revokeInvitationAction, "pending_invitations", { status: "pending" }, { id }, { status: "revoked" }],
  [tracking.saveTrackingProviderConfigAction, "studio_tracking_providers", { provider: "ga4" }, { provider: "ga4", browser_tag_id: "G-TEST" }, { browser_tag_id: "G-TEST" }],
  [tracking.clearTrackingTokenAction, "studio_tracking_providers", { provider: "ga4", enabled: true }, { provider: "ga4" }, { enabled: false, encrypted_server_token: null }],
];

it.each(updates.map(([action, table, initial, fields, expected]) => ({ name: action.name, action, table, initial, fields, expected })))("$name converges on one scoped change after overlapping and delayed submits", async ({ action, table, initial, fields, expected }) => {
  const row: Row = table === "studios" ? { id: studioId, ...initial } : { id, studio_id: studioId, ...initial };
  const sibling = { ...row, id: other, studio_id: other };
  tables[table] = [row, structuredClone(sibling)];
  const invoke = async () => {
    try {
      const result = await action(form(fields));
      if (action === updateStudioBookingPrefsAction) throw new Error("Missing redirect");
      if (action !== team.revokeInvitationAction) expect(result).toMatchObject({ ok: true });
    } catch (error) {
      if (action !== updateStudioBookingPrefsAction) throw error;
      expect(error).toEqual(new Error("/settings/booking?saved=1"));
    }
  };
  await replayPair(invoke);
  expect(row).toMatchObject(expected);
  const saved = structuredClone(row);
  vi.setSystemTime(Date.now() + 3_600_000);
  await invoke();
  expect(affected).toContain(row.id);
  if (action === team.revokeInvitationAction) expect(affected).toHaveLength(1);
  if (table === "services") saved.updated_at = new Date().toISOString();
  expect(tables[table]).toEqual([saved, sibling]);
  expect(send).not.toHaveBeenCalled();
});

it("invitePractitionerAction sends only the winning pending invitation, then permits a fresh invitation after revocation", async () => {
  tables = { pending_invitations: [], practitioners: [] };
  const invite = () => team.invitePractitionerAction(form({ email: "invite@example.test", role: "practitioner" }));
  const results = await replayPair(invite);
  expect(results.filter(r => r.ok)).toEqual([{ ok: true, emailed: true, email: "invite@example.test" }]);
  expect((await invite()).ok).toBe(false);
  expect(send).toHaveBeenCalledOnce();
  expect(tables.pending_invitations).toEqual([expect.objectContaining({ studio_id: studioId, invited_by: ownerId, status: "pending" })]);
  await team.revokeInvitationAction(form({ id }));
  expect(await invite()).toMatchObject({ ok: true, emailed: true });
  expect(tables.pending_invitations.map(row => row.status)).toEqual(["revoked", "pending"]);
  expect(send).toHaveBeenCalledTimes(2);
});

it.each([markNotificationReadAction, markAllNotificationsAsReadAction].map(action => ({ name: action.name, action })))("$name marks a notification once across retries", async ({ action }) => {
  const created_at = "2026-09-14T00:00:00.000Z";
  const row = { id, studio_id: studioId, created_at, read_at: null };
  const future = { ...row, id: other, created_at: "2026-09-16T00:00:00.000Z" };
  tables.practitioner_notifications = [row, structuredClone(future)];
  const invoke = () => action(action === markNotificationReadAction ? id : created_at);
  const results = await replayPair(invoke);
  expect(results.map(r => r.ok && r.updated).sort()).toEqual([0, 1]);
  vi.setSystemTime(Date.now() + 3_600_000);
  expect(await invoke()).toEqual({ ok: true, updated: 0 });
  expect(affected).toEqual([id]);
  expect(tables.practitioner_notifications).toEqual([{ ...row, read_at: "2026-09-15T00:00:00.000Z" }, future]);
});

it.each([
  ["setManualFeeEnabledAction", () => fees.setManualFeeEnabledAction({ feeType: "no_show", expectedEnabled: false, enabled: true }), { no_show_fee_enabled: true }],
  ["setManualFeeModeAction", () => fees.setManualFeeModeAction({ feeType: "no_show", expectedMode: "fixed", mode: "percent" }), { no_show_fee_mode: "percent" }],
  ["setManualFeePercentAction", () => fees.setManualFeePercentAction({ feeType: "no_show", expectedBp: null, percentText: "25" }), { no_show_fee_percent_bp: 2500 }],
  ["saveManualFeeRuleAction", () => fees.saveManualFeeRuleAction({ feeType: "no_show", expected: { enabled: false, mode: "fixed", cents: 1000, percentBp: null }, mode: "fixed", valueText: "20" }), { no_show_fee_cents: 2000 }],
] as const)("%s rejects stale revisions after the first fee change", async (_name, invoke, expected) => {
  const row = { id: studioId, no_show_fee_mode: "fixed", no_show_fee_enabled: false, no_show_fee_cents: 1000, no_show_fee_percent_bp: null };
  tables.studios = [row];
  expect((await replayPair(invoke)).filter(r => r.ok)).toHaveLength(1);
  expect(await invoke()).toMatchObject({ ok: false, error: expect.stringContaining("changed somewhere else") });
  expect(affected).toEqual([studioId]);
  expect(row).toMatchObject(expected);
});

it("[seed 6101] updateConsentTemplateAction bumps the version once even if the response is lost", async () => {
  const seed = 6101;
  const row = { id, studio_id: studioId, title: "Test", body: "Original", description: null, form_type: "general", version: seed };
  tables.consent_form_templates = [row];
  const save = () => consent.updateConsentTemplateAction(form({ id, title: "Test", body: "Revised", expected_version: String(seed) }));
  const pair = await replayPair(save);
  expect(pair.every(r => r.ok)).toBe(true);
  expect(row).toMatchObject({ version: seed + 1, body: "Revised" });
  vi.setSystemTime(Date.now() + 3_600_000);
  expect(await save()).toMatchObject({ ok: true });
  expect(row).toMatchObject({ version: seed + 1, body: "Revised" });
  expect(affected).toEqual([id]);
  expect(await consent.updateConsentTemplateAction(form({ id, title: "Test", body: "Newer", expected_version: String(seed + 1) }))).toMatchObject({ ok: true });
  expect(await save()).toMatchObject({ ok: false, error: expect.stringContaining("Someone just edited") });
  expect(row).toMatchObject({ version: seed + 2, body: "Newer" });
  expect(affected).toEqual([id, id]);
});

const updated_at = "2026-09-10T00:00:00.000Z";
it.each([
  ["deleteBlockoutAction", deleteBlockoutAction, "studio_blockouts"],
  ["deleteTimedBlockAction", deleteTimedBlockAction, "studio_timed_blocks"],
] as const)("%s removes only the target block", async (_name, action, table) => {
  const block = { id, studio_id: studioId, updated_at };
  const sibling = { ...block, id: other };
  tables[table] = [block, sibling];
  const remove = () => action(form({ id, expected_updated_at: updated_at }));
  const pair = await replayPair(remove);
  for (const result of [...pair, await remove()]) expect(result).toMatchObject({ ok: true });
  expect(tables[table]).toEqual([sibling]);
  expect(affected).toEqual([id]);
});

it("updateTimedBlockAction guards the original revision through retries", async () => {
  const block = { id, studio_id: studioId, category: "other", updated_at, practitioner_id: ownerId,
    starts_at: "2026-10-12T12:00:00Z", ends_at: "2026-10-12T13:00:00Z" };
  tables.studio_timed_blocks = [block];
  const edit = () => updateTimedBlockAction(form({ id, keep_time: "true", category: "meeting", expected_updated_at: updated_at }));
  expect((await replayPair(edit)).filter(r => r.ok)).toHaveLength(1);
  expect(await edit()).toMatchObject({ ok: false, stale: true });
  expect(block).toMatchObject({ category: "meeting", practitioner_id: ownerId, updated_at: "2026-09-15T00:00:00.000Z" });
  expect(affected).toEqual([id]);
});
