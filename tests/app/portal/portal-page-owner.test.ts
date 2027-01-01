import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildConsentTemplateSnapshot } from "@/lib/consent/template-snapshot";

// A portal page acts only for the client it was opened for.
type Row = Record<string, unknown>;
const STUDIO = "11111111-1111-4111-8111-111111111111";
const FIRST = "22222222-2222-4222-8222-222222222222";
const SECOND = "44444444-4444-4444-8444-444444444444";
const TEMPLATE = "33333333-3333-4333-8333-333333333333";
const h = vi.hoisted(() => ({
  session: { studioId: "", clientId: "" },
  signatures: [] as Array<Record<string, unknown>>,
  setupFor: [] as string[],
  formType: "treatment_consent",
}));
const template = { id: TEMPLATE, title: "Synthetic consent", body: "Synthetic text.", version: 1 };

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/portal/session", () => ({ getCurrentPortalSession: async () => h.session }));
vi.mock("@/lib/portal/tokens", () => ({ hashFingerprint: () => null }));
vi.mock("@/lib/payment-methods/refresh-card-authorization-pointer", () => ({
  refreshActiveCardAuthorizationPointersForSignature: async () => ({ ok: true }),
}));
vi.mock("@/lib/payment-methods/in-flight-charge", () => ({ readCardChargeInFlight: async () => false }));
vi.mock("@/lib/consent/current-card-authorization", () => ({
  getCardAuthorizationStatus: async () => ({ kind: "signed_current", signatureId: "sig" }),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/stripe/setup-intent", () => ({
  getOrCreateStripeCustomerForCardOnFile: async () => ({ ok: true, stripeCustomerId: "cus_test" }),
  createCardOnFileSetupIntent: async (p: { clientId: string }) => {
    h.setupFor.push(p.clientId);
    return { ok: true, clientSecret: "secret", setupIntentId: "seti_1" };
  },
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const rows: Record<string, () => Row | null> = {
        client_consent_signatures: () => null,
        clients: () => ({ id: h.session.clientId, archived_at: null }),
        consent_form_templates: () => ({ ...template, studio_id: STUDIO, status: "active", form_type: h.formType }),
        client_payment_methods: () => ({ id: "card-1", brand: "visa", last4: "4242" }),
        studio_payment_settings: () => ({ stripe_account_id: "acct_test", stripe_account_status: "enabled", stripe_livemode: false }),
      };
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.insert = (row: Row) => { h.signatures.push(row); return q; };
      q.maybeSingle = async () => ({ data: rows[table]!(), error: null });
      q.single = async () => ({ data: { id: "sig-1" }, error: null });
      return q;
    },
  }),
}));

import { signConsentFormAction } from "@/app/portal/consent-actions";
import { confirmCardPersistedAction, createCardSetupIntentAction } from "@/app/portal/payment-method-actions";
import { portalPageOwner } from "@/lib/portal/page-owner";

const ownerOf = (clientId: string) => portalPageOwner({ studioId: STUDIO, clientId });

function signed(pageOwner: string | null) {
  const fd = new FormData();
  const fields: Record<string, string> = {
    template_id: TEMPLATE,
    signature_name: "First Synthetic",
    agreed: "true",
    response: "denied",
    rendered_template_hash: buildConsentTemplateSnapshot(template).templateHash,
    rendered_form_type: h.formType,
  };
  if (pageOwner !== null) fields.page_owner = pageOwner;
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return signConsentFormAction(fd);
}

beforeEach(() => {
  h.session = { studioId: STUDIO, clientId: FIRST };
  h.signatures = [];
  h.setupFor = [];
  h.formType = "treatment_consent";
});

describe("a form left open for one client while the browser signs in as another", () => {
  it.each(["treatment_consent", "photo_consent", "card_authorization"])("stores no %s signature for the new sign-in", async (formType) => {
    h.formType = formType;
    h.session = { studioId: STUDIO, clientId: SECOND };
    const result = await signed(ownerOf(FIRST));
    expect(h.signatures).toEqual([]);
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/reload/i) });
  });

  it("starts no card setup for the new sign-in", async () => {
    h.session = { studioId: STUDIO, clientId: SECOND };
    const result = await createCardSetupIntentAction(ownerOf(FIRST));
    expect(h.setupFor).toEqual([]);
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/reload/i) });
  });

  it("finishes no card for the new sign-in", async () => {
    h.session = { studioId: STUDIO, clientId: SECOND };
    const result = await confirmCardPersistedAction("seti_1", ownerOf(FIRST));
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/reload/i) });
  });

  it("refuses a page that does not say whose it is", async () => {
    const reload = { ok: false, error: expect.stringMatching(/reload/i) };
    expect(await signed(null)).toEqual(reload);
    expect(await createCardSetupIntentAction(undefined as never)).toEqual(reload);
    expect(await confirmCardPersistedAction("seti_1", undefined as never)).toEqual(reload);
    expect(h.signatures).toEqual([]);
    expect(h.setupFor).toEqual([]);
  });
});

describe("the client whose page it is", () => {
  it("still signs once, under their own record", async () => {
    expect((await signed(ownerOf(FIRST))).ok).toBe(true);
    expect(h.signatures.map((s) => s.client_id)).toEqual([FIRST]);
  });

  it("still starts a card setup", async () => {
    expect((await createCardSetupIntentAction(ownerOf(FIRST))).ok).toBe(true);
    expect(h.setupFor).toEqual([FIRST]);
  });

  it("still sees the saved card", async () => {
    expect(await confirmCardPersistedAction("seti_1", ownerOf(FIRST))).toMatchObject({ ok: true, state: "saved", last4: "4242" });
  });
});

it("the page value does not reveal the client", () => {
  expect(ownerOf(FIRST)).not.toContain(FIRST);
  expect(ownerOf(FIRST)).not.toBe(ownerOf(SECOND));
});
