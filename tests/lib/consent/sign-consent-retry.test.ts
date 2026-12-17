import { beforeEach, describe, expect, it } from "vitest";
import { recordConsentSignature } from "@/lib/consent/sign-consent-form";
import { buildConsentTemplateSnapshot } from "@/lib/consent/template-snapshot";

// D-1: a portal signature submitted twice (a re-tap after a lost response, or
// a retry after the server already saved it) must store ONE signature. The
// fake enforces the partial unique index the migration adds on
// (studio_id, client_id, submission_id), so these tests describe the code
// running against the migrated schema.

type Row = Record<string, unknown>;

const STUDIO_ID = "11111111-1111-4111-8111-111111111111";
const CLIENT_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_CLIENT_ID = "44444444-4444-4444-8444-444444444444";
const TEMPLATE_ID = "33333333-3333-4333-8333-333333333333";
const SUBMISSION = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const OTHER_SUBMISSION = "0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d";

const db: Record<"clients" | "consent_form_templates" | "client_consent_signatures", Row[]> = {
  clients: [],
  consent_form_templates: [],
  client_consent_signatures: [],
};

function makeBuilder(table: keyof typeof db) {
  const filters: Array<(r: Row) => boolean> = [];
  let inserted: Row | null = null;

  function run(): { data: Row[] | null; error: { code: string } | null } {
    if (inserted) {
      const p = inserted;
      if (
        table === "client_consent_signatures" &&
        p.submission_id != null &&
        db[table].some(
          (r) => r.studio_id === p.studio_id && r.client_id === p.client_id && r.submission_id === p.submission_id,
        )
      ) {
        return { data: null, error: { code: "23505" } };
      }
      const row = { id: `sig-${db[table].length + 1}`, submission_id: null, ...p };
      db[table].push(row);
      return { data: [row], error: null };
    }
    return { data: db[table].filter((r) => filters.every((f) => f(r))), error: null };
  }

  const builder: Record<string, unknown> = {
    select: () => builder,
    insert: (p: Row) => {
      inserted = p;
      return builder;
    },
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);
      return builder;
    },
    maybeSingle: () => {
      const res = run();
      return Promise.resolve({ data: res.data?.[0] ?? null, error: res.error });
    },
    single: () => {
      const res = run();
      return Promise.resolve({ data: res.data?.[0] ?? null, error: res.error });
    },
  };
  return builder;
}

const admin = {
  from: (t: string) => makeBuilder(t as keyof typeof db),
} as unknown as Parameters<typeof recordConsentSignature>[0]["admin"];

function seedTemplate(formType: string, version = 1) {
  db.consent_form_templates = [
    { id: TEMPLATE_ID, studio_id: STUDIO_ID, title: "Consent", body: `Body v${version}`, version, status: "active", is_live: true, form_type: formType },
  ];
}

function sign(over: { clientId?: string; submissionId?: string | null; response?: string | null } = {}) {
  const t = db.consent_form_templates[0];
  const hash = buildConsentTemplateSnapshot({ title: t.title as string, body: t.body as string, version: t.version as number }).templateHash;
  return recordConsentSignature({
    admin,
    identity: { studioId: STUDIO_ID, clientId: over.clientId ?? CLIENT_ID },
    ipHash: null,
    userAgentHash: null,
    interaction: {
      templateId: TEMPLATE_ID,
      typedName: "Synthetic Client",
      agreed: true,
      response: over.response ?? null,
      renderedTemplateHash: hash,
      renderedFormType: t.form_type as string,
      submissionId: over.submissionId === undefined ? SUBMISSION : over.submissionId,
    },
  } as Parameters<typeof recordConsentSignature>[0]);
}

const rows = () => db.client_consent_signatures;

beforeEach(() => {
  db.clients = [
    { id: CLIENT_ID, studio_id: STUDIO_ID, archived_at: null },
    { id: OTHER_CLIENT_ID, studio_id: STUDIO_ID, archived_at: null },
  ];
  db.client_consent_signatures = [];
  seedTemplate("treatment_consent");
});

describe("D-1: the same submission stores one signature", () => {
  it("a repeated submission returns the first signature and stores no second row", async () => {
    const first = await sign();
    const retry = await sign();
    expect(first.ok && retry.ok).toBe(true);
    expect(retry.ok === true && retry.signatureId).toBe(first.ok === true && first.signatureId);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].submission_id).toBe(SUBMISSION);
  });

  it("a repeated card authorization returns the same id, so the pointer refresh sees no new signature", async () => {
    seedTemplate("card_authorization");
    const first = await sign();
    const retry = await sign();
    expect(retry.ok === true && retry.signatureId).toBe(first.ok === true && first.signatureId);
    expect(retry.ok === true && retry.formType).toBe("card_authorization");
    expect(rows()).toHaveLength(1);
  });

  it("a reused submission id with a different photo response is refused, not reported as the earlier answer", async () => {
    seedTemplate("photo_consent");
    const granted = await sign({ response: "accepted" });
    expect(granted.ok).toBe(true);
    const denied = await sign({ response: "denied" });
    expect(denied.ok).toBe(false);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].response).toBe("accepted");
  });
});

describe("D-1: legitimate new signatures still land", () => {
  it("a renewal of the same template from a new form stores a new signature", async () => {
    await sign();
    const renewal = await sign({ submissionId: OTHER_SUBMISSION });
    expect(renewal.ok).toBe(true);
    expect(rows()).toHaveLength(2);
  });

  it("a new template version stores a new signature", async () => {
    await sign();
    seedTemplate("treatment_consent", 2);
    const v2 = await sign({ submissionId: OTHER_SUBMISSION });
    expect(v2.ok === true && v2.templateVersion).toBe(2);
    expect(rows()).toHaveLength(2);
  });

  it("a photo consent withdrawal from a new form stores the new answer", async () => {
    seedTemplate("photo_consent");
    await sign({ response: "accepted" });
    const withdrawn = await sign({ response: "denied", submissionId: OTHER_SUBMISSION });
    expect(withdrawn.ok).toBe(true);
    expect(rows().map((r) => r.response)).toEqual(["accepted", "denied"]);
  });

  it("the same submission id from another client is that client's own signature", async () => {
    await sign();
    const other = await sign({ clientId: OTHER_CLIENT_ID });
    expect(other.ok).toBe(true);
    expect(rows()).toHaveLength(2);
  });

  it("without a submission id the core behaves as before (each call stores a row)", async () => {
    await sign({ submissionId: null });
    await sign({ submissionId: null });
    expect(rows()).toHaveLength(2);
    expect(rows().every((r) => r.submission_id === null)).toBe(true);
  });

  it("a malformed submission id is ignored, never stored", async () => {
    await sign({ submissionId: "not-a-uuid" });
    expect(rows()).toHaveLength(1);
    expect(rows()[0].submission_id).toBeNull();
  });
});
