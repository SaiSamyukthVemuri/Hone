import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  chooseConsentRequestLink,
  CONSENT_REQUEST_TEMPLATE_KEY,
  consentRequestDedupeKey,
  requestConsentSignatures,
  type ConsentRequestDeps,
} from "@/lib/consent/consent-request-email";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const T1 = "aaaaaaaa-0000-4000-8000-000000000001";
const T2 = "aaaaaaaa-0000-4000-8000-000000000002";
const T3 = "aaaaaaaa-0000-4000-8000-000000000003";
const CARD = "aaaaaaaa-0000-4000-8000-0000000000cc";
const INTAKE = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2031-03-01T12:00:00Z");

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

function makeAdmin(tables: Tables, failing: Set<string> = new Set(), missingStudioColumns: string[] = []) {
  const selects: Record<string, string[]> = {};
  const filters: Record<string, Array<[string, string, unknown]>> = {};
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  let claim: unknown = "claimed";
  function from(table: string) {
    let rows = [...(tables[table] ?? [])];
    const f = (filters[table] ??= []);
    let missing: string | undefined;
    const result = () => {
      if (failing.has(table)) return { data: null, error: { code: "XX000", message: "boom" } };
      if (missing) return { data: null, error: { code: "42703", message: `column studios.${missing} does not exist` } };
      return { data: rows, error: null };
    };
    const q = {
      select(c: string) {
        (selects[table] ??= []).push(c);
        if (table === "studios") missing = missingStudioColumns.find((m) => c.split(/,\s*/).includes(m));
        return q;
      },
      eq(c: string, v: unknown) { f.push(["eq", c, v]); rows = rows.filter((r) => r[c] === v); return q; },
      in(c: string, v: unknown[]) { f.push(["in", c, v]); rows = rows.filter((r) => v.includes(r[c])); return q; },
      is(c: string, v: null) { f.push(["is", c, v]); rows = rows.filter((r) => r[c] == null); return q; },
      gt(c: string, v: string) { f.push(["gt", c, v]); rows = rows.filter((r) => String(r[c]) > v); return q; },
      order(c: string, o: { ascending: boolean }) {
        rows = [...rows].sort((a, b) => (String(a[c]) < String(b[c]) ? -1 : 1) * (o.ascending ? 1 : -1));
        return q;
      },
      limit(n: number) { rows = rows.slice(0, n); return q; },
      maybeSingle() {
        const r = result();
        return Promise.resolve(r.error ? r : { data: rows[0] ?? null, error: null });
      },
      then<A, B>(ok: (v: { data: unknown; error: unknown }) => A, bad?: (e: unknown) => B) {
        return Promise.resolve(result()).then(ok, bad);
      },
    };
    return q;
  }
  const admin = {
    from,
    rpc(name: string, args: Record<string, unknown>) {
      rpcCalls.push({ name, args });
      if (name === "claim_client_email_send") return Promise.resolve({ data: claim, error: null });
      return Promise.resolve({ data: true, error: null });
    },
  };
  return { admin: admin as unknown as ConsentRequestDeps["admin"], selects, filters, rpcCalls, setClaim: (v: unknown) => { claim = v; } };
}

function baseTables(): Tables {
  return {
    studios: [{
      id: STUDIO, name: "Fern Studio", slug: "fern", timezone: "America/Toronto", owner_email: "owner@fern.example",
      postcare_contact_email: null, client_portal_enabled: true, client_cancellation_enabled: false,
      client_reschedule_enabled: false, studio_managed_appointments: false,
    }],
    clients: [{ id: CLIENT, studio_id: STUDIO, email: "client@example.test", archived_at: null }],
    consent_form_templates: [
      { id: T1, studio_id: STUDIO, title: "Treatment consent", form_type: "treatment_consent", version: 2, status: "active", is_live: true, body: "SECRET BODY" },
      { id: T2, studio_id: STUDIO, title: "Policy", form_type: "policy_acknowledgement", version: 1, status: "active", is_live: true, body: "SECRET BODY" },
      { id: T3, studio_id: STUDIO, title: "Retired form", form_type: "general", version: 1, status: "archived", is_live: true, body: "x" },
      { id: "draft", studio_id: STUDIO, title: "Draft form", form_type: "general", version: 1, status: "active", is_live: false, body: "x" },
    ],
    client_consent_signatures: [
      { studio_id: STUDIO, client_id: CLIENT, template_id: T1, template_version: 1, response: null, signed_at: "2030-01-01T00:00:00Z", signature_name: "Robin Sig" },
    ],
    client_intake_forms: [],
    appointments: [
      { id: "appt-1", studio_id: STUDIO, client_id: CLIENT, status: "confirmed", starts_at: "2031-03-04T20:45:00Z" },
    ],
  };
}

function deps(over: Partial<ConsentRequestDeps> & { tables?: Tables; failing?: Set<string>; missingStudioColumns?: string[] } = {}) {
  const fake = makeAdmin(over.tables ?? baseTables(), over.failing, over.missingStudioColumns);
  const sent: Array<{ to: string; subject: string; html: string; text: string }> = [];
  const stamped: string[] = [];
  const d: ConsentRequestDeps = {
    enabled: true,
    admin: fake.admin,
    appOrigin: "https://app.example.test",
    now: () => NOW,
    intakeUrl: (id) => `https://app.example.test/intake/tok_${id}`,
    stampIntake: async (id) => { stamped.push(id); },
    rateLimit: async () => ({ allowed: true }),
    send: async (m) => { sent.push(m); return { ok: true }; },
    ...over,
  };
  return { d, fake, sent, stamped };
}

const OWNER = { role: "owner", active: true };
const input = (actor = OWNER) => ({ studioId: STUDIO, clientId: CLIENT, actor });

describe("ask a client to sign their consent forms", () => {
  it("does nothing while the feature is off", async () => {
    const { d, fake, sent } = deps({ enabled: false });
    expect(await requestConsentSignatures(input(), d)).toEqual({ outcome: "not_enabled" });
    expect(Object.keys(fake.selects)).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("refuses a practitioner, a receptionist and an inactive owner, before reading anything", async () => {
    for (const actor of [{ role: "practitioner", active: true }, { role: "receptionist", active: true }, { role: "owner", active: false }]) {
      const { d, fake, sent } = deps();
      expect((await requestConsentSignatures(input(actor), d)).outcome).toBe("not_permitted");
      expect(Object.keys(fake.selects)).toEqual([]);
      expect(sent).toEqual([]);
    }
  });

  it("sends one portal email for never-signed forms when there is no open intake, leaving out a re-sign the portal cannot take", async () => {
    const { d, fake, sent, stamped } = deps();
    const r = await requestConsentSignatures(input(), d);
    expect(r).toEqual({ outcome: "sent", link: "portal", formCount: 1, leftOut: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("client@example.test");
    expect(sent[0].text).toContain("Policy");
    expect(sent[0].text).not.toContain("Treatment consent");
    expect(sent[0].text).not.toContain("Retired form");
    expect(sent[0].text).not.toContain("Draft form");
    expect(sent[0].text).toContain("https://app.example.test/portal/login?studio=fern");
    expect(fake.rpcCalls.map((c) => c.name)).toEqual(["claim_client_email_send", "record_client_email_result"]);
    expect(fake.rpcCalls[1].args).toMatchObject({ p_sent: true, p_template_key: CONSENT_REQUEST_TEMPLATE_KEY });
    expect(stamped).toEqual([]);
  });

  it("links the open intake when the client has one, and stamps that intake's link as emailed", async () => {
    const tables = baseTables();
    tables.client_intake_forms = [
      { id: "old", studio_id: STUDIO, client_id: CLIENT, status: "submitted", deleted_at: null, created_at: "2030-01-01T00:00:00Z" },
      { id: INTAKE, studio_id: STUDIO, client_id: CLIENT, status: "in_progress", deleted_at: null, created_at: "2031-02-01T00:00:00Z" },
    ];
    const { d, sent, stamped } = deps({ tables });
    expect(await requestConsentSignatures(input(), d)).toEqual({ outcome: "sent", link: "intake", formCount: 1, leftOut: 1 });
    expect(sent[0].text).toContain(`https://app.example.test/intake/tok_${INTAKE}`);
    expect(sent[0].text).toContain("Treatment consent (updated since you signed)");
    expect(sent[0].text).not.toContain("Policy");
    expect(sent[0].text).not.toContain("/portal/login");
    expect(stamped).toEqual([INTAKE]);
  });

  it("still reports the email as sent when stamping the intake link fails", async () => {
    const tables = baseTables();
    tables.client_intake_forms = [{ id: INTAKE, studio_id: STUDIO, client_id: CLIENT, status: "in_progress", deleted_at: null, created_at: "2031-02-01T00:00:00Z" }];
    const { d } = deps({ tables, stampIntake: async () => { throw new Error("stamp failed"); } });
    expect(await requestConsentSignatures(input(), d)).toMatchObject({ outcome: "sent", link: "intake" });
  });

  it("does not link a submitted intake; it falls back to the portal", async () => {
    const tables = baseTables();
    tables.client_intake_forms = [{ id: INTAKE, studio_id: STUDIO, client_id: CLIENT, status: "submitted", deleted_at: null, created_at: "2031-02-01T00:00:00Z" }];
    const { d, sent } = deps({ tables });
    expect(await requestConsentSignatures(input(), d)).toMatchObject({ outcome: "sent", link: "portal" });
    expect(sent[0].text).not.toContain("/intake/");
  });

  it("sends nothing and claims nothing when there is no open intake and the portal is off", async () => {
    const tables = baseTables();
    tables.studios[0].client_portal_enabled = false;
    const { d, fake, sent } = deps({ tables });
    expect((await requestConsentSignatures(input(), d)).outcome).toBe("no_link");
    expect(fake.rpcCalls).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("refuses when the only form left is a re-sign and there is no intake to take it", async () => {
    const tables = baseTables();
    tables.client_consent_signatures.push({ studio_id: STUDIO, client_id: CLIENT, template_id: T2, template_version: 1, response: null, signed_at: "2031-01-01T00:00:00Z" });
    const { d, fake, sent } = deps({ tables });
    expect((await requestConsentSignatures(input(), d)).outcome).toBe("not_signable");
    expect(fake.rpcCalls).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("refuses when every form is signed at its current version, without claiming", async () => {
    const tables = baseTables();
    tables.client_consent_signatures = [
      { studio_id: STUDIO, client_id: CLIENT, template_id: T1, template_version: 2, response: null, signed_at: "2031-01-01T00:00:00Z" },
      { studio_id: STUDIO, client_id: CLIENT, template_id: T2, template_version: 1, response: null, signed_at: "2031-01-01T00:00:00Z" },
    ];
    const { d, fake, sent } = deps({ tables });
    expect((await requestConsentSignatures(input(), d)).outcome).toBe("nothing_to_sign");
    expect(fake.rpcCalls).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("keeps card authorization out, even if a read returned it", async () => {
    const tables = baseTables();
    tables.consent_form_templates = [{ id: CARD, studio_id: STUDIO, title: "Card authorization", form_type: "card_authorization", version: 1, status: "active", is_live: true }];
    tables.client_consent_signatures = [];
    const fake = makeAdmin(tables);
    const origIn = fake.admin.from;
    fake.admin.from = (t: string) => {
      const q = origIn(t);
      if (t === "consent_form_templates") q.in = () => q;
      return q;
    };
    const { d, sent } = deps({ tables, admin: fake.admin });
    expect((await requestConsentSignatures(input(), d)).outcome).toBe("nothing_to_sign");
    expect(sent).toEqual([]);
  });

  it("asks the database for active, non-card forms only", async () => {
    const { d, fake } = deps();
    await requestConsentSignatures(input(), d);
    const f = fake.filters.consent_form_templates;
    expect(f).toContainEqual(["eq", "studio_id", STUDIO]);
    expect(f).toContainEqual(["eq", "status", "active"]);
    expect(f).toContainEqual(["eq", "is_live", true]);
    const inForm = f.find(([op, c]) => op === "in" && c === "form_type");
    expect(inForm?.[2]).not.toContain("card_authorization");
    expect(fake.selects.consent_form_templates.join(",")).not.toMatch(/body/);
    expect(fake.selects.client_consent_signatures.join(",")).not.toMatch(/body|signature_name/);
  });

  it("fails closed when the forms or the signatures cannot be read", async () => {
    for (const table of ["consent_form_templates", "client_consent_signatures", "client_intake_forms", "studios", "clients"]) {
      const { d, fake, sent } = deps({ failing: new Set([table]) });
      expect((await requestConsentSignatures(input(), d)).outcome, table).toBe("read_failed");
      expect(fake.rpcCalls, table).toEqual([]);
      expect(sent, table).toEqual([]);
    }
  });

  it("reads the studio without a self-service switch column the database does not have yet", async () => {
    const { d, fake, sent } = deps({ missingStudioColumns: ["client_portal_enabled", "studio_managed_appointments"] });
    expect((await requestConsentSignatures(input(), d)).outcome).toBe("sent");
    expect(fake.selects.studios).toHaveLength(2);
    expect(fake.selects.studios[1]).not.toMatch(/client_portal_enabled|studio_managed_appointments/);
    expect(sent).toHaveLength(1);
  });

  it("asks for the self-service switches when the database has them", async () => {
    const { d, fake } = deps();
    await requestConsentSignatures(input(), d);
    expect(fake.selects.studios).toHaveLength(1);
    expect(fake.selects.studios[0]).toMatch(/client_portal_enabled/);
    expect(fake.selects.studios[0]).toMatch(/studio_managed_appointments/);
  });

  it("refuses an archived client, or one with no email, without claiming", async () => {
    const archived = baseTables();
    archived.clients[0].archived_at = "2031-01-01T00:00:00Z";
    const a = deps({ tables: archived });
    expect((await requestConsentSignatures(input(), a.d)).outcome).toBe("client_archived");
    expect(a.fake.rpcCalls).toEqual([]);
    const noEmail = baseTables();
    noEmail.clients[0].email = "  ";
    const b = deps({ tables: noEmail });
    expect((await requestConsentSignatures(input(), b.d)).outcome).toBe("no_email");
    expect(b.fake.rpcCalls).toEqual([]);
  });

  it("refuses a client from another studio", async () => {
    const tables = baseTables();
    tables.clients[0].studio_id = "99999999-9999-4999-8999-999999999999";
    const { d, fake } = deps({ tables });
    expect((await requestConsentSignatures(input(), d)).outcome).toBe("client_not_found");
    expect(fake.rpcCalls).toEqual([]);
  });

  it("stops at the rate limit without claiming", async () => {
    const { d, fake, sent } = deps({ rateLimit: async () => ({ allowed: false }) });
    expect((await requestConsentSignatures(input(), d)).outcome).toBe("rate_limited");
    expect(fake.rpcCalls).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("does not send the same set twice", async () => {
    const { d, fake, sent } = deps();
    fake.setClaim("duplicate");
    expect((await requestConsentSignatures(input(), d)).outcome).toBe("duplicate");
    expect(sent).toEqual([]);
    expect(fake.rpcCalls.map((c) => c.name)).toEqual(["claim_client_email_send"]);
  });

  it("records a failed send as failed", async () => {
    const { d, fake } = deps({ send: async () => ({ ok: false }) });
    expect((await requestConsentSignatures(input(), d)).outcome).toBe("send_failed");
    expect(fake.rpcCalls[1].args).toMatchObject({ p_sent: false });
  });

  it("claims with the consent request key for exactly the forms the email lists", async () => {
    const { d, fake } = deps();
    await requestConsentSignatures(input(), d);
    expect(fake.rpcCalls[0].args).toEqual({
      p_studio_id: STUDIO,
      p_template_key: "consent_request",
      p_dedupe_key: consentRequestDedupeKey(CLIENT, [{ id: T2, version: 1 }]),
      p_suppress_key: null,
      p_suppress_seconds: null,
    });
  });

  it("names the next visit's date when there is one", async () => {
    const { d, sent } = deps();
    await requestConsentSignatures(input(), d);
    expect(sent[0].text).toContain("Tuesday, March 4");
  });
});

describe("which link the email carries, and which forms it lists", () => {
  const f = (id: string, formType: string, updated: boolean) => ({ id, title: id, version: 1, formType, updated });
  const treatmentNew = f("t", "treatment_consent", false);
  const treatmentOld = f("t2", "treatment_consent", true);
  const policyNew = f("p", "policy_acknowledgement", false);
  const policyOld = f("p2", "policy_acknowledgement", true);

  it("has no link with neither an open intake nor the portal", () => {
    expect(chooseConsentRequestLink([treatmentNew], { intake: false, portal: false })).toBe("no_link");
  });
  it("prefers the intake when it presents every form", () => {
    expect(chooseConsentRequestLink([treatmentNew, treatmentOld], { intake: true, portal: true })).toEqual({ link: "intake", forms: [treatmentNew, treatmentOld] });
  });
  it("uses the portal when it presents more of the forms than the intake", () => {
    expect(chooseConsentRequestLink([treatmentNew, policyNew], { intake: true, portal: true })).toEqual({ link: "portal", forms: [treatmentNew, policyNew] });
  });
  it("never sends a re-sign to the portal", () => {
    expect(chooseConsentRequestLink([policyOld], { intake: false, portal: true })).toBe("not_signable");
    expect(chooseConsentRequestLink([policyOld], { intake: true, portal: true })).toBe("not_signable");
  });
  it("sends a treatment re-sign to the intake only", () => {
    expect(chooseConsentRequestLink([treatmentOld], { intake: false, portal: true })).toBe("not_signable");
    expect(chooseConsentRequestLink([treatmentOld], { intake: true, portal: false })).toEqual({ link: "intake", forms: [treatmentOld] });
  });
});

describe("consent request dedupe key", () => {
  const forms = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `aaaaaaaa-0000-4000-8000-00000000000${i}`, version: 12 }));

  it("is consent_request:<client>:<hash of the sorted template@version list>", () => {
    const list = [{ id: T2, version: 1 }, { id: T1, version: 2 }];
    const digest = createHash("sha256").update(`${T1}@2,${T2}@1`, "utf8").digest("hex");
    expect(consentRequestDedupeKey(CLIENT, list)).toBe(`consent_request:${CLIENT}:${digest}`);
  });

  it("does not depend on order, and changes when a version changes", () => {
    const a = consentRequestDedupeKey(CLIENT, [{ id: T1, version: 2 }, { id: T2, version: 1 }]);
    expect(consentRequestDedupeKey(CLIENT, [{ id: T2, version: 1 }, { id: T1, version: 2 }])).toBe(a);
    expect(consentRequestDedupeKey(CLIENT, [{ id: T1, version: 3 }, { id: T2, version: 1 }])).not.toBe(a);
  });

  it("fits the 200-character column with many forms", () => {
    expect(consentRequestDedupeKey(CLIENT, forms(9)).length).toBeLessThanOrEqual(200);
  });
});

describe("the consent request never records consent", () => {
  it("does not import the signing command or write signatures", () => {
    const src = readFileSync(path.resolve(__dirname, "../../../lib/consent/consent-request-email.ts"), "utf8");
    expect(src).not.toMatch(/sign-consent-form|signConsentForm/);
    expect(src).not.toMatch(/\.(insert|upsert|delete)\s*\(|\.update\s*\(\s*\{/);
    expect(src).not.toMatch(/client_consent_signatures"\)\s*\.(?!select)/);
  });
});
