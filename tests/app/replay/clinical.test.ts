import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import * as pass from "@/app/(app)/clients/[id]/sessions/[sessionId]/actions";
import * as block from "@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions";
import * as chart from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-completion-actions";
import { linkChartToVisitAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/link-visit-actions";
import * as plan from "@/app/(app)/clients/[id]/treatment-plans-actions";
import * as photo from "@/app/(app)/clients/[id]/images/actions";

import { addClinicalNoteAction, reviseClinicalNoteAction } from "@/app/(app)/clients/[id]/clinical-notes-actions";
import { startSessionAction } from "@/app/(app)/clients/[id]/sessions/new/actions";
import { upsertTreatmentGoalAction } from "@/app/(app)/clients/[id]/treatment-time-actions";
import { updateClientPersonalNotesAction } from "@/app/(app)/clients/[id]/personal-notes-actions";
import { saveLegalIdentityAction } from "@/app/(app)/clients/[id]/legal-identity-actions";
import { editClientPinnedNoteAction, removeClientPinnedNoteAction } from "@/app/(app)/clients/[id]/pinned-notes-actions";
import { updateClientBudgetContextAction } from "@/app/(app)/clients/[id]/budget-context-actions";
import { saveNoteDraftAction, discardNoteDraftAction } from "@/app/(app)/clients/[id]/note-draft-actions";
import { getIntakeLinkAction, markIntakeReviewedAction, saveIntakeNotesAction } from "@/app/(app)/clients/[id]/intake/actions";
import { retireMachineAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";
import { commitWholeSessionCopyAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/whole-session-copy-actions";

const studioId = "10000000-0000-4000-8000-000000000001";
const actor = "10000000-0000-4000-8000-000000000002";
const clientId = "10000000-0000-4000-8000-000000000003";
const sessionId = "10000000-0000-4000-8000-000000000004";
const id = "10000000-0000-4000-8000-000000000005";
const planId = "10000000-0000-4000-8000-000000000006";
const reason = "Synthetic correction";
const session = { p_session_id: sessionId, p_client_id: clientId };
const image = { p_image_id: id, p_client_id: clientId };
const photoInput = { imageId: id, clientId };
const blockInput = { blockId: id, clientId, sessionId, reason };
vi.mock("@/lib/supabase/writing-identity", () => ({ resolveWritingIdentity: async () => ({
  ok: true, value: { studio: { id: studioId }, practitioner: { id: actor, active: true } },
}) }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/lib/note-drafts/enabled", () => ({ noteDraftsEnabledFor: () => true }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/intake/tokens", () => ({ generateIntakeToken: () => "synthetic" }));
vi.mock("@/lib/email/send-appointment", () => ({ sendIntakeUpdateRequestToClient: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));
vi.mock("@/lib/billing/appointment-card-guard", () => ({ checkChartCardMoney: async () => "clear" }));
vi.mock("@/lib/images/portrait-policy", () => ({ clientPortraitEnabled: () => true }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({
  studio: { id: studioId, timezone: "UTC" }, practitioner: { id: actor, role: "owner", active: true },
}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => client() }));

function form(fields: Record<string, string> = {}) {
  const fd = new FormData();
  for (const [k,v] of Object.entries({ session_id: sessionId, client_id: clientId, plan_id: planId, ...fields })) fd.set(k,v);
  return fd;
}

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let affected: string[];
let rpc: (command: string, args: Row) => Response;
beforeEach(() => {
  const base = { studio_id: studioId, client_id: clientId, deleted_at: null };
  tables = {
    clients: [{ id: clientId, studio_id: studioId }],
    client_pinned_notes: [{ ...base, id, text: "Draft", created_by_practitioner_id: actor }],
    client_legal_identities: [{ ...base, legal_given_name: "Test", legal_middle_name: null, legal_family_name: "Sample" }],
    client_personal_notes: [{ ...base, private_warnings: "Keep" }],
    client_intake_forms: [{ ...base, id, status: "in_progress", questionnaire_snapshot: null, intake_link_send_count: 0 }],
    treatment_goals: [],
    sessions: [{ ...base, id: sessionId }],
    treatment_plans: [{ ...base, id: planId, status: "active" }],
    treatment_plan_stages: [{ ...base, id, plan_id: planId }],
    treatment_images: [{ ...base, id }],
    electrolysis_entries: [],
    laser_entries: [],
    session_blocks: [],
  };
  affected = [];
  rpc = (name) => { throw new Error("Unexpected RPC " + name); };
});

// New PostgREST client per invocation, shared synthetic rows only. PostgreSQL
// locking and actual RPC effects belong to the separate disposable DB suite.
function client() {
  return createClient("https://db.example.test", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      const name = pathname.split("/").at(-1)!;
      const body = init?.body && JSON.parse(String(init.body));
      if (pathname.includes("/rpc/")) return rpc(name, body);
      if (init?.method === "POST" && searchParams.get("on_conflict") === "client_id") {
        expect(new Headers(init.headers).get("prefer")).toContain("resolution=merge-duplicates");
        const match = tables[name].find(r => r.client_id === body.client_id);
        if (match) Object.assign(match, body);
        else tables[name].push(body);
        return new Response(null, { status: 201 });
      }
      const rows = tables[name].filter(row => Array.from(searchParams).every(([k,v]) =>
        k === "select" || (v === "not.is.null" ? row[k] != null : v === "is.null" ? row[k] === null : v === "eq." + row[k])));
      if (init?.method === "PATCH" || init?.method === "DELETE") {
        affected.push(...rows.map(row => String(row.id)));
        if (init.method === "DELETE") tables[name] = tables[name].filter(row => !rows.includes(row));
        else for (const row of rows) Object.assign(row, body);
      } else if (init?.method !== "GET") throw new Error("Unexpected request");
      const single = new Headers(init.headers).get("accept")?.includes("vnd.pgrst.object");
      return Response.json(single ? rows[0] : rows);
    } },
  });
}

it.each([
  ["clinical-01", "create_laser_entry", "laser_entries", "p_equipment_params", pass.addLaserEntryAction],
  ["clinical-02", "add_electrolysis_pass", "electrolysis_entries", "p_block_defaults", pass.addElectrolysisEntryAction],
] as const)("%s %s recovers a lost reply and allows an intentional second entry", async (_, command, table, envelope, save) => {
  const receipts = new Map<string, { payload: string; entry: string }>();
  rpc = (name, args) => {
    expect(name).toBe(command);
    expect(args).toMatchObject(session);
    const key = (args[envelope] as Row | null)?._submission_id as string;
    const saved = receipts.get(key);
    const payload = JSON.stringify(args);
    if (saved && saved.payload !== payload) return Response.json({ code: "HN409" }, { status: 409 });
    const entry = saved?.entry ?? "entry-" + tables[table].length;
    if (!saved) {
      tables[table].push({ id: entry, session_id: sessionId, observation_chips: args.p_observation_chips });
      if (key) receipts.set(key, { payload, entry });
    }
    return Response.json(table === "laser_entries" ? entry : [{ entry_id: entry, block_id: id }]);
  };
  const submit = (key: string, area = "Chin") => save(form({
    submission_id: key, block_id: id, zone: area, areas: JSON.stringify([area]), observation_chips: "[]",
  }));
  const results = await replayPair(() => submit("first"));
  expect(results).toMatchObject([{ ok: true }, { ok: true }]);
  expect(tables[table]).toHaveLength(1);
  expect(await submit("first")).toEqual(results[0]);
  expect(await submit("first", "Cheek")).toMatchObject({ ok: false });
  expect(await submit("")).toMatchObject({ ok: false });
  expect(tables[table]).toHaveLength(1);
  expect(await submit("second")).toMatchObject({ ok: true });
  expect(tables[table]).toHaveLength(2);
  expect(receipts.size).toBe(2);
});

it.each([
  ["electrolysis_entries", pass.deleteElectrolysisEntryAction],
  ["laser_entries", pass.deleteLaserEntryAction],
] as const)("only one removal stamps %s", async (table, remove) => {
  tables[table].push({ id, session_id: sessionId, deleted_at: null });
  const result = await replayPair(() => remove(form({ id, reason })).catch((e: Error) => e.message));
  expect(result).toContain(undefined);
  expect(result).toContain("This pass has already been removed.");
  expect(affected).toEqual([id]);
  expect(tables[table]).toMatchObject([{ deleted_at: expect.any(String), deleted_by: actor, delete_reason: reason }]);
});

it("only one close records the practitioner and timestamp", async () => {
  const results = await replayPair(() => plan.closeTreatmentPlanAction(form()));
  expect(results.map(x => x.ok).sort()).toEqual([false, true]);
  expect(affected).toEqual([planId]);
  expect(tables.treatment_plans).toMatchObject([{ status: "closed", closed_by_practitioner_id: actor, closed_at: expect.any(String) }]);
});

it("identical notes, stage edits and stage removals converge", async () => {
  const notes = () => plan.updateTreatmentPlanNotesAction(form({ practitioner_notes: "Follow up", treatment_goal_minutes_override: "75" }));
  expect(await replayPair(notes)).toEqual([{ ok: true }, { ok: true }]);
  expect(tables.treatment_plans).toMatchObject([{ practitioner_notes: "Follow up", treatment_goal_minutes_override: 75 }]);
  const stage = { name: "Initial", how_often_unit: "weekly", visit_length_minutes: "45", stage_length_unit: "weeks", stage_length_value: "4" };
  expect(await replayPair(() => plan.updateTreatmentPlanStageAction(form({ stage_id: id, ...stage })))).toEqual([{ ok: true }, { ok: true }]);
  expect(tables.treatment_plan_stages).toMatchObject([{ ...stage, visit_length_minutes: 45, stage_length_value: 4 }]);
  affected = [];
  expect(await replayPair(() => plan.deleteTreatmentPlanStageAction(form({ stage_id: id })))).toEqual([{ ok: true }, { ok: true }]);
  expect(affected).toEqual([id]);
  expect(tables.treatment_plan_stages).toEqual([]);
});

const oldTime = "2024-01-01T10:00:00.000Z";
const newTime = "2024-01-01T10:15:00.000Z";
const started = { title: "", note: "", area: "", side: "", takenOn: "", kind: "" } as const;

type Command = {
  command: string;
  submit: () => Promise<{ ok: boolean }>;
  expected: Row;
  previous: unknown;
  change: string;
  guard: string;
};

// Model the optimistic guards in 0547 and the photo-details command. Both
// dispatches must carry the original precondition, even after a lost response.
const guarded: Command[] = [
  {
    command: "set_next_session_note",
    submit: () => pass.updateNextSessionNoteAction(form({ next_session_note: "Review", expected_next_session_note: "Initial" })),
    expected: { ...session, p_note: "Review", p_expected_note: "Initial" },
    previous: "Initial", change: "p_note", guard: "p_expected_note",
  }, {
    command: "set_session_performer",
    submit: () => pass.updateSessionPerformerAction(form({ performer_id: id, expected_performer_id: actor })),
    expected: { ...session, p_performer_id: id, p_expected_performer_id: actor },
    previous: actor, change: "p_performer_id", guard: "p_expected_performer_id",
  }, {
    command: "edit_session_started_at",
    submit: () => pass.editSessionStartedAtAction(form({ new_started_at: newTime, expected_started_at: oldTime })),
    expected: { ...session, p_started_at: newTime, p_expected_started_at: oldTime },
    previous: oldTime, change: "p_started_at", guard: "p_expected_started_at",
  }, {
    command: "set_session_treatment_plan",
    submit: () => plan.attachChartEntryToPlanAction(form()),
    expected: { ...session, p_plan_id: planId, p_expected_plan_id: null },
    previous: null, change: "p_plan_id", guard: "p_expected_plan_id",
  }, {
    command: "set_session_treatment_plan",
    submit: () => plan.detachChartEntryFromPlanAction(form({ expected_plan_id: planId })),
    expected: { ...session, p_plan_id: null, p_expected_plan_id: planId },
    previous: planId, change: "p_plan_id", guard: "p_expected_plan_id",
  }, {
    command: "set_treatment_image_note",
    submit: () => photo.updateTreatmentImageNoteAction({ ...photoInput, note: "Edited", expectedNote: "Draft" }),
    expected: { ...image, p_note: "Edited", p_expected_note: "Draft" },
    previous: "Draft", change: "p_note", guard: "p_expected_note",
  },
];
it.each(guarded)("$command compares $previous before writing", async ({ command, submit, expected, previous, guard, change }) => {
  let stored = previous;
  let mutations = 0;
  const calls: Row[] = [];
  rpc = (name, args) => {
    calls.push({ name, ...args });
    if (args[guard] !== stored) return Response.json({ code: "HN409" }, { status: 409 });
    stored = args[change];
    mutations++;
    return Response.json(id);
  };
  const result = await replayPair(submit);
  expect(result.map(r => r.ok).sort()).toEqual([false, true]);
  expect(calls).toEqual(Array(2).fill({ name: command, ...expected }));
  expect(mutations).toBe(1);
  expect(stored).toEqual(expected[change]);
});

it("a stale photo edit shows the committed details", async () => {
  const row = tables.treatment_images[0];
  let mutations = 0;
  rpc = (name, args) => {
    expect(name).toBe("set_treatment_image_details");
    expect(args).toMatchObject({ ...image, p_title: "First visit", p_expected: { title: null } });
    if (row.photo_title) return Response.json({ code: "HN409" }, { status: 409 });
    row.photo_title = args.p_title;
    mutations++;
    return Response.json(id);
  };
  const result = await replayPair(() => photo.updateTreatmentImageDetailsAction({
    ...photoInput, started, details: { ...started, title: "First visit" },
  }));
  expect(result).toContainEqual({ ok: true });
  expect(result).toContainEqual(expect.objectContaining({ code: "stale", latest: expect.objectContaining({ title: "First visit" }) }));
  expect(mutations).toBe(1);
  expect(row.photo_title).toBe("First visit");
});

it("repeat chart and photo commands reach the same target", async () => {
  const state: Row = {};
  const calls: Row[] = [];
  rpc = (name, args) => {
    calls.push({ name, ...args });
    switch (name) {
      case "link_chart_to_appointment": {
        const linked = Boolean(state.appointment);
        state.appointment = args.p_appointment_id;
        return Response.json(linked ? "already_linked" : "linked");
      }
      case "set_session_price": state.price = args.p_price_cents; break;
      case "set_treatment_image_capture_stage": state.stage = args.p_stage; break;
      case "set_client_portrait": state.portrait = args.p_image_id; break;
      case "complete_session_chart": state.completed ??= new Date().toISOString(); break;
      case "reopen_session_chart":
        if (!state.completed) return Response.json({ code: "23514" }, { status: 400 });
        state.completed = null;
        state.reason = args.p_reason;
        break;
      default: throw new Error(name);
    }
    return Response.json(id);
  };
  const ok = [{ ok: true }, { ok: true }];
  await replayPair(() => pass.updateSessionPriceAction(form({ price_dollars: "12.34" })));
  expect(await replayPair(() => linkChartToVisitAction(null, form({ appointment_id: id })))).toEqual(ok);
  expect(await replayPair(() => photo.setClientPortraitAction(photoInput))).toEqual(ok);
  expect(await replayPair(() => photo.setTreatmentImageCaptureStageAction({ ...photoInput, stage: "before" }))).toEqual(ok);
  expect(await replayPair(() => chart.completeSessionChartAction(form()))).toEqual(ok);
  expect(state.completed).toEqual(expect.any(String));
  const reopened = await replayPair(() => chart.reopenSessionChartAction(form({ reason })));
  expect(reopened.map(r => r.ok).sort()).toEqual([false, true]);
  expect(calls).toEqual([
    { name: "set_session_price", ...session, p_price_cents: 1234 },
    { name: "link_chart_to_appointment", p_session_id: sessionId, p_studio_id: studioId, p_appointment_id: id },
    { name: "set_client_portrait", ...image, p_expected_image_id: null },
    { name: "set_treatment_image_capture_stage", ...image, p_stage: "before" },
    { name: "complete_session_chart", p_session_id: sessionId },
    { name: "reopen_session_chart", p_session_id: sessionId, p_reason: reason },
  ].flatMap(c => [c,c]));
  expect(state).toEqual({ price: 1234, appointment: id, portrait: id, stage: "before", completed: null, reason });
});

it.each([
  ["archive_treatment_image", image, () => photo.archiveTreatmentImageAction(photoInput)],
  ["soft_delete_session_block", { ...session, p_block_id: id, p_reason: reason }, () => block.softDeleteSessionBlockAction(blockInput)],
  ["soft_delete_session_area", { p_session_id: sessionId, p_block_id: id, p_reason: reason }, () => block.removeSessionAreaAction(blockInput)],
  ["soft_delete_session", { ...session, p_reason: reason }, () => pass.softDeleteSessionAction(form({ delete_reason: reason })).catch((e: Error) => {
    if (e.message !== "/clients/" + clientId) throw e;
    return { ok: true };
  })],
] as const)("%s removes one live record", async (command, expected, submit) => {
  let removed = false;
  const calls: Row[] = [];
  rpc = (name, args) => {
    calls.push({ name, ...args });
    if (removed) return command === "archive_treatment_image" ? Response.json(null) : Response.json({ code: "23514" }, { status: 400 });
    removed = true;
    return Response.json(command === "soft_delete_session_area" ? [{ entries_removed: 1, images_removed: 0 }] : id);
  };
  const result = await replayPair<{ ok: boolean }>(submit);
  expect(result.map(r => r.ok).sort()).toEqual([false, true]);
  expect(calls).toEqual(Array(2).fill({ name: command, ...expected }));
  expect(removed).toBe(true);
});

it("clinical-03 a standalone block create uses a durable area creation claim", async () => {
  const keys = new Map<string, string>();
  rpc = (name, args) => {
    expect(name).toBe("create_block_with_initial_setup");
    expect(args).toMatchObject({ ...session, p_setup_groups: [], p_with_entry: false });
    const key = args.p_setup_idempotency_key as string;
    expect(key).not.toBe(id);
    if (!keys.has(key)) {
      const row = { id: "block-" + tables.session_blocks.length, ...args.p_block as Row };
      tables.session_blocks.push(row);
      if (key) keys.set(key, row.id);
      return Response.json({ block_id: row.id });
    }
    return Response.json({ block_id: keys.get(key) });
  };
  const draft = { sessionId, clientId, blockName: "Initial", submissionId: id };
  const result = await replayPair(() => block.createSessionBlockAction(draft));
  expect(result).toMatchObject([{ ok: true }, { ok: true }]);
  expect(tables.session_blocks).toMatchObject([{ block_name: "Initial" }]);
  expect(keys.size).toBe(1);
  expect(await block.createSessionBlockAction({ ...draft, submissionId: "" })).toMatchObject({ ok: false });
  expect(tables.session_blocks).toHaveLength(1);
});

it("retire machine preserves the original retirement", async () => {
  const retired = new Set<unknown>();
  const outcomes: boolean[] = [];
  rpc = (name, args) => {
    expect(name).toBe("retire_studio_machine");
    const fresh = !retired.has(args.p_machine_id);
    retired.add(args.p_machine_id);
    outcomes.push(fresh);
    return Response.json(fresh);
  };
  expect(await replayPair(() => retireMachineAction(id))).toEqual([{ ok: true }, { ok: true }]);
  expect(outcomes).toEqual([true, false]);
  expect([...retired]).toEqual([id]);
});

it("a session copy binds a replay to the same source, actor and target", async () => {
  const copies = new Map<string, string>();
  rpc = (name, args) => {
    expect(name).toBe("copy_session_setup");
    expect(args).toMatchObject({
      p_target_session_id: sessionId, p_practitioner_id: actor, p_studio_id: studioId,
      p_expected_source_session_id: planId, p_expected_source_fingerprint: "fingerprint",
    });
    const key = args.p_idempotency_key as string;
    expect(key).not.toBe(id);
    const saved = copies.get(key);
    if (saved && saved !== JSON.stringify(args.p_specs)) return Response.json({ code: "HN006" }, { status: 409 });
    copies.set(key, JSON.stringify(args.p_specs));
    return Response.json({ created_block_ids: [id], copied_block_count: 1, idempotent_replay: Boolean(saved) });
  };
  const submit = (area = "Chin") => commitWholeSessionCopyAction({
    clientId, sessionId, idempotencyKey: id, sourceSessionId: planId, sourceFingerprint: "fingerprint",
    drafts: [{ areas: [{ area, laterality: "left" }], customAreaDetail: null, setup: {
      mode: "thermo", apilusModality: "", energyLevel: "", probeKey: "", machineFrequency: "",
      thermolysisIntensityPercent: "", thermolysisDurationSeconds: "", galvanicMa: "", galvanicDurationSeconds: "",
      unitsOfLye: "", pulseCount: "", pulseDelay: "",
    } }],
  });
  const result = await replayPair(submit);
  expect(result).toEqual(expect.arrayContaining([false, true].map(idempotentReplay => ({
    ok: true, createdBlockIds: [id], copiedBlockCount: 1, idempotentReplay,
  }))));
  expect(await submit("Cheek")).toMatchObject({ ok: false });
  expect(copies.size).toBe(1);
  expect([...copies.values()][0]).toContain("Chin");
});

it("notes and treatment goals upsert by client without clearing omitted warnings", async () => {
  const ok = [{ ok: true }, { ok: true }];
  expect(await replayPair(() => updateClientPersonalNotesAction(form({ personal_notes: "Updated" })))).toEqual(ok);
  expect(tables.client_personal_notes).toMatchObject([{
    personal_notes: "Updated", private_warnings: "Keep", updated_by_practitioner_id: actor,
  }]);
  expect(await replayPair(() => upsertTreatmentGoalAction(form({ estimated_hours: "2.5" })))).toEqual(ok);
  expect(tables.treatment_goals).toMatchObject([{
    estimated_total_minutes: 150, status: "active", client_id: clientId, studio_id: studioId, created_by: actor,
  }]);
});

it("pinned note edit and removal both match exactly one row", async () => {
  const result = await replayPair(() => editClientPinnedNoteAction(form({ note_id: id, text: "Ready", original_text: "Draft" })));
  expect(result.map(r => r.ok).sort()).toEqual([false, true]);
  expect(tables.client_pinned_notes).toMatchObject([{ id, text: "Ready" }]);
  expect(affected).toEqual([id]);
  affected = [];
  expect(await replayPair(() => removeClientPinnedNoteAction(form({ note_id: id })))).toEqual([{ ok: true }, { ok: true }]);
  expect(affected).toEqual([id]);
  expect(tables.client_pinned_notes).toHaveLength(0);
});

it("an identity replay reports the committed name as current", async () => {
  const result = await replayPair(() => saveLegalIdentityAction(form({
    legal_baseline: JSON.stringify({ given: "Test", middle: null, family: "Sample" }),
    legal_given_name: "Example", legal_middle_name: "", legal_family_name: "Sample",
  })));
  const value = { given: "Example", middle: "", family: "Sample" };
  expect(result).toContainEqual({ ok: true, value });
  expect(result).toContainEqual(expect.objectContaining({ ok: false, current: value }));
  expect(tables.client_legal_identities).toMatchObject([{ legal_given_name: "Example", updated_by: actor }]);
  expect(affected).toHaveLength(1);
});

it("an intake link, submission review and notes converge without sending mail", async () => {
  const row = tables.client_intake_forms[0];
  const intake = () => form({ intake_id: id, practitioner_notes: "Checked" });
  const links = await replayPair(() => getIntakeLinkAction(intake()));
  expect(links).toEqual(Array(2).fill({ ok: true, intakeId: id, intakeUrl: "https://app.example.test/intake/synthetic", emailSent: false }));
  expect(row).toMatchObject({ intake_link_send_count: 1, intake_link_expires_at: expect.any(String) });
  Object.assign(row, { status: "submitted", submitted_at: oldTime });
  affected = [];
  const review = await replayPair(() => markIntakeReviewedAction(intake()));
  expect(review.map(r => r.ok).sort()).toEqual([false, true]);
  expect(affected).toEqual([id]);
  expect(row).toMatchObject({ status: "reviewed", reviewed_by: actor, practitioner_notes: "Checked" });
  const notes = () => saveIntakeNotesAction(form({ intake_id: id, practitioner_notes: "Updated" }));
  expect(await replayPair(notes)).toEqual([{ ok: true }, { ok: true }]);
  expect(row.practitioner_notes).toBe("Updated");
});

it("one draft generation can be saved, discarded and never revived by an old retry", async () => {
  const scope = actor + ":" + studioId;
  const key = { clientId, kind: "budget", target: "current" } as const;
  const fields = { budget_notes: "Synthetic" };
  let draft: Row | null = null;
  let revision = 0;
  let budget: Row | undefined;
  rpc = (name, args) => {
    expect(args.p_client_id).toBe(clientId);
    if (name === "upsert_client_budget_context") {
      expect(args.p_generation).toBe(planId);
      budget = args;
      return Response.json(null);
    }
    expect(args.p_generation).toBe(id);
    expect(args).toMatchObject({ p_target: key.target, p_kind: key.kind, p_studio_id: studioId });
    if (name === "discard_client_note_draft") {
      if (draft) revision++;
      draft = null;
      return Response.json(true);
    }
    expect(name).toBe("save_client_note_draft");
    expect(args).toMatchObject({ p_fields: fields, p_writer: planId, p_expected_revision: 0 });
    if (!revision) {
      draft = args.p_fields as Row;
      revision++;
    }
    return Response.json([{ status: draft ? "ok" : "cleared", revision, updated_at: oldTime }]);
  };
  const save = () => saveNoteDraftAction({ key, fields, scope, writer: planId, generation: id, expectedRevision: 0 });
  expect(await replayPair(save)).toEqual(Array(2).fill({ status: "ok", revision: 1, savedAt: oldTime }));
  expect(draft).toEqual(fields);
  expect(await replayPair(() => discardNoteDraftAction(key, scope, id))).toEqual([{ ok: true }, { ok: true }]);
  expect(await save()).toEqual({ status: "cleared", revision: 2 });
  expect(draft).toBeNull();
  const commit = () => updateClientBudgetContextAction(form({ ...fields, draft_generation: planId }));
  expect(await replayPair(commit)).toEqual([{ ok: true }, { ok: true }]);
  expect(budget).toEqual({ p_client_id: clientId, p_budget_notes: fields.budget_notes, p_budget_level: null, p_generation: planId });
});

it("a keyed area creation followed by two edits uses one block and checks its version", async () => {
  const keys = new Map<string, string>();
  let edits = 0;
  rpc = (name, args) => {
    expect(args).toMatchObject(session);
    if (name === "create_block_with_initial_setup_and_identity") {
      const key = args.p_setup_idempotency_key as string;
      expect(key).toBe(id);
      if (!keys.has(key)) {
        keys.set(key, planId);
        tables.session_blocks.push({
          id: planId, session_id: sessionId, studio_id: studioId, updated_at: oldTime, ...args.p_block as Row,
        });
      }
      return Response.json({ block_id: keys.get(key) });
    }
    expect(name).toBe("update_block_with_entry");
    expect(args.p_block_id).toBe(planId);
    const row = tables.session_blocks[0];
    if (row.updated_at !== args.p_expected_updated_at) {
      return Response.json({ code: "23514", message: "stale_block_version" }, { status: 400 });
    }
    edits++;
    Object.assign(row, args.p_block, { updated_at: newTime });
    return Response.json([{ block_id: planId }]);
  };
  const draft = { sessionId, clientId, primaryArea: "Chin", minutesPerformed: 10 };
  const created = await replayPair(() => block.createTreatmentAreaWithEntryAction({ ...draft, createKey: id }));
  expect(created).toMatchObject([{ ok: true }, { ok: true }]);
  expect(tables.session_blocks).toMatchObject([{ id: planId, primary_area: "Chin", minutes_performed: 10 }]);
  const updated = await replayPair(() => block.updateTreatmentAreaWithEntryAction({
    ...draft, blockId: planId, expectedUpdatedAt: oldTime, minutesPerformed: 15,
  }));
  expect(updated.map(r => r.ok).sort()).toEqual([false, true]);
  expect(tables.session_blocks).toMatchObject([{ id: planId, primary_area: "Chin", minutes_performed: 15 }]);
  expect(edits).toBe(1);
});

it("a start retry opens the one coalesced chart for this studio, client and modality", async () => {
  const starts: Row[] = [];
  tables.sessions = [];
  rpc = (name, args) => {
    starts.push({ name, ...args });
    const reused = tables.sessions.length > 0;
    if (!reused) tables.sessions.push({ id: sessionId, client_id: args.p_client_id });
    return Response.json([{ session_id: sessionId, reused }]);
  };
  const submit = () => startSessionAction(form({ modality: "laser" })).catch((e: Error) => e.message);
  expect(await replayPair(submit)).toEqual(Array(2).fill("/clients/" + clientId + "/sessions/" + sessionId));
  expect(starts).toEqual(Array(2).fill({
    name: "start_session", p_studio_id: studioId, p_client_id: clientId, p_modality: "laser",
    p_coalesce_minutes: 90, p_appointment_id: null,
  }));
  expect(tables.sessions).toEqual([{ id: sessionId, client_id: clientId }]);
});

it("clinical-04 an append-only note without an autosave generation recovers the first result", async () => {
  const notes: Row[] = [];
  tables.client_clinical_notes = notes;
  rpc = (name, args) => {
    expect(name).toBe("add_client_clinical_note");
    const key = args.p_submission_id;
    const saved = key ? notes.find(n => n.id === key) : undefined;
    if (saved) {
      if (saved.body !== args.p_body) return Response.json({ code: "HN409" }, { status: 409 });
      return Response.json(key);
    }
    const note = {
      id: key ?? "unkeyed-" + notes.length, client_id: args.p_client_id, practitioner_id: actor, studio_id: studioId,
      body: args.p_body, kind: args.p_kind, areas: args.p_areas, supersedes_note_id: args.p_supersedes_note_id,
    };
    notes.push(note);
    return Response.json(note.id);
  };
  const submit = (body = "Sample", key = "first") => addClinicalNoteAction(form({
    body, kind: "consultation", submission_id: key,
  }));
  const result = await replayPair(submit);
  expect(result).toMatchObject([{ ok: true }, { ok: true }]);
  expect(notes).toHaveLength(1);
  expect(await submit()).toEqual(result[0]);
  expect(await submit("Different")).toMatchObject({ ok: false });
  expect(await submit("Sample", "")).toMatchObject({ ok: false });
  expect(notes).toHaveLength(1);
  const revise = () => reviseClinicalNoteAction(form({
    body: "Corrected", kind: "consultation", supersedes_note_id: String(notes[0].id), submission_id: "first",
  }));
  const revisions = await replayPair(revise);
  expect(revisions).toMatchObject([{ ok: true }, { ok: true }]);
  expect(notes).toMatchObject([{ body: "Sample" }, { body: "Corrected", supersedes_note_id: notes[0].id }]);
  expect(await submit("Sample", "second")).toMatchObject({ ok: true });
  expect(notes).toHaveLength(3);
});
