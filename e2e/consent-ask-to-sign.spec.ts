import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { loginAsOwner, loginByMagicLink } from "./helpers/flows";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "./helpers/local-env";
import { markResendLedger, readResendLedger } from "./helpers/resend-ledger";
import { seedE2eStudio, sql } from "./helpers/seed";

const T = 30_000;

test.skip(process.env.HONE_CONSENT_REQUEST_EMAIL_ENABLED !== "true", "HON-286: the Ask to sign email is off unless the run enables it");

async function seedConsentClient(studioId: string, runId: string) {
  const clientId = randomUUID();
  const email = `success+consent-${runId}@harness.local`;
  await sql(`insert into public.clients (id, studio_id, name, email) values ($1, $2, $3, $4)`, [clientId, studioId, `Consent Client ${runId}`, email]);
  await sql(
    `insert into public.consent_form_templates (studio_id, title, body, form_type, version, status, is_live)
     values ($1, $2, 'Synthetic policy body', 'policy_acknowledgement', 1, 'active', true)`,
    [studioId, `Studio policy ${runId}`],
  );
  return { clientId, email };
}

async function seedPractitionerLogin(studioId: string, runId: string): Promise<string> {
  const email = `e2e-prac-${runId}@harness.local`;
  const response = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: E2E_SERVICE_ROLE_KEY, Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, email_confirm: true }),
  });
  if (!response.ok) throw new Error(`local GoTrue admin createUser failed: ${response.status}`);
  const created = (await response.json()) as { id: string };
  await sql(
    `insert into public.practitioners
       (studio_id, user_id, display_name, email, role, active, terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
     values ($1, $2, $3, $4, 'practitioner', true, now(), '2026-05-22', now(), '2026-05-22')`,
    [studioId, created.id, `E2E Practitioner ${runId}`, email],
  );
  return email;
}

test("the owner asks a client to sign once; a practitioner sees no button", async ({ browser }) => {
  test.setTimeout(180_000);
  const seed = await seedE2eStudio();
  const { clientId, email } = await seedConsentClient(seed.studioId, seed.runId);
  const practitionerEmail = await seedPractitionerLogin(seed.studioId, seed.runId);

  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await loginAsOwner(owner, seed);
  await owner.goto(`/clients/${clientId}?tab=health`);
  const panel = owner.getByTestId("consent-forms-panel");
  await expect(panel.getByText(`Studio policy ${seed.runId}`)).toBeVisible({ timeout: T });

  const mark = markResendLedger();
  await panel.getByRole("button", { name: "Ask to sign" }).click();
  await expect(panel.getByRole("status")).toHaveText("Email sent with a link to their client portal (1 form to sign).", { timeout: T });
  await expect.poll(() => readResendLedger(mark, { to: email }).length, { timeout: T }).toBe(1);
  const [sent] = readResendLedger(mark, { to: email });
  expect(sent.mode).toBe("success");
  expect(sent.subject).toMatch(/^Consent forms to sign · Ref /);
  const claims = await sql<{ template_key: string; status: string }>(
    `select template_key, status from public.client_email_sends where studio_id = $1`,
    [seed.studioId],
  );
  expect(claims).toEqual([{ template_key: "consent_request", status: "sent" }]);

  await panel.getByRole("button", { name: "Ask to sign" }).click();
  await expect(panel.getByRole("status")).toHaveText("This client was already asked to sign these forms. Nothing was sent.", { timeout: T });
  expect(readResendLedger(mark, { to: email })).toHaveLength(1);
  const signatures = await sql<{ n: number }>(`select count(*)::int as n from public.client_consent_signatures where client_id = $1`, [clientId]);
  expect(signatures[0].n).toBe(0);
  await ownerContext.close();

  const practitionerContext = await browser.newContext();
  const practitioner = await practitionerContext.newPage();
  await loginByMagicLink(practitioner, practitionerEmail);
  await practitioner.goto(`/clients/${clientId}?tab=health`);
  const practitionerPanel = practitioner.getByTestId("consent-forms-panel");
  await expect(practitionerPanel.getByText(`Studio policy ${seed.runId}`)).toBeVisible({ timeout: T });
  await expect(practitionerPanel.getByRole("button", { name: "Ask to sign" })).toHaveCount(0);
  await practitionerContext.close();
});
