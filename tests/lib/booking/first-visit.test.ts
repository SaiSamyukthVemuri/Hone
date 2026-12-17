import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: vi.fn() }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
import { canShowNextMonth, canShowPreviousMonth, initials, monthCells, monthRange, weekRange } from "@/lib/booking/first-visit-calendar";
import { FIRST_VISIT_FORMS_CHANGED, contactErrors, formsToSign, parseFirstVisitRequest, signedBeforeIntake } from "@/lib/booking/first-visit-request";
import { firstVisitSetupFrom, type FirstVisitSetup } from "@/lib/booking/first-visit-setup";
import { capabilityFromRow } from "@/lib/booking/first-visit-capability";

const SERVICE = "11111111-1111-4111-8111-111111111111";
const PRACT = "22222222-2222-4222-8222-222222222222";

function fd(entries: Record<string, string | string[]>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) for (const x of Array.isArray(v) ? v : [v]) f.append(k, x);
  return f;
}

const request = {
  service_id: SERVICE,
  practitioner_id: PRACT,
  starts_at: "2027-01-12T15:00:00.000Z",
  name: "Synthetic Client",
  email: "Synth.Client@Example.test",
  phone: "416 555 0100",
  signature_name: "Synthetic Client",
};

describe("first-visit calendar ranges", () => {
  it("clamps a week to the booking horizon", () => {
    expect(weekRange("2027-01-10", "2027-01-12", "2027-01-30")).toEqual({ from: "2027-01-12", days: 7 });
    expect(weekRange("2027-01-28", "2027-01-12", "2027-01-30")).toEqual({ from: "2027-01-28", days: 3 });
    expect(weekRange("2027-02-01", "2027-01-12", "2027-01-30")).toBeNull();
  });
  it("asks a month view only for its days inside the horizon", () => {
    expect(monthRange("2027-01-20", "2027-01-12", "2027-03-05")).toEqual({ from: "2027-01-12", days: 20 });
    expect(monthRange("2027-03-01", "2027-01-12", "2027-03-05")).toEqual({ from: "2027-03-01", days: 5 });
    expect(monthRange("2027-04-01", "2027-01-12", "2027-03-05")).toBeNull();
  });
  it("only moves between months that hold bookable days", () => {
    expect(canShowPreviousMonth("2027-01-20", "2027-01-12")).toBe(false);
    expect(canShowPreviousMonth("2027-02-03", "2027-01-12")).toBe(true);
    expect(canShowNextMonth("2027-02-03", "2027-03-05")).toBe(true);
    expect(canShowNextMonth("2027-03-03", "2027-03-05")).toBe(false);
  });
  it("lays out whole weeks and marks the month's own days", () => {
    const cells = monthCells("2027-02-10");
    expect(cells.length % 7).toBe(0);
    expect(cells.filter((c) => c.inMonth)).toHaveLength(28);
  });
  it("builds initials for the practitioner avatar", () => {
    expect(initials("Avery Jordan Lee")).toBe("AL");
    expect(initials("  sam ")).toBe("S");
    expect(initials("")).toBe("?");
  });
});

describe("first-visit request", () => {
  it("normalises the email and keeps the chosen practitioner", () => {
    const r = parseFirstVisitRequest(fd(request));
    expect(r.ok && r.request.email).toBe("synth.client@example.test");
    expect(r.ok && r.request.practitionerId).toBe(PRACT);
  });
  it("names each missing or invalid contact field with the same rules the server applies", () => {
    expect(contactErrors({ name: "", email: "", phone: "" })).toEqual({
      name: "Enter your full name.",
      email: "Enter your email address.",
      phone: "Enter your phone number.",
    });
    expect(contactErrors({ name: "Synthetic Client", email: "nope", phone: "12" })).toEqual({
      email: "Enter a valid email address, like name@example.com.",
      phone: "Enter a phone number with at least 7 digits.",
    });
    expect(contactErrors({ name: "Synthetic Client", email: "a@b.co", phone: "416 555 0100" })).toEqual({});
    for (const bad of [{ email: "" }, { phone: "" }, { phone: "123456" }]) {
      expect(parseFirstVisitRequest(fd({ ...request, ...bad })).ok).toBe(false);
    }
  });
  it("refuses a missing time, a bad practitioner id and a bad email", () => {
    expect(parseFirstVisitRequest(fd({ ...request, starts_at: "" })).ok).toBe(false);
    expect(parseFirstVisitRequest(fd({ ...request, practitioner_id: "x" })).ok).toBe(false);
    expect(parseFirstVisitRequest(fd({ ...request, email: "nope" })).ok).toBe(false);
  });
});

const consent = { id: "t1", title: "Treatment", body: "Body", form_type: "treatment_consent", templateHash: "h1" };
const card = { id: "t2", title: "Card", body: "Card body", form_type: "card_authorization", templateHash: "h2" };
const setup = (over: Partial<FirstVisitSetup> = {}): FirstVisitSetup => ({
  consents: [consent], cardAuthorization: card, cardPolicy: "optional", intakePolicy: "after_booking", policyText: null, ...over,
});

describe("forms a first visit signs", () => {
  it("requires every before-booking form agreed at the exact text shown", () => {
    const base = { template: ["t1:h1"], agree_t1: "true" };
    expect(formsToSign(fd(base), setup(), { signatureName: "Synthetic Client", cardSelected: false })).toEqual({ ok: true, forms: [consent] });
    expect(formsToSign(fd({ template: ["t1:old"], agree_t1: "true" }), setup(), { signatureName: "Synthetic Client", cardSelected: false }))
      .toEqual({ ok: false, error: FIRST_VISIT_FORMS_CHANGED });
    expect(formsToSign(fd({ template: ["t1:h1"] }), setup(), { signatureName: "Synthetic Client", cardSelected: false }).ok).toBe(false);
  });
  it("adds the card authorization only when a card is chosen, and needs a card when the studio requires one", () => {
    const agreed = fd({ template: ["t1:h1", "t2:h2"], agree_t1: "true", agree_t2: "true" });
    expect(formsToSign(agreed, setup(), { signatureName: "Synthetic Client", cardSelected: true })).toEqual({ ok: true, forms: [consent, card] });
    expect(formsToSign(agreed, setup({ cardPolicy: "required" }), { signatureName: "Synthetic Client", cardSelected: false }))
      .toEqual({ ok: false, error: "Please add a card to book." });
  });
  it("refuses a selected card if the policy or active authorization changed", () => {
    for (const changed of [setup({ cardAuthorization: null }), setup({ cardPolicy: "disabled" })]) {
      const result = formsToSign(fd({ template: ["t1:h1", "t2:h2"], agree_t1: "true", agree_t2: "true" }),
        changed, { signatureName: "Synthetic Client", cardSelected: true });
      expect(result.ok).toBe(false);
    }
  });
  it("before an intake signs only the admin forms and the card authorization; treatment and general forms wait for the answers", () => {
    const admin = { id: "t3", title: "Studio agreement", body: "Admin body", form_type: "policy_acknowledgement", templateHash: "h3" };
    const general = { id: "t4", title: "General", body: "General body", form_type: "general", templateHash: "h4" };
    const intakeFirst = setup({ intakePolicy: "before_confirmation", consents: [consent, admin, general] });
    const agreed = fd({ template: ["t2:h2", "t3:h3"], agree_t2: "true", agree_t3: "true" });
    expect(formsToSign(agreed, intakeFirst, { signatureName: "Synthetic Client", cardSelected: true })).toEqual({ ok: true, forms: [admin, card] });
    expect(formsToSign(fd({}), setup({ intakePolicy: "before_confirmation" }), { signatureName: "", cardSelected: false })).toEqual({ ok: true, forms: [] });
    expect(formsToSign(fd({ template: ["t2:h2"], agree_t2: "true" }), intakeFirst, { signatureName: "Synthetic Client", cardSelected: true }).ok).toBe(false);
    expect(signedBeforeIntake(card) && signedBeforeIntake(admin)).toBe(true);
    expect(signedBeforeIntake(consent) || signedBeforeIntake(general)).toBe(false);
  });
  it("needs a typed signature when there is anything to sign", () => {
    expect(formsToSign(fd({ template: ["t1:h1"], agree_t1: "true" }), setup(), { signatureName: "S", cardSelected: false }).ok).toBe(false);
  });
});

describe("first-visit setup", () => {
  const row = (over: Record<string, unknown>) => ({ id: "x", title: "T", description: null, body: "B", form_type: "general", version: 1, ...over });
  it("follows each form's booking requirement and hides the card form while card policy is off", () => {
    const s = firstVisitSetupFrom(
      [row({ id: "a" }), row({ id: "b", booking_requirement: "after_booking" }), row({ id: "p", form_type: "photo_consent" }), row({ id: "c", form_type: "card_authorization" })],
      { booking_card_policy: "disabled" },
    );
    expect(s.consents.map((c) => c.id)).toEqual(["a"]);
    expect(s.cardAuthorization).toBeNull();
    expect(s.intakePolicy).toBe("before_confirmation");
  });
  it("offers the latest card authorization when the studio takes cards", () => {
    const s = firstVisitSetupFrom([row({ id: "c1", form_type: "card_authorization" }), row({ id: "c2", form_type: "card_authorization" })], { booking_card_policy: "optional" });
    expect(s.cardAuthorization?.id).toBe("c2");
  });
});

describe("booking-scoped capability", () => {
  const now = Date.parse("2027-01-01T00:00:00Z");
  const row = {
    id: "s", studio_id: "st", client_id: "c", booking_hold_id: "h", expires_at: "2027-01-01T02:00:00Z", revoked_at: null, scope: "booking",
    client: { id: "c", studio_id: "st", archived_at: null, first_visit_isolated_at: "2026-12-31T23:59:00Z" },
  };
  it("resolves only a live booking session of an isolated new client", () => {
    expect(capabilityFromRow(row, now)).toMatchObject({ clientId: "c", holdId: "h" });
    expect(capabilityFromRow({ ...row, scope: "full" }, now)).toBeNull();
    expect(capabilityFromRow({ ...row, revoked_at: "2026-12-31T23:59:30Z" }, now)).toBeNull();
    expect(capabilityFromRow({ ...row, expires_at: "2026-12-31T23:00:00Z" }, now)).toBeNull();
    expect(capabilityFromRow({ ...row, client: { ...row.client, first_visit_isolated_at: null } }, now)).toBeNull();
    expect(capabilityFromRow({ ...row, client: { ...row.client, studio_id: "other" } }, now)).toBeNull();
  });
});
