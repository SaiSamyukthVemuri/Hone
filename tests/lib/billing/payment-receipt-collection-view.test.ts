import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ signedIn: vi.fn(), admin: vi.fn(), mode: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.signedIn }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: mocks.admin }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: mocks.mode }));

import { loadPaymentReceiptCollectionView } from "@/lib/billing/payment-receipt-view";

const studioId = "11111111-1111-4111-8111-111111111111";
const clientId = "22222222-2222-4222-8222-222222222222";
const first = "33333333-3333-4333-8333-333333333333";
const second = "aaaaaaaa-4444-4444-8444-444444444444";
const scope = { viewer: { role: "owner" }, studioId, clientId, attemptIds: [first, second] };
const cardId = "55555555-5555-4555-8555-555555555555";
const paid = (id: string, amount: number, currency: string) => ({
  id, studio_id: studioId, client_id: clientId, client_payment_method_id: cardId, charge_reason: "session_payment",
  stripe_livemode: true, stripe_payment_intent_id: `pi_${id}`, stripe_charge_id: null, status: "succeeded",
  charged_at: "2024-12-10T18:00:00.000Z", amount_cents: amount, currency,
  refund_status: null,
  refund_amount_cents: null,
  stripe_refund_status: null,
  stripe_refund_id: null,
  stripe_charge_refund_event_id: null,
  receipt_refunds: [] as { id: string; currency: string; amount_cents: number; status: string }[],
  open_refund_reviews: [] as { id: string }[],
});
let attempts: ReturnType<typeof paid>[];
let reads: { realm: string; table: string; filters: Record<string, unknown> }[];

function from(realm: string, table: string) {
  const filters: Record<string, unknown> = {};
  const read = () => {
    reads.push({ realm, table, filters });
    if (table === "payment_charge_attempts") return attempts.filter((row) =>
      row.studio_id === filters.studio_id && row.client_id === filters.client_id && (filters.id as string[]).includes(row.id),
    );
    if (table === "clients") return { id: clientId, studio_id: studioId, name: "Display Name", preferred_name: "Avery" };
    if (table === "studios") return { id: studioId, name: "Example Studio", owner_email: null };
    if (table === "client_legal_identities") return { client_id: clientId, legal_given_name: "Legal", legal_family_name: "Example" };
    if (table === "client_payment_methods") return [{ id: cardId, last4: "1234" }];
    throw new Error(`Unexpected read of ${table}`);
  };
  const query = {
    select: () => query,
    eq: (key: string, value: unknown) => { filters[key] = value; return query; },
    is: (key: string, value: unknown) => { filters[key] = value; return query; },
    limit: () => query,
    in: (key: string, values: string[]) => { filters[key] = values; return query; },
    maybeSingle: async () => ({ data: read(), error: null }),
    then: (resolve: (result: { data: unknown; error: null }) => unknown) => resolve({ data: read(), error: null }),
  };
  return query;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.mode.mockReturnValue(true);
  mocks.signedIn.mockResolvedValue({ from: (table: string) => from("signed-in", table) });
  mocks.admin.mockReturnValue({ from: (table: string) => from("admin", table) });
  attempts = [paid(second, 4500, "usd"), paid(first, 12500, "cad")];
  reads = [];
});

describe("owner receipt collection documents", () => {
  it("builds one original document per verified payment in request order from batched scoped reads", async () => {
    const result = await loadPaymentReceiptCollectionView({ ...scope, attemptIds: [first, second.toUpperCase(), second] });
    if (!result.ok) throw new Error(result.reason);
    expect(result.documents.map((doc) => doc.detailRows.find((row) => row.label === "Amount")?.value)).toEqual(["$125.00 CAD", "$45.00 USD"]);
    expect(result.documents.every((doc) => doc.greeting === "Hi Avery," && doc.detailRows.some((row) => row.value === "Legal Example" && row.label === "Client"))).toBe(true);
    expect(result.documents.every((doc) => doc.detailRows.some((row) => row.value === "Card ending in 1234"))).toBe(true);
    expect(reads.filter((r) => r.table === "payment_charge_attempts")).toEqual([
      { realm: "signed-in", table: "payment_charge_attempts", filters: { studio_id: studioId, client_id: clientId, id: [first, second] } },
    ]);
    expect(reads.filter((r) => r.table === "client_payment_methods")).toEqual([
      { realm: "admin", table: "client_payment_methods", filters: { studio_id: studioId, client_id: clientId, stripe_livemode: true, id: [cardId] } },
    ]);
    for (const table of ["clients", "studios", "client_legal_identities"]) expect(reads.filter((r) => r.table === table)).toHaveLength(1);
  });

  it("uses the same refund evidence for every document in a collection", async () => {
    attempts[0]!.receipt_refunds = [{ id: "refund-one", currency: "usd", amount_cents: 500, status: "succeeded" }];
    attempts[1]!.open_refund_reviews = [{ id: "review-one" }];
    const result = await loadPaymentReceiptCollectionView({ ...scope, includeRefunds: true });
    if (!result.ok) throw new Error(result.reason);
    expect(result.documents[0]?.detailRows).toContainEqual(expect.objectContaining({ label: "Refund status" }));
    expect(result.documents[0]?.detailRows).not.toContainEqual(expect.objectContaining({ label: "Net payment" }));
    expect(result.documents[1]?.detailRows).toContainEqual(expect.objectContaining({ label: "Net payment", value: "$40.00 USD" }));
    expect(reads.find((r) => r.table === "payment_charge_attempts")?.filters).toMatchObject({
      "receipt_refunds.studio_id": studioId,
      "receipt_refunds.legacy": false,
      "open_refund_reviews.studio_id": studioId,
      "open_refund_reviews.resolved_at": null,
    });
  });

  it("refuses a practitioner without a database read", async () => {
    expect(await loadPaymentReceiptCollectionView({ ...scope, viewer: { role: "practitioner" } })).toEqual({ ok: false, reason: "not_authorized" });
    expect(mocks.signedIn).not.toHaveBeenCalled();
    expect(mocks.admin).not.toHaveBeenCalled();
  });

  it("refuses the whole collection if an attempt is missing from this client or mode", async () => {
    const foreign = { ...attempts[0]!, client_id: first };
    attempts = [foreign, attempts[1]!];
    expect(await loadPaymentReceiptCollectionView(scope)).toEqual({ ok: false, reason: "not_found" });
    attempts = [{ ...foreign, client_id: clientId, stripe_livemode: false }, attempts[1]!];
    expect(await loadPaymentReceiptCollectionView(scope)).toEqual({ ok: false, reason: "not_viewable" });
    expect(mocks.admin).not.toHaveBeenCalled();
  });
});
