export const STUDIO = "11111111-1111-4111-8111-111111111111";
export const CLIENT = "22222222-2222-4222-8222-222222222222";
export const PAYMENT = "33333333-aaaa-4333-8333-333333333333";

type Json = Record<string, unknown>;

// One row exactly as migration 0748's issue commands return it.
export function issuedRow(over: { source?: string; id?: string; number?: number; snapshot?: Json; live?: Json; charge?: Json } = {}) {
  const source = over.source ?? "settlement";
  const card = source === "charge_attempt";
  return {
    source,
    payment_id: over.id ?? PAYMENT,
    receipt_number: over.number ?? 42,
    snapshot: {
      v: "1", method: card ? "card" : "paid_cash", currency: "cad", amount_cents: 11300, fee_cents: null, paid_at: "2026-12-02T02:30:00+00:00",
      recorded_at: card ? null : "2026-12-02T02:30:00+00:00",
      card: card ? { reason: "session_payment", livemode: true, last4: "4242" } : null,
      visit_total_cents: null, subtotal_cents: null, tax_cents: null, tax_date: null, tax_registration: null, tax_lines: [],
      appointment_starts_at: "2026-12-01T17:00:00+00:00", service_name: "Example service",
      client_id: CLIENT, client_name: "Avery Example", client_preferred_name: "Ave", client_legal_name: "Avery Legal Example",
      studio: {
        name: "Example Studio", address: "1 Main St\nToronto", postcare_contact_email: null,
        owner_email: "owner@studio.example", timezone: "America/Toronto",
      },
      ...over.snapshot,
    },
    live: {
      state: "current", refunds: [],
      charge: card ? {
        stripe_payment_intent_id: "pi_secret", stripe_charge_id: "ch_secret", refund_status: null, refund_amount_cents: null,
        stripe_refund_status: null, stripe_refund_id: null, stripe_charge_refund_event_id: null, under_review: false, ...over.charge,
      } : null,
      ...over.live,
    },
  };
}

export const TAXED = { subtotal_cents: 10000, tax_cents: 1300, tax_date: "2026-12-01", tax_registration: "123 RT0001",
  tax_lines: [{ label: "hst", rate_milli_pct: 13000, tax_cents: 1300 }] };
