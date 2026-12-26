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
  const sign = (response: string | null = null, typedName = "Synthetic Client") =>
    recordConsentSignature({
      admin: connection(),
      identity: { studioId: s.studioId, clientId: s.clientId },
      interaction: { templateId, typedName, agreed: true, response, renderedTemplateHash: buildConsentTemplateSnapshot(FORM).templateHash, renderedFormType: formType },
      ipHash: null,
      userAgentHash: null,
    });
  const rows = async () =>
    (await adminQuery("select id, response, signature_name from public.client_consent_signatures where client_id = $1 order by signed_at", [s.clientId])).rows as { id: string; response: string; signature_name: string }[];
  return { sign, rows };
}

it("eight requests at once, each on its own connection, store one signature and all get its id", async () => {
  for (let round = 0; round < 10; round++) {
    const f = await form("treatment_consent");
    const answers = await Promise.all(Array.from({ length: 8 }, () => f.sign()));
    const rows = await f.rows();
    expect(rows).toHaveLength(1);
    expect(answers.map((a) => (a.ok ? a.signatureId : a.reason))).toEqual(Array(8).fill(rows[0].id));
  }
});

it("a changed photo answer is stored each time, and repeating the newest one is not", async () => {
  const f = await form("photo_consent");
  for (const response of ["accepted", "denied", "denied", "accepted"]) expect((await f.sign(response)).ok).toBe(true);
  expect((await f.rows()).map((r) => r.response)).toEqual(["accepted", "denied", "accepted"]);
});

it("two people signing at once are both stored, and each repeat gives back its own signature", async () => {
  const f = await form("treatment_consent");
  const names = ["Synthetic Client", "Synthetic Parent"];
  const answers = await Promise.all(names.map((name) => f.sign(null, name)));
  const rows = await f.rows();
  expect(rows.map((r) => r.signature_name).sort()).toEqual(names);
  for (const [n, name] of names.entries()) {
    const answer = answers[n];
    expect(answer.ok && rows.find((r) => r.id === answer.signatureId)?.signature_name).toBe(name);
  }
  const newest = rows[rows.length - 1];
  const again = await f.sign(null, ` ${newest.signature_name.toUpperCase()} `);
  expect(again.ok && again.signatureId).toBe(newest.id);
  expect(await f.rows()).toHaveLength(2);
});
