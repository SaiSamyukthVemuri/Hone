import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const INTAKE_ID = "11111111-1111-4111-8111-111111111111";
const CLIENT_ID = "22222222-2222-4222-8222-222222222222";
const STUDIO_ID = "33333333-3333-4333-8333-333333333333";
const TREATMENT_ID = "44444444-4444-4444-8444-444444444444";
const PHOTO_ID = "55555555-5555-4555-8555-555555555555";

const db: {
  client_intake_forms: Row[];
  clients: Row[];
  consent_form_templates: Row[];
  client_consent_signatures: Row[];
} = {
  client_intake_forms: [],
  clients: [],
  consent_form_templates: [],
  client_consent_signatures: [],
};

function makeBuilder(table: keyof typeof db) {
  const filters: Array<(r: Row) => boolean> = [];
  let op: "select" | "update" = "select";
  let patch: Row | null = null;

  function run() {
    const rows = db[table].filter((r) => filters.every((f) => f(r)));
    if (op === "update") {
      for (const r of rows) Object.assign(r, patch);
      return { data: rows.map((r) => ({ id: r.id })), error: null };
    }
    return { data: rows, error: null };
  }

  const builder: Record<string, unknown> = {
    select: () => builder,
    update: (p: Row) => {
      op = "update";
      patch = p;
      return builder;
    },
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);
      return builder;
    },
    is: (col: string, val: unknown) => {
      filters.push((r) => (r[col] ?? null) === val);
      return builder;
    },
    in: (col: string, vals: unknown[]) => {
      filters.push((r) => vals.includes(r[col]));
      return builder;
    },
    order: () => builder,
    maybeSingle: () => {
      const res = run();
      const rows = (res.data ?? []) as Row[];
      return Promise.resolve({ data: rows[0] ?? null, error: res.error });
    },
    then: (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) =>
      Promise.resolve(run()).then(onF, onR),
  };
  return builder;
}

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (t: keyof typeof db) => makeBuilder(t),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn !== "write_intake_revision") throw new Error("unexpected writer");
      const row = db.client_intake_forms.find((r) => r.id === args.p_intake_id && r.studio_id === args.p_studio_id && r.client_id === args.p_client_id && !r.deleted_at);
      if (!row) return { data: [{ outcome: "not_available", new_revision: null }], error: null };
      if (row.status !== "in_progress") return { data: [{ outcome: "terminal", new_revision: null }], error: null };
      if (String(row.revision) !== args.p_expected_revision) return { data: [{ outcome: "conflict", new_revision: null }], error: null };
      row.responses = args.p_responses; row.current_step = args.p_step; row.revision = Number(row.revision) + 1;
      if (args.p_operation === "submit") { row.status = "submitted"; row.submitted_at = new Date().toISOString(); }
      return { data: [{ outcome: args.p_operation === "submit" ? "submitted" : "saved", new_revision: String(row.revision) }], error: null };
    },
  }),
}));
vi.mock("@/lib/intake/tokens", () => ({
  verifyIntakeToken: (t: string) =>
    t === "good"
      ? { ok: true, intake_id: INTAKE_ID }
      : { ok: false, error: "malformed" },
}));
vi.mock("@/lib/rate-limit/public", () => ({
  limitTokenRoute: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "rate limited",
}));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({
  recordPractitionerNotification: vi.fn(),
}));

import { submitIntakeAction } from "@/app/intake/[token]/actions";
import { INTAKE_CONSENT_RESPONSES } from "@/lib/intake/consent-forms";
import { INTAKE_STEPS } from "@/lib/intake/questions";
import { buildConsentTemplateSnapshot } from "@/lib/consent/template-snapshot";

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

function treatmentTemplate(over: Partial<Row> = {}): Row {
  return {
    id: TREATMENT_ID,
    studio_id: STUDIO_ID,
    title: "Treatment Consent",
    description: null,
    body: "Studio treatment consent text.",
    form_type: "treatment_consent",
    version: 1,
    is_live: true,
    status: "active",
    created_at: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

function photoTemplate(over: Partial<Row> = {}): Row {
  return treatmentTemplate({
    id: PHOTO_ID,
    title: "Photo Consent",
    body: "Studio photo consent text.",
    form_type: "photo_consent",
    created_at: "2026-01-02T00:00:00.000Z",
    ...over,
  });
}

function hashOf(row: Row): string {
  return buildConsentTemplateSnapshot({
    title: row.title as string,
    body: row.body as string,
    version: row.version as number,
  }).templateHash;
}

function consentClaim(
  entries: Array<{ row: Row; response: "accepted" | "denied" }>,
): Record<string, unknown> {
  return {
    [INTAKE_CONSENT_RESPONSES.id]: {
      version: 1,
      forms: entries.map((e) => ({
        template_id: e.row.id,
        form_type: e.row.form_type,
        rendered_template_hash: hashOf(e.row),
        response: e.response,
      })),
    },
  };
}

function currentRow(): Row {
  return db.client_intake_forms.find((r) => r.id === INTAKE_ID)!;
}

async function submit(extra: Record<string, unknown> = {}) {
  return submitIntakeAction({
    token: "good", expectedRevision: String(currentRow().revision),
    responses: { ...completeAnswers(), ...extra },
  });
}

beforeEach(() => {
  db.client_intake_forms = [
    {
      id: INTAKE_ID,
      studio_id: STUDIO_ID,
      client_id: CLIENT_ID,
      status: "in_progress",
      revision: 0,
    questionnaire_snapshot: null,
      current_step: 5,
      responses: {},
      submitted_at: null,
      deleted_at: null,
    },
  ];
  db.clients = [{ id: CLIENT_ID, studio_id: STUDIO_ID, name: "Dana" }];
  db.consent_form_templates = [];
  db.client_consent_signatures = [];
});

describe("a stored photo answer survives the move to the portal", () => {
  const storedPhoto = {
    template_id: "photo-1",
    form_type: "photo_consent",
    template_version: 1,
    title_snapshot: "Photo Consent",
    body_snapshot: "Studio photo consent text.",
    template_hash: "hash-photo-v1",
    response: "denied",
    response_label_snapshot: "I do NOT consent to photographs.",
    responded_at: "2026-08-08T10:00:00.000Z",
  };

  function seedStoredPhoto() {
    currentRow().responses = {
      [INTAKE_CONSENT_RESPONSES.id]: { version: 1, forms: [storedPhoto] },
    };
  }

  it("SUBMIT preserves it byte-identically, alongside the new treatment answer", async () => {
    db.consent_form_templates = [treatmentTemplate(), photoTemplate()];
    seedStoredPhoto();
    const res = await submit(
      consentClaim([{ row: treatmentTemplate(), response: "accepted" }]),
    );
    expect(res.ok).toBe(true);
    const stored = (currentRow().responses as Record<string, unknown>)[
      INTAKE_CONSENT_RESPONSES.id
    ] as { forms: Array<Record<string, unknown>> };
    const photo = stored.forms.find((f) => f.form_type === "photo_consent");
    expect(photo).toEqual(storedPhoto);
    expect(
      stored.forms.some((f) => f.form_type === "treatment_consent"),
    ).toBe(true);
  });

  it("preserves it even when the studio has NO live intake forms left", async () => {
    db.consent_form_templates = [photoTemplate()];
    seedStoredPhoto();
    const res = await submit();
    expect(res.ok).toBe(true);
    const stored = (currentRow().responses as Record<string, unknown>)[
      INTAKE_CONSENT_RESPONSES.id
    ] as { forms: Array<Record<string, unknown>> };
    expect(stored.forms).toEqual([storedPhoto]);
  });

  it("writes NO photo record when the draft never had one", async () => {
    db.consent_form_templates = [treatmentTemplate(), photoTemplate()];
    const res = await submit(
      consentClaim([{ row: treatmentTemplate(), response: "accepted" }]),
    );
    expect(res.ok).toBe(true);
    const stored = (currentRow().responses as Record<string, unknown>)[
      INTAKE_CONSENT_RESPONSES.id
    ] as { forms: Array<Record<string, unknown>> };
    expect(stored.forms.some((f) => f.form_type === "photo_consent")).toBe(
      false,
    );
    expect(JSON.stringify(stored)).not.toContain("denied");
  });
});

describe("the server refuses a submit that skips live consent", () => {
  it("a missing treatment consent BLOCKS the submit and the row does not move", async () => {
    db.consent_form_templates = [treatmentTemplate()];
    const res = await submit();
    expect(res.ok).toBe(false);
    expect(currentRow().status).toBe("in_progress");
    expect(currentRow().submitted_at).toBeNull();
  });

  it("a treatment consent answered 'denied' also BLOCKS", async () => {
    db.consent_form_templates = [treatmentTemplate()];
    const res = await submit(
      consentClaim([{ row: treatmentTemplate(), response: "denied" }]),
    );
    expect(res.ok).toBe(false);
    expect(currentRow().status).toBe("in_progress");
  });

  it("an unanswered photo consent does NOT block (it is not an intake form)", async () => {
    db.consent_form_templates = [photoTemplate()];
    const res = await submit();
    expect(res.ok).toBe(true);
    expect(currentRow().status).toBe("submitted");
    expect(
      (currentRow().responses as Record<string, unknown>)[
        INTAKE_CONSENT_RESPONSES.id
      ],
    ).toBeUndefined();
  });

  it("a STALE rendered hash BLOCKS and stores no acknowledgement of the new text", async () => {
    db.consent_form_templates = [
      treatmentTemplate({ version: 2, body: "Revised text." }),
    ];
    const res = await submit(
      consentClaim([{ row: treatmentTemplate({ version: 1 }), response: "accepted" }]),
    );
    expect(res.ok).toBe(false);
    expect(currentRow().status).toBe("in_progress");
    expect(currentRow().responses).toEqual({});
  });

  it("no refusal leaks provider or template detail", async () => {
    db.consent_form_templates = [treatmentTemplate()];
    const res = await submit();
    if (res.ok) throw new Error("expected refusal");
    expect(res.error).not.toMatch(/consent_form_templates|studio_id|hash|sql/i);
  });
});

describe("the server accepts a complete submit", () => {
  it("treatment accepted submits and is recorded, with a live photo form present", async () => {
    db.consent_form_templates = [treatmentTemplate(), photoTemplate()];
    const res = await submit(
      consentClaim([{ row: treatmentTemplate(), response: "accepted" }]),
    );
    expect(res.ok).toBe(true);
    expect(currentRow().status).toBe("submitted");
    const stored = (currentRow().responses as Record<string, unknown>)[
      INTAKE_CONSENT_RESPONSES.id
    ] as { forms: Array<Record<string, unknown>> };
    expect(stored.forms).toHaveLength(1);
    const treatment = stored.forms[0];
    expect(treatment.form_type).toBe("treatment_consent");
    expect(treatment.body_snapshot).toBe("Studio treatment consent text.");
    expect(typeof treatment.responded_at).toBe("string");
  });

  it("a studio with NO live forms submits exactly as before", async () => {
    db.consent_form_templates = [];
    const res = await submit();
    expect(res.ok).toBe(true);
    expect(currentRow().status).toBe("submitted");
    expect(
      (currentRow().responses as Record<string, unknown>)[
        INTAKE_CONSENT_RESPONSES.id
      ],
    ).toBeUndefined();
  });

  it("a card_authorization form is not required to submit", async () => {
    db.consent_form_templates = [
      treatmentTemplate({ id: "card", form_type: "card_authorization" }),
    ];
    const res = await submit();
    expect(res.ok).toBe(true);
    expect(currentRow().status).toBe("submitted");
  });

  it("another studio's live form is not required to submit", async () => {
    db.consent_form_templates = [treatmentTemplate({ studio_id: "other" })];
    const res = await submit();
    expect(res.ok).toBe(true);
    expect(currentRow().status).toBe("submitted");
  });

  it("an already-submitted intake is never re-validated against new forms", async () => {
    currentRow().status = "submitted";
    db.consent_form_templates = [treatmentTemplate()];
    const res = await submit();
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("terminal");
    expect(
      (currentRow().responses as Record<string, unknown>)[
        INTAKE_CONSENT_RESPONSES.id
      ],
    ).toBeUndefined();
  });
});

function signature(row: Row, over: Partial<Row> = {}): Row {
  return {
    studio_id: STUDIO_ID,
    client_id: CLIENT_ID,
    template_id: row.id,
    template_hash: hashOf(row),
    template_version: row.version,
    response: "accepted",
    signed_at: "2026-07-01T09:00:00.000Z",
    signature_name: "Dana Reyes",
    ...over,
  };
}

describe("an existing CURRENT portal completion satisfies the submit", () => {
  it("portal treatment acceptance lets the intake submit with no consent answer", async () => {
    db.consent_form_templates = [treatmentTemplate()];
    db.client_consent_signatures = [signature(treatmentTemplate())];
    const res = await submit();
    expect(res.ok).toBe(true);
    expect(currentRow().status).toBe("submitted");
  });

  it("portal photo DENY lets the intake submit, and stays a denial", async () => {
    db.consent_form_templates = [photoTemplate()];
    db.client_consent_signatures = [
      signature(photoTemplate(), { response: "denied" }),
    ];
    const res = await submit();
    expect(res.ok).toBe(true);
    expect(currentRow().status).toBe("submitted");
    expect(db.client_consent_signatures).toHaveLength(1);
    expect(db.client_consent_signatures[0].response).toBe("denied");
  });

  it("a hollow consent record left by a draft save is cleared on submit", async () => {
    db.consent_form_templates = [treatmentTemplate()];
    db.client_consent_signatures = [signature(treatmentTemplate())];
    (currentRow().responses as Record<string, unknown>)[
      INTAKE_CONSENT_RESPONSES.id
    ] = { version: 1, forms: [] };
    const res = await submit();
    expect(res.ok).toBe(true);
    expect(
      (currentRow().responses as Record<string, unknown>)[
        INTAKE_CONSENT_RESPONSES.id
      ],
    ).toBeUndefined();
  });

  it("the portal signature is never copied into the intake record", async () => {
    db.consent_form_templates = [treatmentTemplate()];
    db.client_consent_signatures = [signature(treatmentTemplate())];
    await submit();
    expect(
      (currentRow().responses as Record<string, unknown>)[
        INTAKE_CONSENT_RESPONSES.id
      ],
    ).toBeUndefined();
    expect(db.client_consent_signatures).toHaveLength(1);
    expect(db.client_consent_signatures[0].signature_name).toBe("Dana Reyes");
  });

  it("an OLD portal version does NOT satisfy the current live template", async () => {
    const v1 = treatmentTemplate({ version: 1 });
    db.consent_form_templates = [
      treatmentTemplate({ version: 2, body: "Revised v2 text." }),
    ];
    db.client_consent_signatures = [signature(v1)];
    const res = await submit();
    expect(res.ok).toBe(false);
    expect(currentRow().status).toBe("in_progress");
  });

  it("another client's portal signature does not satisfy this intake", async () => {
    db.consent_form_templates = [treatmentTemplate()];
    db.client_consent_signatures = [
      signature(treatmentTemplate(), { client_id: "someone-else" }),
    ];
    const res = await submit();
    expect(res.ok).toBe(false);
    expect(currentRow().status).toBe("in_progress");
  });

  it("a portal treatment completion alone submits, recording nothing here", async () => {
    db.consent_form_templates = [treatmentTemplate(), photoTemplate()];
    db.client_consent_signatures = [signature(treatmentTemplate())];
    const res = await submit();
    expect(res.ok).toBe(true);
    expect(currentRow().status).toBe("submitted");
    expect(
      (currentRow().responses as Record<string, unknown>)[
        INTAKE_CONSENT_RESPONSES.id
      ],
    ).toBeUndefined();
  });
});
