import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { POLICY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { ACCESS_AREAS, type AccessItemId, type AccessLevel, type RoleAccessByRole } from "@/lib/team/role-access";
import { draftScope } from "@/lib/note-drafts/scope";
import { notificationsViewer } from "@/lib/notifications/viewer";
import { defaultSoundPreferences } from "@/lib/sounds/preferences";
import { COMPOSER_FIELD_NAMES as INVITE } from "@/lib/waitlist/b4-invitation-draft";
import { DESK_GATES, GATE_RULES, itemForGate } from "@/tests/helpers/role-access-gates";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";
import { LIMITS, limitsProvedBy, type ProvedLimit } from "@/tests/helpers/role-access-limits";
import { IDS, STUDIO, navigation, refuseNetwork, session, signInAs, type SessionRole } from "@/tests/helpers/role-session";
import { censusPaths, decisionOf } from "./permission-census";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, unstable_noStore: () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, delete: () => {} }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", async (original) => ({ ...(await original<Record<string, unknown>>()), ...navigation }));
vi.mock("@/lib/supabase/server", async () => ({ createClient: (await import("@/tests/helpers/role-session")).serverClient }));
vi.mock("@/lib/supabase/admin-server", async () => ({ createAdminClient: (await import("@/tests/helpers/role-session")).adminClient }));
const bookedWith = vi.hoisted(() => [] as (string | undefined)[]);
vi.mock("@/lib/permissions/observe-permission", () => ({
  observePermission: (_db: unknown, _studio: string, _role: string, ask: { key: string; practitionerId?: string }) => void (ask.key === "appt.book" && bookedWith.push(ask.practitionerId)),
}));
vi.mock("@/lib/sms/studio-twilio", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  studioTwilioAccount: async () => ({ owner: "hone", accountSid: "AC" + "3".repeat(32) }),
}));
vi.mock("@/lib/dashboard/dismissals-gate", () => ({ dashboardDismissalsEnabled: () => true }));

// The preview an owner reads before inviting someone must say what Hone really does.
// Every signed-in page, action and route is opened here as an owner, a practitioner and a receptionist
// through the real identity code, with a database that records what was reached. What each person
// reached is then compared with what the preview tells the owner.
// tests/db/role-access-preview.db.test.ts makes the same comparison against the real database rules.

const ROOT = process.cwd();

type Reach = { reached: string[]; outcome: string };
type Gate = { id: string; decision: string | null; open: () => Promise<unknown> };

const PARAMS = { id: IDS.record, sessionId: IDS.record, clientId: IDS.record, attemptId: IDS.record, imageId: IDS.record, paymentId: IDS.record, depositId: IDS.record, source: "external", view: "x", case: "x" };

function form(fields: Record<string, string | string[]> = {}): FormData {
  const guess = (key: string) => (/mode|method/.test(key) ? "paid_cash" : /cents|amount/.test(key) ? "500" : /date|day/.test(key) ? "2030-01-01" : IDS.record);
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) for (const one of [value].flat()) data.append(key, one);
  const real = data.get.bind(data);
  data.get = (key: string) => real(key) ?? guess(key);
  return data;
}
const anyInput = () => new Proxy({}, { get: (_t, key) => (typeof key === "symbol" || key === "then" ? undefined : IDS.record) });

const inviteForm = () => form({ [INVITE.entryId]: IDS.record, [INVITE.serviceId]: IDS.record, [INVITE.windowDays]: "14", [INVITE.allowedDaysPreset]: "every" });

const OTHER_PRACTITIONER = "00000000-0000-4000-8000-0000000000b2";
function booking(extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries({ client_id: IDS.record, service_id: IDS.record, starts_at: "2030-01-01T15:00:00.000Z", practitioner_id: OTHER_PRACTITIONER, ...extra })) data.set(key, value);
  return data;
}

const move = (extra: Record<string, unknown> = {}) => ({ appointmentId: IDS.record, expectedStartsAt: "2030-01-01T15:00:00.000Z", expectedEndsAt: "2030-01-01T16:00:00.000Z", localDate: "2030-01-02", localTime: "15:00", mode: "available_slot", outsideAvailabilityConfirmed: false, ...extra });
const visitEdit = () => ({
  appointmentId: IDS.record, localDate: "2030-01-02", localTime: "15:00", durationMinutes: 60, serviceId: null, practitionerId: null, notesChanged: false, notes: null, outsideAvailabilityConfirmed: false,
  expected: { startsAt: "2030-01-01T15:00:00.000Z", endsAt: "2030-01-01T16:00:00.000Z", serviceId: null, practitionerId: null, notesFingerprint: "a".repeat(32) },
});
const timeBlock = (extra: Record<string, string> = {}) => form({ date: "2030-01-01", start_local: "09:00", end_local: "10:00", ...extra });
const clinicalNote = () => form({ kind: "consultation", areas: "", occurred_at: "" });
const NOTE_DRAFT = { clientId: IDS.record, kind: "budget", target: "current" };
const DRAFT_SCOPE = draftScope(IDS.practitioner, IDS.studio);

// Checks that read their input before they read the role need input that is good enough to get that far.
const INPUT: Record<string, () => unknown[][]> = {
  removePassFindingAction: () => [[{
    clientId: IDS.record, sessionId: IDS.record, blockId: IDS.record, entryId: IDS.record,
    expectedUpdatedAt: "2026-01-01T10:00:00Z", finding: "Custom: Synthetic finding",
  }]],
  saveCancellationFeeRulesAction: () => [[{ expectedRevision: 1, noticeHours: 48, noticeMode: "percent", noticeValue: 50, sameDayMode: "percent", sameDayValue: 100, policyHash: "a".repeat(64), policyReviewed: true }]],
  setCancellationFeeRulesEnabledAction: () => [[{ expectedRevision: 1, enabled: true }]],
  dismissAttentionAction: () => [["item", "token"]],
  restoreAttentionAction: () => [["item"]],
  bookAppointmentForClientAction: () => [[booking()]],
  revertAppointmentOutcomeAction: () => [[{ appointmentId: IDS.record, expectedStatus: "completed", reason: "Synthetic reason for the change" }]],
  loadMoveSlotsAction: () => [[{ appointmentId: IDS.record, localDate: "2030-01-02" }]],
  moveAppointmentAction: () => [[move()]],
  updateRecurringBreakRuleAction: () => [[form({ label: "Synthetic break", days_of_week: "1", start_local: "12:00", end_local: "12:30", active: "true" })]],
  saveCareProvidedAction: () => [[form({ session_id: IDS.record, client_id: IDS.record, request_id: IDS.record, seen: "[]", add: "[]", remove: "[]", add_labels: "[]" })]],
  createCalendarTimedBlockAction: () => [[timeBlock()]],
  setChartingViewAction: () => [["new"]],
  markAllNotificationsAsReadAction: () => [["2030-01-01T00:00:00Z"]],
  saveSoundPreferencesAction: () => [[notificationsViewer(IDS.studio, IDS.practitioner), defaultSoundPreferences()]],
  addClientPricingAction: () => [[form({ price: "85.50" })]],
  updateClientBudgetContextAction: () => [[form({ budget_level: "" })]],
  addClinicalNoteAction: () => [[clinicalNote()]],
  reviseClinicalNoteAction: () => [[clinicalNote()]],
  saveAssistedIntakeStepAction: () => [[{ intakeId: IDS.record, clientId: IDS.record, step: 1, responses: {}, expectedRevision: 0 }]],
  handOffAssistedIntakeAction: () => [[form({ expected_revision: "0" })]],
  saveNoteDraftAction: () => [[{ key: NOTE_DRAFT, fields: { budget_notes: "Synthetic" }, expectedRevision: 0, writer: IDS.record, scope: DRAFT_SCOPE, generation: IDS.record }]],
  discardNoteDraftAction: () => [[NOTE_DRAFT, DRAFT_SCOPE, IDS.record]],
  addElectrolysisEntryAction: () => [[form({ areas: '["Chin"]', observation_chips: "" })]],
  updateSessionPriceAction: () => [[form({ price_dollars: "85" })]],
  editSessionStartedAtAction: () => [[form({ new_started_at: "2020-01-01T15:00:00.000Z" })]],
  startSessionAction: () => [[form({ modality: "electrolysis" })]],
  createTreatmentPlanAction: () => [[form({ estimated_timeline_months_min: "", estimated_timeline_months_max: "" })]],
  upsertTreatmentGoalAction: () => [[form({ estimated_hours: "10" })]],
  setSterileItemUsedUpAction: () => [[IDS.record, true]],
  updateStudioBookingPrefsAction: () => [[form({ address: "1 Synthetic Street" })]],
  setConsentTemplateStatusAction: () => [[form({ status: "active" })]],
  setConsentTemplateLiveAction: () => [[form({ is_live: "false" })]],
  setConsentTemplateBookingRequirementAction: () => [[form({ booking_requirement: "after_booking" })]],
  invitePractitionerAction: () => [[form({ email: "invitee@harness.local", role: "receptionist" })]],
  setReceptionistActiveAction: () => [[form({ active: "false" })]],
  claimNextWaitlistEntriesAction: () => [[form({ count: "1" })]],
  sendOverInviteAction: () => [[null, form({ entryId: IDS.record, confirmed: "on", windowDays: "14", allowedWeekdays: "" })]],
  estimateWindowCapacityAction: () => [[{ serviceId: IDS.record, windowDays: 14, allowedWeekdays: null }]],
  searchDeskBookingClientsAction: () => [[{ studioId: IDS.studio, query: "synthetic" }]],
  findDeskOpeningsAction: () => [[{ studioId: IDS.studio, serviceId: IDS.record, practitionerIds: [IDS.practitioner], fromDate: "2030-01-01", toDate: "2030-01-02", earliest: "09:00", latestEnd: null }]],
  bookDeskOpeningAction: () => [[{ studioId: IDS.studio, clientId: IDS.record, serviceId: IDS.record, practitionerId: IDS.practitioner, start: "2030-01-01T15:00:00.000Z", end: "2030-01-01T16:00:00.000Z" }]],
  getDeskAppointmentContactAction: () => [[{ studioId: IDS.studio, appointmentId: IDS.record }]],
  inviteToBookAction: () => [[inviteForm()]],
  inviteToBookFormAction: () => [[inviteForm()]],
  retryFailedDeliveriesAction: () => [[null, form({ confirmRetry: "on" })]],
  readServiceBookAction: () => [[IDS.studio, "2030-01-01", "2030-01-31"]],
  readOutstandingAction: () => [[IDS.studio]],
  showProjectedRevenueAction: () => [[IDS.studio]],
  importHistoryAction: () => [[IDS.studio, "2020-01-01", "2020-01-31"]],
  retryUnknownDeliveriesAction: () => [[null, form({ confirmRetryUnknown: "on" })]],
  loadEditSlotsAction: () => [[{ appointmentId: IDS.record, localDate: "2030-01-02", durationMinutes: 60, practitionerId: IDS.practitioner }]],
  editAppointmentAction: () => [[visitEdit()]],
  emailRecordedPaymentReceipt: () => [[{ result: null }, form({ source: "settlement", [PAGE_STUDIO_PARAM]: IDS.studio })]],
  openOwnerBilling: () => [[IDS.studio]],
  updateBillingCard: () => [[IDS.studio]],
  payOutstandingInvoice: () => [[IDS.studio]],
  restartSubscription: () => [[IDS.studio]],
  loadOlderInvoices: () => [[IDS.studio, "in_synthetic"]],
  changeSubscription: () => [[IDS.studio, null, form({ target: "cancel", confirm: "cancel-at-period-end" })]],
  completeStaffWelcome: () => [["practitioner", IDS.practitioner]],
  submitSimulatedReviewAction: () => [["number", "complete"]],
  checkSimulatedAnswerAction: () => [[]],
  sendSimulatedTextAction: () => [[{ appointmentId: IDS.record, kind: "confirmation", carrier: "accepts" }]],
  sendTestNotificationAction: () => [["new_booking"]],
  simulateDeliveryAction: () => [["not-a-receipt", "delivered"]],
  simulateReplyAction: () => [[IDS.record, "STOP"]],
  simulateMissedReplyAction: () => [[IDS.record, "STOP"]],
  acceptNewOfferAction: () => [[IDS.studio, IDS.record, null, form({ consent: POLICY_PUBLISHED_ON })]],
};

// Some actions refuse everybody unless the build is set up for them, and two of these setups exclude each other.
const SETUPS: readonly (readonly [RegExp, Record<string, string>])[] = [
  [/settings\/sounds\/kappa-event-actions/, { KAPPA_OWNER_ACCEPTANCE: "true" }],
  [/text-messaging\/simulator-actions/, { KAPPA_OWNER_ACCEPTANCE: "true" }],
  [/text-messaging\/kappa-real-form-actions/, {
    KAPPA_OWNER_ACCEPTANCE: "true",
    KAPPA_FORM_ENABLED: "true",
    KAPPA_FORM_STUDIO_ID: IDS.studio,
    KAPPA_FORM_ACCOUNT_SID: "AC" + "2".repeat(32),
    KAPPA_FORM_AUTH_TOKEN: "a".repeat(32),
    KAPPA_FORM_PRIMARY_PROFILE_SID: "BU" + "3".repeat(32),
    KAPPA_FORM_NOTIFICATION_EMAIL: "forms@harness.local",
    KAPPA_FORM_CANADIAN_ACCOUNT_SID: "AC" + "1".repeat(32),
  }],
  [/text-messaging\/actions\.ts#refresh/, { TWILIO_HONE_ACCOUNT_SID: "AC" + "2".repeat(32), TWILIO_HONE_AUTH_TOKEN: "a".repeat(32), TWILIO_ACCOUNT_SID: "AC" + "1".repeat(32), TWILIO_AUTH_TOKEN: "synthetic" }],
];

async function withSetup<T>(id: string, run: () => Promise<T>): Promise<T> {
  const setup = SETUPS.find(([pattern]) => pattern.test(id))?.[1] ?? {};
  const before = Object.keys(setup).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, setup);
  try {
    return await run();
  } finally {
    for (const [key, value] of before) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

const QUERY: Record<string, string> = {
  "app/(app)/dashboard/prep-memory/route.ts#GET": "appointment_id=" + IDS.record,
  "app/api/calendar/change-fingerprint/route.ts#GET": "view=week&anchor=2030-01-01",
  "app/api/clients/[clientId]/images/[imageId]/signed-url/route.ts#GET": "variant=thumb",
};

function routeRequest(id: string, method: string): NextRequest {
  const url = `http://localhost:3000/x?${QUERY[id] ?? "ids=" + IDS.record}`;
  if (method !== "POST") return new NextRequest(url);
  return new NextRequest(url, { method, headers: { origin: "http://localhost:3000", "content-type": "application/x-www-form-urlencoded" }, body: "attempt=" + IDS.record });
}

function pages(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const file = `${dir}/${name}`;
    return statSync(join(ROOT, file)).isDirectory() ? pages(file) : name === "page.tsx" ? [file] : [];
  });
}

type Element = { type?: unknown; props?: { children?: unknown } & Record<string, unknown> };
async function render(node: unknown, depth = 0): Promise<string> {
  if (node == null || typeof node === "boolean" || depth > 12) return "";
  if (typeof node !== "object") return String(node);
  if (Array.isArray(node)) return (await Promise.all(node.map((child) => render(child, depth + 1)))).join(" ");
  const { type, props } = node as Element;
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") return render(await type(props), depth + 1);
  const name = typeof type === "function" ? type.name : typeof type === "string" ? type : "";
  return `<${name}>${await render(props?.children, depth + 1)}`;
}

const load = (file: string) => import(/* @vite-ignore */ join(ROOT, file)) as Promise<Record<string, (...args: unknown[]) => Promise<unknown>>>;

const PAGE_GATES: Gate[] = [...pages("app/(app)"), ...pages("app/(desk)"), ...pages("app/(desk-choose)")].map((file) => ({
  id: file,
  decision: null,
  open: async () => render(await (await load(file)).default({ params: Promise.resolve(PARAMS), searchParams: Promise.resolve({}) })),
}));

const CODE_GATES: Gate[] = censusPaths(ROOT)
  .map((entry) => ({ entry, decision: decisionOf(entry) }))
  .filter(({ decision }) => !decision.startsWith("not_staff"))
  .map(({ entry, decision }) => ({
    id: entry.id,
    decision,
    open: async () => {
      const target = (await load(entry.file))[entry.name];
      if (entry.kind === "route") return target(routeRequest(entry.id, entry.name), { params: Promise.resolve(PARAMS) });
      const attempts = INPUT[entry.name]?.() ?? [[form()], [anyInput()], [IDS.record, IDS.record, IDS.record, IDS.record], [null, form()]];
      const seen: string[] = [];
      for (const args of attempts) seen.push(await describeOutcome(() => target(...args)));
      return seen.join(" | ");
    },
  }));

const GATES = [...PAGE_GATES, ...CODE_GATES];
const STAFF_GATES = GATES.filter((gate) => !gate.id.startsWith("app/(desk"));
const FRONT_DESK_GATES = GATES.filter((gate) => gate.id.startsWith("app/(desk"));

async function describeOutcome(run: () => Promise<unknown>): Promise<string> {
  try {
    const value = await run();
    if (value instanceof Response) return `response ${value.status}`;
    return typeof value === "string" ? value : JSON.stringify(value) ?? "nothing";
  } catch (error) {
    return `stopped: ${(error as Error).message}`;
  }
}

// Off by default, and while they are off everybody gets the same answer before the role is read.
const SWITCHED_ON = { google_calendar_connection_enabled: true, onboarding_v2_enabled: true };

async function openAs(role: SessionRole, gate: Gate): Promise<Reach> {
  signInAs(role, { studio: SWITCHED_ON, answers: ANSWERS[gate.id] });
  const outcome = await withSetup(gate.id, () => describeOutcome(gate.open));
  return { reached: [...new Set(session.touched)], outcome };
}

// A saved break that covers the whole studio, so the refusal is about whose it is and not about finding it.
const STUDIO_BREAK = { studio_recurring_break_rules: [{ label: "Synthetic break", days_of_week: [1], start_local_time: "12:00", end_local_time: "12:30", practitioner_id: null }] };
const ANSWERS: Record<string, Record<string, unknown>> = {
  "app/(app)/settings/availability/actions.ts#updateRecurringBreakRuleAction": STUDIO_BREAK,
  "app/(app)/settings/availability/actions.ts#toggleRecurringBreakRuleActiveAction": STUDIO_BREAK,
};

// What a check reads on the server before it refuses a practitioner. None of it is sent back to them.
const READ_BEFORE_REFUSING: Record<string, string[]> = {
  // Whose break it is: a practitioner may change only their own, so the refusal needs to know.
  "app/(app)/settings/availability/actions.ts#updateRecurringBreakRuleAction": ["session:studio_recurring_break_rules"],
  "app/(app)/settings/availability/actions.ts#toggleRecurringBreakRuleActiveAction": ["session:studio_recurring_break_rules"],
  "app/(app)/settings/availability/actions.ts#deleteRecurringBreakRuleAction": ["session:studio_recurring_break_rules"],
  // Whether the studio takes new clients, which its public booking page says too.
  "app/(app)/settings/waitlist/invite-actions.ts#inviteToBookAction": ["admin:studios"],
  "app/(app)/settings/waitlist/invite-actions.ts#inviteToBookFormAction": ["admin:studios"],
  // Whether the visit has a bill. It answers "yes" for anyone but an owner, so the outcome is never changed.
  "app/(app)/calendar/appointment-repair-actions.ts#revertAppointmentOutcomeAction": ["session:visit_bills", "session:visit_external_payments", "admin:payment_charge_attempts"],
};

const REFUSED = /OwnerOnlyNotice|no-access|not found|owner can|studio owners/i;

const results = new Map<string, Record<SessionRole, Reach>>();
let preview: RoleAccessByRole;

function told(role: SessionRole, id: AccessItemId | "own"): AccessLevel {
  if (id === "own") return role === "receptionist" ? "no" : "yes";
  return preview[role].areas.flatMap((area) => area.items).find((item) => item.id === id)!.level;
}

beforeAll(async () => {
  vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", "http://localhost:3000");
  vi.stubEnv("WAITLIST_DECLINE_ANSWERS", "1");
  vi.stubEnv("HONE_STRIPE_DEPOSITS_ENABLED", "true");
  vi.stubEnv("HONE_REIMBURSEMENT_RECEIPT_ENABLED", "true");
  vi.stubEnv("HONE_NOTE_DRAFTS_STUDIO_IDS", IDS.studio);
  vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
  vi.stubEnv("HONE_CONSENT_REQUEST_EMAIL_ENABLED", "true");
  vi.stubEnv("HONE_STAFF_ONBOARDING_ENABLED", "true");
  refuseNetwork();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  signInAs("owner");
  const read = await (await import("@/lib/team/role-access-live")).readRoleAccess(STUDIO as never);
  if (!read) throw new Error("the preview could not be worked out");
  preview = read;
  for (const gate of GATES) {
    await load(gate.id.split("#")[0]!);
    results.set(gate.id, { owner: await openAs("owner", gate), practitioner: await openAs("practitioner", gate), receptionist: await openAs("receptionist", gate) });
  }
}, 420_000);

describe("the preview covers every way into the studio", () => {
  it("gives every signed-in page, action and route a line in the preview", () => {
    expect(GATES.length).toBeGreaterThan(300);
    expect(GATES.filter((gate) => itemForGate(gate.id) === null).map((gate) => gate.id)).toEqual([]);
  });

  it("has no line in the preview that nothing in Hone stands behind", () => {
    const backed = new Set(STAFF_GATES.map((gate) => itemForGate(gate.id)));
    expect(ACCESS_AREAS.flatMap((area) => area.items.map((item) => item.id)).filter((id) => !backed.has(id))).toEqual([]);
  });

  it("keeps no rule for a screen that is gone", () => {
    const ids = STAFF_GATES.map((gate) => gate.id);
    const used = new Set(ids.map((id) => GATE_RULES.findIndex(([pattern]) => pattern.test(id))));
    expect(GATE_RULES.filter((_, index) => !used.has(index)).map(([pattern]) => String(pattern))).toEqual([]);
    expect(Object.keys(DESK_GATES).sort()).toEqual(FRONT_DESK_GATES.map((gate) => gate.id).sort());
  });
});

// Entries where nobody gets past the first line in this test, so it cannot tell a receptionist from an owner there.
const STOPPED_FOR_EVERYONE: Record<string, string> = {
  "app/(app)/e2e-fault/[case]/page.tsx": "a page for browser tests that is switched off everywhere else",
};

describe("the check gets as far as asking who is signed in", () => {
  it.each(STAFF_GATES.map((gate) => gate.id))("%s", (id) => {
    const { owner, receptionist } = results.get(id)!;
    const sameForBoth = owner.reached.length === 0 && owner.outcome === receptionist.outcome;
    expect(sameForBoth, "an owner and a receptionist get the same answer: give this entry input that is good enough in INPUT or QUERY").toBe(id in STOPPED_FOR_EVERYONE);
  });
});

describe("what a receptionist is told matches what Hone lets them reach", () => {
  it.each(STAFF_GATES.map((gate) => gate.id))("reaches nothing at %s", (id) => {
    expect(results.get(id)!.receptionist.reached).toEqual([]);
  });
});

describe("what a practitioner is told matches what Hone lets them reach", () => {
  it.each(STAFF_GATES.map((gate) => [gate.id, gate] as const))("%s", (id, gate) => {
    const { owner, practitioner } = results.get(id)!;
    const refusedByCode = /^owner/.test(gate.decision ?? "");
    const reached = practitioner.reached.filter((what) => !READ_BEFORE_REFUSING[id]?.includes(what));
    const stoppedShort = reached.length === 0 && owner.reached.length > practitioner.reached.length;
    if (told("practitioner", itemForGate(id)!) === "no") {
      expect(reached, "the preview says no, but a practitioner reached data").toEqual([]);
      expect(stoppedShort || owner.outcome !== practitioner.outcome, "the preview says no, but nothing refuses a practitioner").toBe(true);
    } else {
      expect(refusedByCode || stoppedShort || (REFUSED.test(practitioner.outcome) && !REFUSED.test(owner.outcome)), "the preview says yes, but a practitioner is refused").toBe(false);
    }
  });
});

const DESK_ROW = {
  appointment_id: IDS.record, practitioner_id: IDS.practitioner, practitioner_display_name: "Synthetic Person", practitioner_color: "teal",
  starts_at: "2030-01-01T15:00:00.000Z", ends_at: "2030-01-01T16:00:00.000Z", status: "confirmed", duration_minutes: 60, studio_timezone: "UTC",
  service_name: "Synthetic service", display_name: "Synthetic Client",
};
const PRIVATE = { phone: "+14165550123", email: "client@harness.local", notes: "private-note", price_cents: 12345, date_of_birth: "1990-01-01" };
const showsPrivate = (value: unknown) => Object.values(PRIVATE).filter((secret) => JSON.stringify(value).includes(String(secret)));

function propsWith(node: unknown, key: string): Record<string, unknown> | null {
  if (node == null || typeof node !== "object") return null;
  if (Array.isArray(node)) return node.map((child) => propsWith(child, key)).find(Boolean) ?? null;
  const { props } = node as Element;
  return props && key in props ? props : propsWith(props?.children, key);
}

const book = async (role: SessionRole, extra?: Record<string, string>) => {
  signInAs(role);
  bookedWith.length = 0;
  const { bookAppointmentForClientAction } = await load("app/(app)/calendar/actions.ts");
  return { outcome: await describeOutcome(() => bookAppointmentForClientAction!(booking(extra))), practitioner: bookedWith[0], reached: session.touched };
};

const block = async (role: SessionRole, ownSchedules: boolean) => {
  signInAs(role, { studio: { practitioner_capacity_enabled: ownSchedules } });
  const { createCalendarTimedBlockAction } = await load("app/(app)/calendar/calendar-block-actions.ts");
  const outcome = await describeOutcome(() => createCalendarTimedBlockAction!(timeBlock({ block_scope: OTHER_PRACTITIONER })));
  return { outcome, saved: session.sent.filter(({ to }) => to === "studio_timed_blocks").map(({ value }) => (value as { practitioner_id?: string }).practitioner_id) };
};

const desk = async (file: string, action: string, answers: Record<string, unknown>) => {
  signInAs("receptionist", { answers });
  return (await load(`app/(desk)/desk/${file}`))[action]!(...(INPUT[action]!()[0]!)) as Promise<Record<string, unknown>>;
};

const SCREEN_CHECKS: Partial<Record<ProvedLimit, () => Promise<void>>> = {
  "calendar-see, receptionist": async () => {
    signInAs("receptionist", { answers: { "rpc.receptionist_calendar_v3": [{ ...DESK_ROW, ...PRIVATE }] } });
    const page = await (await load("app/(desk)/desk/page.tsx")).default!({ searchParams: Promise.resolve({}) });
    const rows = propsWith(page, "rows")!.rows as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]!).sort()).toEqual([
      "appointmentId", "clientName", "durationMinutes", "endsAt", "practitionerColor", "practitionerId", "practitionerName", "serviceName", "startsAt", "status", "studioTimezone",
    ]);
    expect(showsPrivate(rows)).toEqual([]);
  },
  "calendar-book, practitioner": async () => {
    expect((await book("practitioner")).practitioner).toBe(IDS.practitioner);
    expect((await book("owner")).practitioner).toBe(OTHER_PRACTITIONER);
  },
  "calendar-book, receptionist": async () => {
    const result = await desk("booking-actions.ts", "bookDeskOpeningAction", { "rpc.receptionist_book_opening": [{ result: "opening_unavailable" }] });
    expect(result).toEqual({ ok: false, error: "That opening is no longer available. Search for another time." });
    expect(session.sent.map(({ to }) => to).filter((to) => /book|create/.test(to))).toEqual(["rpc.receptionist_book_opening"]);
  },
  "calendar-change, receptionist": async () => {
    const reached = FRONT_DESK_GATES.flatMap((gate) => [gate.id, ...results.get(gate.id)!.receptionist.reached]);
    expect(reached.filter((what) => /move|cancel|complete|resched|no_show/i.test(what))).toEqual([]);
  },
  "calendar-block, practitioner": async () => {
    expect((await block("practitioner", true)).saved).toEqual([IDS.practitioner]);
    expect((await block("owner", true)).saved).toEqual([OTHER_PRACTITIONER]);
  },
  "clients-find, receptionist": async () => {
    const row = { client_id: IDS.record, display_name: "Synthetic Client", contact_hint: "•••@ha…cal · •••0123", ...PRIVATE };
    const result = await desk("booking-actions.ts", "searchDeskBookingClientsAction", { "rpc.receptionist_booking_clients_v3": [row] });
    expect(result).toEqual({ ok: true, clients: [{ id: IDS.record, displayName: "Synthetic Client", contactHint: "•••@ha…cal · •••0123" }] });
  },
  "clients-contact, receptionist": async () => {
    const one = { phone: PRIVATE.phone, email: PRIVATE.email };
    expect(await desk("contact-actions.ts", "getDeskAppointmentContactAction", { "rpc.receptionist_appointment_contact": [{ ...one, notes: PRIVATE.notes }] })).toEqual({ ok: true, ...one });
    expect(session.sent).toEqual([{ to: "rpc.receptionist_appointment_contact", value: { p_studio_id: IDS.studio, p_appointment_id: IDS.record } }]);
    expect(await desk("contact-actions.ts", "getDeskAppointmentContactAction", { "rpc.receptionist_appointment_contact": [one, one] })).toMatchObject({ ok: false });
  },
};

describe("the limits next to a line", () => {
  it("are each on the list of limits that a check proves, word for word", () => {
    const shown = ACCESS_AREAS.flatMap((area) => area.items as readonly { id: string; practitionerNote?: string; desk?: string; deskRefusal?: string }[]).flatMap((item) => [
      ...(item.practitionerNote ? [[`${item.id}, practitioner`, item.practitionerNote]] : []),
      ...[item.desk, item.deskRefusal].filter(Boolean).map((note) => [`${item.id}, receptionist`, note]),
    ]);
    expect(Object.fromEntries(shown)).toEqual(Object.fromEntries(Object.entries(LIMITS).map(([name, { says }]) => [name, says])));
    expect(Object.keys(SCREEN_CHECKS).sort()).toEqual(limitsProvedBy("screens"));
  });

  it.each(limitsProvedBy("screens").map((name) => [name, LIMITS[name].says] as const))("%s: %s", async (name) => {
    await SCREEN_CHECKS[name]!();
  });
});

describe("what only an owner can do on the calendar", () => {
  it("booking outside open hours", async () => {
    const refused = await book("practitioner", { allow_outside_availability: "true" });
    expect(refused.outcome).toMatch(/Only the studio owner/);
    expect(refused.reached).toEqual([]);
    expect((await book("owner", { allow_outside_availability: "true" })).reached).not.toEqual([]);
  });

  it("moving a visit outside open hours", async () => {
    const visit = { id: IDS.record, status: "confirmed", starts_at: "2030-01-01T15:00:00.000Z", client_id: IDS.record, duration_minutes: 60, practitioner_id: IDS.practitioner, service_id: null };
    const moveAs = async (role: SessionRole) => {
      signInAs(role, { answers: { appointments: [visit] } });
      const { moveAppointmentAction } = await load("app/(app)/calendar/move-appointment-actions.ts");
      return describeOutcome(() => moveAppointmentAction!(move({ mode: "custom_time", outsideAvailabilityConfirmed: true })));
    };
    expect(await moveAs("practitioner")).toMatch(/Only the studio owner/);
    expect(session.touched).not.toContain("admin:rpc.move_or_reassign_appointment");
    await moveAs("owner");
    expect(session.touched).toContain("admin:rpc.move_or_reassign_appointment");
  });

  it("blocking time at all, in a studio where practitioners do not have their own schedules", async () => {
    const { readRoleAccess } = await import("@/lib/team/role-access-live");
    for (const ownSchedules of [false, true]) {
      const shown = await readRoleAccess({ ...STUDIO, practitioner_capacity_enabled: ownSchedules } as never);
      const line = shown!.practitioner.areas.flatMap((area) => area.items).find((item) => item.id === "calendar-block")!;
      const { outcome, saved } = await block("practitioner", ownSchedules);
      expect(line.level).toBe(ownSchedules ? "some" : "no");
      expect(saved.length > 0).toBe(ownSchedules);
      if (!ownSchedules) expect(outcome).toMatch(/Only the studio owner can block time/);
    }
  });
});

describe("the sentence above the lines", () => {
  const levels = (role: SessionRole, ids: AccessItemId[]) => ids.map((id) => told(role, id));
  it("says what the lines say", () => {
    expect(preview.practitioner.summary).toBe("A practitioner sees every client and treatment record in the studio. They do not see money or studio settings.");
    expect(levels("practitioner", ["clients-find", "clients-contact", "clinical-chart"])).toEqual(["yes", "yes", "yes"]);
    expect(levels("practitioner", ["payments-take", "payments-history", "reports-see", "reports-download", "settings-studio"])).toEqual(["no", "no", "no", "no", "no"]);
    expect(preview.receptionist.summary).toBe("A receptionist only uses the front desk. They see the calendar, book visits, and look up contact details for a booked visit.");
    expect(preview.receptionist.areas.flatMap((area) => area.items).filter((item) => item.level !== "no").map((item) => item.id)).toEqual(["calendar-see", "calendar-book", "clients-find", "clients-contact"]);
  });
});

describe("what an owner is told", () => {
  it("is full access everywhere", () => {
    expect(preview.owner.areas.map((area) => area.level)).toEqual(ACCESS_AREAS.map(() => "yes"));
  });
});

describe("the front desk", () => {
  it.each(FRONT_DESK_GATES.map((gate) => gate.id))("refuses an owner and a practitioner, who have no front desk record: %s", (id) => {
    expect(results.get(id)!.owner.reached).toEqual([]);
    expect(results.get(id)!.practitioner.reached).toEqual([]);
  });

  it("reaches the studio only through the front desk's own commands, none of which moves, cancels or lists full contact details", () => {
    const reached = new Set(FRONT_DESK_GATES.flatMap((gate) => results.get(gate.id)!.receptionist.reached));
    expect([...reached].filter((what) => what.startsWith("session:rpc.")).sort()).toEqual([
      "session:rpc.receptionist_appointment_contact",
      "session:rpc.receptionist_book_opening",
      "session:rpc.receptionist_booking_clients_v3",
      "session:rpc.receptionist_booking_options",
      // Read on the server only, to warn that the chosen client already has a visit that day; the answer holds that client's visits alone.
      "session:rpc.receptionist_calendar_v2",
      "session:rpc.receptionist_calendar_v3",
      "session:rpc.receptionist_find_openings_v2",
      "session:rpc.receptionist_studio_timezone",
    ]);
    // The one read outside those commands is whether this studio needs a card before booking, which the desk is only told as yes or no.
    expect([...reached].filter((what) => !what.startsWith("session:rpc."))).toEqual(["admin:studios"]);
  });

  it("is where every line the receptionist preview allows is served from", () => {
    const allowed = preview.receptionist.areas.flatMap((area) => area.items).filter((item) => item.level !== "no").map((item) => item.id);
    const served = Object.values(DESK_GATES).filter((id) => id !== "own");
    expect([...new Set(served)].sort()).toEqual([...allowed].sort());
  });

  it("shows a receptionist nothing at all while it is switched off", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    for (const gate of FRONT_DESK_GATES) expect((await openAs("receptionist", gate)).reached, gate.id).toEqual([]);
    const { readRoleAccess } = await import("@/lib/team/role-access-live");
    expect((await readRoleAccess(STUDIO as never))!.receptionist.areas.map((area) => area.level)).toEqual(ACCESS_AREAS.map(() => "no"));
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
  });
});
