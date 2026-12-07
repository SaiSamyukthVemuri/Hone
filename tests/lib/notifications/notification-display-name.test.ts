import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

// A notification names the client by their DISPLAY name: the field the calendar shows (the preferred name where set, else the stored name).
// Never the legal identity. The cancel and card-change writers are driven for real against a recording fake client; the four public-flow writers
// (book, rebook, reschedule, intake) run inside large server actions, so for those the source contract pins that the text is built from the
// display-name loader's result.

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
const inserted: Row[] = [];
let clientReads = 0; // how many times `clients` was read
let failClientRead = false;
let failClientCode: string | null = "XX000"; // the code on the failed read's error; null = a codeless error object

function from(table: string) {
  const filters: Array<[string, unknown]> = [];
  const q: Record<string, unknown> = {};
  const rows = () => (tables[table] ?? []).filter((r) => filters.every(([c, v]) => r[c] === v));
  for (const m of ["select", "order", "limit"]) q[m] = () => q;
  q.eq = (c: string, v: unknown) => (filters.push([c, v]), q);
  q.maybeSingle = () => {
    if (table === "clients") {
      clientReads++;
      if (failClientRead) return Promise.resolve({ data: null, error: { code: failClientCode, message: "boom" } });
    }
    return Promise.resolve({ data: rows()[0] ?? null, error: null });
  };
  q.insert = async (row: Row) => (table === "practitioner_notifications" ? inserted.push(row) : null, { error: null });
  q.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows(), error: null });
  return q;
}
const fake = { from };

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => fake }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn(() => Promise.resolve()) }));

import { recordAppointmentCancelNotifications } from "@/lib/notifications/appointment-cancel-notification";
import { ensureCardChangeNotification } from "@/lib/billing/card-change-notification";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const APPT = "33333333-3333-4333-8333-333333333333";
const OWNER = "44444444-4444-4444-8444-444444444444";

function seed(client: Row) {
  for (const k of Object.keys(tables)) delete tables[k];
  inserted.length = 0;
  clientReads = 0;
  failClientRead = false;
  failClientCode = "XX000";
  tables.appointments = [{ id: APPT, studio_id: STUDIO, client_id: CLIENT, practitioner_id: OWNER, starts_at: "2026-12-01T17:00:00Z", service_id: "s1", cancelled_at: "2026-11-30T10:00:00Z" }];
  tables.clients = [{ id: CLIENT, studio_id: STUDIO, ...client }];
  tables.services = [{ id: "s1", name: "Consultation" }];
  tables.studios = [{ id: STUDIO, timezone: "UTC" }];
  tables.practitioners = [{ id: OWNER, studio_id: STUDIO, role: "owner", active: true, created_at: "2026-01-01" }];
  tables.client_payment_methods = [{ studio_id: STUDIO, client_id: CLIENT, stripe_livemode: false, stripe_setup_intent_id: "seti_1", status: "active", brand: "visa", last4: "4242" }];
}

describe("the cancel writer names the client by display name", () => {
  it("emits the preferred name where one is set, never the stored or legal name", async () => {
    seed({ name: "Katherine Example", preferred_name: "Kit", legal_given_name: "Katherine", legal_family_name: "Legal" });
    await recordAppointmentCancelNotifications(fake as never, { appointmentId: APPT, studioId: STUDIO, reasonLabel: null, actorPractitionerId: null });
    expect(inserted.length).toBeGreaterThan(0);
    for (const r of inserted) {
      expect(String(r.body)).toContain("Kit cancelled");
      expect(String(r.body)).not.toContain("Katherine");
      expect(String(r.body)).not.toContain("Legal");
    }
  });

  it("reads the client ONCE (preferred name rides on the row the writer already reads): no separate display-name lookup", async () => {
    seed({ name: "Katherine Example", preferred_name: "Kit" });
    await recordAppointmentCancelNotifications(fake as never, { appointmentId: APPT, studioId: STUDIO, reasonLabel: null, actorPractitionerId: null });
    expect(clientReads).toBe(1);
  });

  it("keeps the generic wording when the client has no name, or the row read failed", async () => {
    seed({ name: "", preferred_name: null });
    await recordAppointmentCancelNotifications(fake as never, { appointmentId: APPT, studioId: STUDIO, reasonLabel: null, actorPractitionerId: null });
    expect(String(inserted[0].body)).toContain("A client cancelled");
    seed({ name: "Katherine Example", preferred_name: "Kit" });
    failClientRead = true;
    await recordAppointmentCancelNotifications(fake as never, { appointmentId: APPT, studioId: STUDIO, reasonLabel: null, actorPractitionerId: null });
    expect(String(inserted[0].body)).toContain("A client cancelled");
    expect(String(inserted[0].body)).not.toContain("Katherine");
  });

});

describe("the card-change writer names the client by display name", () => {
  const params = { studioId: STUDIO, clientId: CLIENT, livemode: false, setupIntentId: "seti_1" };

  it("emits the preferred name where one is set", async () => {
    seed({ name: "Katherine Example", preferred_name: "Kit", legal_given_name: "Katherine" });
    await ensureCardChangeNotification(fake as never, params);
    expect(inserted).toHaveLength(1);
    expect(String(inserted[0].body)).toContain("Kit added visa ending in 4242");
    expect(String(inserted[0].body)).not.toContain("Katherine");
  });

  it("reads the client ONCE, and a failed read throws so Stripe retries (never a half-named notice)", async () => {
    seed({ name: "Katherine Example", preferred_name: "Kit" });
    await ensureCardChangeNotification(fake as never, params);
    expect(clientReads).toBe(1);
    seed({ name: "Katherine Example", preferred_name: "Kit" });
    failClientRead = true;
    await expect(ensureCardChangeNotification(fake as never, params)).rejects.toThrow(/card_change_client_lookup_failed/);
    expect(inserted).toHaveLength(0);
  });

  it("a failed read whose error carries NO code still throws, so Stripe retries (the failure is the error's presence, not its code)", async () => {
    seed({ name: "Katherine Example", preferred_name: "Kit" });
    failClientRead = true;
    failClientCode = null;
    await expect(ensureCardChangeNotification(fake as never, params)).rejects.toThrow(/^card_change_client_lookup_failed:/);
    expect(inserted).toHaveLength(0);
  });

});

describe("the public-flow writers take the preferred name from the client row they already read", () => {
  const read = (f: string) => readFileSync(f, "utf8");

  it("book: an existing client's preferred name comes from the lookup row; the bounded loader runs ONLY when the row was not read here", () => {
    const src = read("app/book/[slug]/actions.ts");
    expect(src).toMatch(/\.select\(`\$\{preferredNameColumn\(includePreferred\)\}id, name, email, phone, sms_consent_at, sms_opted_out_at, sms_opt_out_source`\)\s*\.eq\("studio_id", studio\.id\)\s*\.eq\("normalized_email", normalizedEmail\)/);
    expect(src).toContain("clientPreferredName = existingClient.preferred_name ?? null;");
    expect(src).toMatch(/clientPreferredName === undefined\s*\?\s*await loadCommunicationName\(admin, studio\.id, clientId, clientName\)\s*:\s*notificationClientName\(\{ name: clientName, preferred_name: clientPreferredName \}\)/);
    expect(src.match(/loadCommunicationName\(/g)?.length).toBe(1); // exactly one call site: the unknown-row fallback
  });

});
