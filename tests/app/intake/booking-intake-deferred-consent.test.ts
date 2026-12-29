import { replayPair } from "../../helpers/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const INTAKE_ID = "11111111-1111-4111-8111-111111111111";
const CLIENT_ID = "22222222-2222-4222-8222-222222222222";
const STUDIO_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_CLIENT_ID = "66666666-6666-4666-8666-666666666666";
const TREATMENT_ID = "44444444-4444-4444-8444-444444444444";

const db: Record<"client_intake_forms" | "clients" | "consent_form_templates" | "client_consent_signatures", Row[]> = {
  client_intake_forms: [],
  clients: [],
  consent_form_templates: [],
  client_consent_signatures: [],
};
const access = vi.hoisted(() => ({
  result: { ok: true, session: { kind: "first_visit", studioId: "", clientId: "", holdId: "hold" } } as
    | { ok: true; session: { kind: string; studioId: string; clientId: string; holdId: string | null } }
    | { ok: false; error: string },
}));

function makeBuilder(table: keyof typeof db) {
  const filters: Array<(r: Row) => boolean> = [];
  const run = () => ({ data: db[table].filter((r) => filters.every((f) => f(r))), error: null });
  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: (col: string, val: unknown) => (filters.push((r) => r[col] === val), builder),
    is: (col: string, val: unknown) => (filters.push((r) => (r[col] ?? null) === val), builder),
    in: (col: string, vals: unknown[]) => (filters.push((r) => vals.includes(r[col])), builder),
    order: () => builder,
    maybeSingle: () => Promise.resolve({ data: run().data[0] ?? null, error: null }),
    then: (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) => Promise.resolve(run()).then(onF, onR),
  };
  return builder;
}

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/booking/booking-access", () => ({ requireBookingAccessForAction: async () => access.result }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (t: keyof typeof db) => makeBuilder(t),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn !== "write_intake_revision") throw new Error("unexpected writer");
      const row = db.client_intake_forms.find((r) => r.id === args.p_intake_id && r.client_id === args.p_client_id);
      if (!row) return { data: [{ outcome: "not_available", new_revision: null }], error: null };
      if (row.status === "submitted") return { data: [{ outcome: "not_available", new_revision: null }], error: null };
      row.responses = args.p_responses;
      row.revision = Number(row.revision) + 1;
      if (args.p_operation === "submit") row.status = "submitted";
      return { data: [{ outcome: "submitted", new_revision: String(row.revision) }], error: null };
    },
  }),
}));
vi.mock("@/lib/intake/tokens", () => ({
  verifyIntakeToken: (t: string) => (t === "good" ? { ok: true, intake_id: INTAKE_ID } : { ok: false, error: "malformed" }),
}));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: async () => ({ allowed: true }), RATE_LIMIT_MESSAGE: "rate limited" }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotification: vi.fn() }));

import { submitBookingIntakeAction, submitIntakeAction } from "@/app/intake/[token]/actions";
import { getIntakeConsentFormsForRender } from "@/lib/intake/consent-gate";
import { INTAKE_STEPS } from "@/lib/intake/questions";

function completeAnswers(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const step of INTAKE_STEPS) {
    for (const q of step.questions) {
      if (!q.required || q.conditional) continue;
      if (q.type === "multi_select") out[q.key] = [q.options?.[0]?.value ?? "x"];
      else if (q.type === "checkbox") out[q.key] = true;
      else if (q.type === "single_select") out[q.key] = q.options?.[0]?.value ?? "x";
      else if (q.type === "yes_no") out[q.key] = "no";
      else if (q.type === "date") out[q.key] = "1990-01-01";
      else out[q.key] = "provided";
    }
  }
  return out;
}

function treatment(bookingRequirement: string | null): Row {
  return {
    id: TREATMENT_ID, studio_id: STUDIO_ID, title: "Treatment Consent", description: null,
    body: "Synthetic treatment consent text.", form_type: "treatment_consent", version: 1,
    is_live: true, status: "active", created_at: "2026-01-01T00:00:00.000Z", booking_requirement: bookingRequirement,
  };
}

const row = () => db.client_intake_forms[0]!;
const payload = () => ({ token: "good", expectedRevision: String(row().revision), responses: completeAnswers() });

beforeEach(() => {
  db.client_intake_forms = [{
    id: INTAKE_ID, studio_id: STUDIO_ID, client_id: CLIENT_ID, status: "in_progress", revision: 0,
    questionnaire_snapshot: null, current_step: 5, responses: {}, deleted_at: null,
  }];
  db.clients = [{ id: CLIENT_ID, studio_id: STUDIO_ID, name: "Synthetic Client" }];
  db.consent_form_templates = [];
  db.client_consent_signatures = [];
  access.result = { ok: true, session: { kind: "first_visit", studioId: STUDIO_ID, clientId: CLIENT_ID, holdId: "hold" } };
});

describe("intake finished inside booking honours each consent's booking requirement", () => {
  it.each(["after_booking", "not_requested"])("a %s treatment consent is not rendered or required before booking", async (requirement) => {
    db.consent_form_templates = [treatment(requirement)];
    expect(await getIntakeConsentFormsForRender(STUDIO_ID, CLIENT_ID, "booking")).toEqual([]);
    expect(await getIntakeConsentFormsForRender(STUDIO_ID, CLIENT_ID)).toHaveLength(1);
    expect(await submitBookingIntakeAction(payload())).toMatchObject({ ok: true });
    expect(row().status).toBe("submitted");
  });

  it("leaves a treatment consent required before booking to the review signature, not an intake click", async () => {
    db.consent_form_templates = [treatment(null)];
    expect(await getIntakeConsentFormsForRender(STUDIO_ID, CLIENT_ID, "booking")).toEqual([]);
    expect(await submitBookingIntakeAction(payload())).toMatchObject({ ok: true });
    expect(row().responses).not.toHaveProperty("intake_consent_responses");
  });

  it("the standalone intake link still requires every live treatment consent", async () => {
    db.consent_form_templates = [treatment("after_booking")];
    expect(await submitIntakeAction(payload())).toMatchObject({ ok: false });
    expect(row().status).toBe("in_progress");
  });

  it("refuses without a booking session", async () => {
    db.consent_form_templates = [treatment("after_booking")];
    access.result = { ok: false, error: "Your session has ended." };
    expect(await submitBookingIntakeAction(payload())).toEqual({ ok: false, error: "Your session has ended." });
    expect(row().status).toBe("in_progress");
  });

  it("refuses an intake that belongs to another client than the booking session", async () => {
    db.consent_form_templates = [treatment("after_booking")];
    access.result = { ok: true, session: { kind: "first_visit", studioId: STUDIO_ID, clientId: OTHER_CLIENT_ID, holdId: "hold" } };
    expect(await submitBookingIntakeAction(payload())).toMatchObject({ ok: false });
    expect(row().status).toBe("in_progress");
  });
});

it("[seed 7012] booking intake submitted twice reaches one terminal revision", async () => {
  const pair = await replayPair(() => submitBookingIntakeAction(payload()));
  expect(pair.some(result => result.ok)).toBe(true);
  expect(row()).toMatchObject({ status: "submitted", revision: 1 });
  expect(db.client_intake_forms).toHaveLength(1);
});
