import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, expect, it } from "vitest";
import { E2E_SERVICE_ROLE_KEY } from "../../e2e/helpers/local-env";
import { recordConsentSignature } from "@/lib/consent/sign-consent-form";
import { buildConsentTemplateSnapshot } from "@/lib/consent/template-snapshot";
import { adminQuery, closePool, seedStudio } from "./helpers/harness";

const API = process.env.E2E_SUPABASE_URL ?? "http://127.0.0.1:54321";
const connection = () => createClient(API, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const FORM = { title: "Synthetic consent", body: "Synthetic body.", version: 1 };
const studios: string[] = [];
afterAll(async () => {
  for (const id of studios) await adminQuery("delete from public.studios where id = $1", [id]).catch(() => undefined);
  await closePool();
});

async function form(formType: string) {
  const s = await seedStudio("signature-once");
  studios.push(s.studioId);
  const templateId = randomUUID();
  await adminQuery(
    `insert into public.consent_form_templates (id, studio_id, title, body, form_type, version, status, is_live)
     values ($1, $2, $3, $4, $5, $6, 'active', true)`,
    [templateId, s.studioId, FORM.title, FORM.body, formType, FORM.version],
  );
  const sign = async (over: { response?: string; typedName?: string; version?: number } = {}) => {
    const r = await recordConsentSignature({
      admin: connection(),
      identity: { studioId: s.studioId, clientId: s.clientId },
      interaction: {
        templateId,
        typedName: over.typedName ?? "Synthetic Client",
        agreed: true,
        response: over.response ?? null,
        renderedTemplateHash: buildConsentTemplateSnapshot({ ...FORM, version: over.version ?? FORM.version }).templateHash,
        renderedFormType: formType,
      },
      ipHash: null,
      userAgentHash: null,
    });
    return r.ok ? r.signatureId : r.reason;
  };
  const rows = async () =>
    (await adminQuery("select * from public.client_consent_signatures where client_id = $1 order by signed_at, id", [s.clientId])).rows as Record<string, unknown>[];
  return { ...s, templateId, sign, rows };
}

it("eight requests at once, each on its own connection, store one signature and all get its id", async () => {
  for (let round = 0; round < 10; round++) {
    const f = await form("treatment_consent");
    const answers = await Promise.all(Array.from({ length: 8 }, () => f.sign()));
    const rows = await f.rows();
    expect(rows).toHaveLength(1);
    expect(answers).toEqual(Array(8).fill(rows[0].id));
  }
});

it("a retry after a lost answer gives back the stored signature unchanged", async () => {
  const f = await form("card_authorization");
  const first = await f.sign();
  const before = await f.rows();
  expect(await f.sign()).toBe(first);
  expect(await f.rows()).toEqual(before);
});

it("a changed photo answer is stored each time, and repeating the newest one is not", async () => {
  const f = await form("photo_consent");
  for (const response of ["accepted", "denied", "denied", "accepted"]) await f.sign({ response });
  expect((await f.rows()).map((r) => r.response)).toEqual(["accepted", "denied", "accepted"]);
});

it("two people signing at once are both stored", async () => {
  const f = await form("treatment_consent");
  const names = ["Synthetic Client", "Synthetic Parent"];
  const ids = await Promise.all(names.map((typedName) => f.sign({ typedName })));
  const rows = await f.rows();
  expect(rows).toHaveLength(2);
  expect(ids.map((id) => rows.find((r) => r.id === id)?.signature_name)).toEqual(names);
});

it("a new version is signed again, once, and the earlier signature stays", async () => {
  const f = await form("treatment_consent");
  await f.sign();
  const [first] = await f.rows();
  await adminQuery("update public.consent_form_templates set version = 2 where id = $1", [f.templateId]);
  expect(await f.sign()).toBe("stale_template");
  await Promise.all([f.sign({ version: 2 }), f.sign({ version: 2 })]);
  const rows = await f.rows();
  expect(rows.map((r) => r.template_version)).toEqual([1, 2]);
  expect(rows[0]).toEqual(first);
});

it("duplicates stored in the past stay as they are, and signing again adds no third", async () => {
  const f = await form("treatment_consent");
  const { templateHash } = buildConsentTemplateSnapshot(FORM);
  for (const signedAt of ["2026-01-01T10:00:00Z", "2026-01-01T10:00:01Z"]) {
    await adminQuery(
      `insert into public.client_consent_signatures (studio_id, client_id, template_id, template_title_snapshot,
         template_body_snapshot, template_version, template_hash, signature_name, signed_at)
       values ($1, $2, $3, $4, $5, $6, $7, 'Synthetic Client', $8)`,
      [f.studioId, f.clientId, f.templateId, FORM.title, FORM.body, FORM.version, templateHash, signedAt],
    );
  }
  const before = await f.rows();
  expect(before).toHaveLength(2);
  expect(await f.sign()).toBe(before[1].id);
  expect(await f.rows()).toEqual(before);
});
