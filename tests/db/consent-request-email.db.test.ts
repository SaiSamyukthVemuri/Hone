import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { adminQuery, closePool, seedStudio } from "./helpers/harness";

vi.mock("server-only", () => ({}));

import { requestConsentSignatures, type ConsentRequestDeps } from "@/lib/consent/consent-request-email";

const admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

afterAll(async () => {
  await closePool();
});

async function seed(label: string) {
  const s = await seedStudio(label);
  await adminQuery(`update public.studios set slug = $2 where id = $1`, [s.studioId, `cr-${s.studioId.slice(0, 8)}`]);
  await adminQuery(`update public.clients set email = $2 where id = $1`, [s.clientId, `client-${s.clientId.slice(0, 8)}@harness.local`]);
  const templateId = randomUUID();
  await adminQuery(
    `insert into public.consent_form_templates (id, studio_id, title, body, form_type, version, status, is_live)
     values ($1, $2, 'Studio policy', 'Body', 'policy_acknowledgement', 1, 'active', true)`,
    [templateId, s.studioId],
  );
  return { ...s, templateId };
}

async function sign(s: { studioId: string; clientId: string; templateId: string }, version: number) {
  const sigId = randomUUID();
  await adminQuery(
    `insert into public.client_consent_signatures
       (id, studio_id, client_id, template_id, template_title_snapshot, template_body_snapshot,
        template_version, template_hash, signature_name, response)
     values ($1::uuid, $2, $3, $4, 'Studio policy', 'Body', $5, encode(sha256(convert_to($1::text, 'utf8')), 'hex'), 'Signed Client', 'accepted')`,
    [sigId, s.studioId, s.clientId, s.templateId, version],
  );
}

function deps(sent: unknown[]): ConsentRequestDeps {
  return {
    enabled: true,
    admin: admin as unknown as ConsentRequestDeps["admin"],
    appOrigin: "http://localhost:3000",
    now: () => new Date(),
    intakeUrl: (id) => `http://localhost:3000/intake/${id}`,
    stampIntake: async () => {},
    rateLimit: async () => ({ allowed: true }),
    send: async (m) => { sent.push(m); return { ok: true }; },
  };
}

const owner = { role: "owner", active: true };

describe("Ask to sign against the real database", () => {
  it("asks for an unsigned live form, records the send, and never asks for the same set twice", async () => {
    const s = await seed("cr-unsigned");
    const sent: unknown[] = [];
    const first = await requestConsentSignatures({ studioId: s.studioId, clientId: s.clientId, actor: owner }, deps(sent));
    expect(first).toEqual({ outcome: "sent", link: "portal", formCount: 1, leftOut: 0 });
    const rows = await adminQuery(`select template_key, status from public.client_email_sends where studio_id = $1`, [s.studioId]);
    expect(rows.rows).toEqual([{ template_key: "consent_request", status: "sent" }]);
    expect((await requestConsentSignatures({ studioId: s.studioId, clientId: s.clientId, actor: owner }, deps(sent))).outcome).toBe("duplicate");
    expect(sent).toHaveLength(1);
  });

  it("a signature on the current version clears the request", async () => {
    const s = await seed("cr-signed");
    await sign(s, 1);
    const sent: unknown[] = [];
    expect((await requestConsentSignatures({ studioId: s.studioId, clientId: s.clientId, actor: owner }, deps(sent))).outcome).toBe("nothing_to_sign");
    expect(sent).toEqual([]);
    const rows = await adminQuery(`select 1 from public.client_email_sends where studio_id = $1`, [s.studioId]);
    expect(rows.rowCount).toBe(0);
  });

  it("does not count a template that is not live", async () => {
    const s = await seed("cr-draft");
    await adminQuery(`update public.consent_form_templates set is_live = false where id = $1`, [s.templateId]);
    const sent: unknown[] = [];
    expect((await requestConsentSignatures({ studioId: s.studioId, clientId: s.clientId, actor: owner }, deps(sent))).outcome).toBe("nothing_to_sign");
    expect(sent).toEqual([]);
  });

  it("reads only the caller's studio: another studio's client is not found", async () => {
    const a = await seed("cr-a");
    const b = await seed("cr-b");
    const sent: unknown[] = [];
    expect((await requestConsentSignatures({ studioId: a.studioId, clientId: b.clientId, actor: owner }, deps(sent))).outcome).toBe("client_not_found");
    expect(sent).toEqual([]);
  });
});
