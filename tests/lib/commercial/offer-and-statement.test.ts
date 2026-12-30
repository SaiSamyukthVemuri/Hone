import { describe, expect, it } from "vitest";
import { ACCEPTED_PLAN_SQL } from "@/tests/fixtures/shared-texting-sql";
import { agreementFromRow, messageLabel, studioClass, type MessageState } from "@/lib/commercial/agreement";
import { ARRANGEMENT_KEYS, EMPTY_FORM, isPaid, lastFreeDay, offerFields, parseStudioForm, readForm, STEPS, stepOf, suggestSlug, type Offer, type StudioForm } from "@/lib/commercial/offer";
import { REGIONS } from "@/lib/commercial/regions";
import { agreementTerms, buildStatement, readStatement, type OfferReader } from "@/lib/commercial/statement";
import { PLANS } from "@/lib/subscriptions/plans";
import { buildStudioInvitationEmail } from "@/lib/email/templates/studio-invitation";

const NOW = new Date("2027-01-10T06:30:00Z"); // 9 January, 22:30 in Vancouver
const form = (over: Partial<StudioForm> = {}): StudioForm => ({
  ...EMPTY_FORM, name: "Example Studio", slug: "example-studio", ownerFirstName: "Test", ownerLastName: "Owner", ownerEmail: " Owner@Example.test ",
  country: "CA", region: "BC", timezone: "America/Vancouver", plan: "studio", arrangement: "complimentary", ...over,
});
const errors = (over: Partial<StudioForm>) => {
  const r = parseStudioForm(form(over), NOW);
  return r.ok ? {} : r.errors;
};
const offer = (over: Partial<Offer> = {}): Offer => ({ plan: "studio", practitioners: 3, receptionists: 1, arrangement: "complimentary", freeThrough: null, months: null, ...over });

describe("the form", () => {
  it("becomes the studio's details and the offer", () => {
    expect(parseStudioForm(form({ ownerPhone: "+1 555 0100", internalNotes: "  Met at a fair " }), NOW)).toEqual({
      ok: true,
      value: {
        details: {
          name: "Example Studio", slug: "example-studio", owner_first_name: "Test", owner_last_name: "Owner", owner_email: "owner@example.test",
          owner_phone: "+1 555 0100", business_country: "CA", region: "BC", address: null, timezone: "America/Vancouver", expected_go_live: null,
          acquisition_source: null, internal_notes: "Met at a fair", guided_setup: true,
        },
        offer: offer(),
      },
    });
  });

  it("names every missing answer at once, each in the step that asks for it", () => {
    const r = parseStudioForm(EMPTY_FORM, NOW);
    expect(r.ok).toBe(false);
    const missing = r.ok ? [] : (Object.keys(r.errors) as (keyof StudioForm)[]);
    expect(missing.sort()).toEqual(["arrangement", "country", "name", "ownerEmail", "ownerFirstName", "ownerLastName", "plan", "slug", "timezone"]);
    expect(stepOf("ownerEmail")).toBe(0);
    expect(STEPS[stepOf("plan")].key).toBe("plan");
    expect(STEPS[stepOf("freeThrough")].key).toBe("arrangement");
  });

  it("checks each answer", () => {
    expect(errors({ region: "NY" })).toHaveProperty("region");
    expect(errors({ country: "US", region: "BC" })).toHaveProperty("region");
    expect(errors({ country: "GB" })).toHaveProperty("country");
    expect(errors({ timezone: "Mars/Base" })).toHaveProperty("timezone");
    expect(errors({ slug: "Not A Slug" })).toHaveProperty("slug");
    expect(errors({ ownerEmail: "nobody" })).toHaveProperty("ownerEmail");
    expect(errors({ ownerPhone: "call me" })).toHaveProperty("ownerPhone");
    expect(errors({ expectedGoLive: "2027-02-30" })).toHaveProperty("expectedGoLive");
    expect(errors({ internalNotes: "x".repeat(4001) })).toHaveProperty("internalNotes");
    expect(errors({ arrangement: "founding" })).toHaveProperty("arrangement");
  });

  it("the last free day is judged by the studio's own calendar", () => {
    const free = (freeThrough: string) => errors({ arrangement: "free_until", freeThrough });
    expect(free("2027-01-09")).toEqual({});
    expect(free("2027-01-08")).toHaveProperty("freeThrough");
    expect(free("")).toHaveProperty("freeThrough");
    expect(free("2040-01-01")).toHaveProperty("freeThrough");
    const complimentary = parseStudioForm(form({ freeThrough: "2027-05-01" }), NOW);
    expect(complimentary.ok && complimentary.value.offer.freeThrough).toBeNull();
  });

  it("custom seats change the seats and never the plan's price", () => {
    const custom = parseStudioForm(form({ plan: "solo", customSeats: true, practitioners: "2", receptionists: "1" }), NOW);
    expect(custom.ok && custom.value.offer).toMatchObject({ plan: "solo", practitioners: 2, receptionists: 1 });
    expect(custom.ok && agreementTerms(custom.value.offer, true).list_price_minor).toBe(4900);
    expect(errors({ customSeats: true, practitioners: "0", receptionists: "51" })).toEqual({ practitioners: "Enter 1 to 50.", receptionists: "Enter 0 to 50." });
    const ignored = parseStudioForm(form({ plan: "solo", customSeats: false, practitioners: "9", receptionists: "9" }), NOW);
    expect(ignored.ok && ignored.value.offer).toMatchObject({ practitioners: 1, receptionists: 0 });
  });

  it("a saved form of any shape reads as a form, without unknown keys", () => {
    expect(readForm({ name: "Kept", guidedSetup: "yes", plan: 7, admin: true })).toEqual({ ...EMPTY_FORM, name: "Kept" });
    expect(readForm(null)).toEqual(EMPTY_FORM);
    expect(readForm(["name"])).toEqual(EMPTY_FORM);
  });

  it("suggests a booking link and lists every state and province", () => {
    expect(suggestSlug("  Élan & Co's Studio  ")).toBe("elan-and-cos-studio");
    expect([REGIONS.CA.length, REGIONS.US.length]).toEqual([13, 52]);
  });
});

const all = ARRANGEMENT_KEYS.filter((arrangement) => !isPaid(arrangement)).flatMap((arrangement) => (["solo", "studio"] as const).map((plan) => offer({
  arrangement, plan, practitioners: plan === "solo" ? 1 : 3, receptionists: plan === "solo" ? 0 : 1, freeThrough: arrangement === "free_until" ? "2027-06-30" : null,
})));
const flat = (o: Offer) => { const s = buildStatement(o, true); return [s.headline, ...s.rows.map((r) => r.label + ": " + r.value), ...s.sentences].join("\n"); };

describe("the agreement in words", () => {
  it.each(all)("$arrangement, $plan: nothing is due, no payment method, and no charge is promised", (o) => {
    const text = flat(o);
    expect(text).toContain("Due today: $0.00 USD");
    expect(text).toContain("Payment method: Not needed");
    expect(text).toMatch(/No (subscription )?payment or payment method is required\./);
    expect(text).toContain(o.plan === "solo" ? "Team: 1 practitioner, no receptionists" : "Team: Up to 3 practitioners, 1 receptionist");
    expect(text).not.toMatch(/undefined|null|NaN|exempt/i);
  });

  it("only free-until names a price, a last day and what happens after it", () => {
    const until = flat(offer({ arrangement: "free_until", freeThrough: "2027-06-30" }));
    expect(until).toContain("free through June 30, 2027");
    expect(until).toContain("$99 USD per month");
    expect(until).toContain("7 more days, through July 7, 2027");
    expect(until).toContain("You can still view, edit and export your records, and chart visits booked before the pause. Nothing is deleted.");
    for (const o of all.filter((x) => x.arrangement !== "free_until")) expect(flat(o)).not.toMatch(/\$[1-9]|through [A-Z]|pause/);
  });

  it("says what the Terms say about a paid plan, card payments and closing", () => {
    for (const o of all) {
      const text = flat(o);
      expect(text).toMatch(/only if you expressly agree to it and its billing terms|unless you expressly agree to the subscription and its billing terms/);
      expect(text).toContain("starts for your studio only after its owner accepts it in Hone and Hone switches it on.");
      expect(text).toContain("To close your account, email privacy@hone.care.");
    }
  });

  it.each([
    ["after_acceptance", "Hone's platform fee of 0.5% on eligible client payments starts for your studio only after its owner accepts it in Hone and Hone switches it on. Until then, Hone does not charge your studio this fee."],
    ["running", "Your studio also pays Hone's platform fee of 0.5% on eligible client payments, which its owner accepted. This offer does not change that fee."],
    ["exempt", "Your studio is exempt from Hone's platform fee of 0.5%. It neither accepts nor pays the fee, and can still take card payments."],
  ] as const)("an offer names the fee on client payments as it is for the studio: %s", (fee, sentence) => {
    const paid = offer({ arrangement: "one_dollar", months: 3 });
    for (const o of [...all, paid]) {
      const about = agreementTerms(o, true, "current", fee).statement.sentences.filter((s) => s.includes("0.5%"));
      expect(about).toEqual([`If your studio takes card payments from its own clients, Stripe's processing fees apply. ${sentence}`]);
    }
  });

  it("an agreement saved with older words keeps them", () => {
    const old = "Hone takes no fee on them today. Hone's fee of 0.5% can start only after you accept it in Hone.";
    expect(readStatement({ headline: "Free", rows: [], sentences: [old] })?.sentences).toEqual([old]);
  });

  it("names the page for choosing a plan only when an owner can choose one there", () => {
    const until = offer({ arrangement: "free_until", freeThrough: "2027-06-30" });
    const next = (planPage: boolean) => buildStatement(until, planPage).sentences.find((s) => s.startsWith("To continue"));
    expect(next(true)).toBe("To continue after June 30, 2027, choose a plan in Settings, Subscription, or write to hello@hone.care.");
    expect(next(false)).toBe("To continue after June 30, 2027, write to hello@hone.care.");
  });

  it("is read back whole or not at all", () => {
    const statement = buildStatement(offer(), true);
    expect(readStatement(JSON.parse(JSON.stringify(statement)))).toEqual(statement);
    expect(readStatement({ ...statement, rows: [{ label: "Plan" }] })).toBeNull();
    expect(readStatement(null)).toBeNull();
  });
});

describe("an offer with a price", () => {
  const paid = (over: Partial<Offer> = {}) => offer({ arrangement: "one_dollar", months: null, ...over });
  const words = (o: Offer, reader?: OfferReader) => { const s = buildStatement(o, true, reader); return [s.headline, ...s.rows.map((r) => r.label + ": " + r.value), ...s.sentences].join("\n"); };

  it("asks how long $1 lasts, and keeps the plan's own team", () => {
    expect(errors({ arrangement: "one_dollar" })).toEqual({ duration: "Choose how long the $1 price lasts." });
    expect(errors({ arrangement: "standard", customSeats: true, practitioners: "9", receptionists: "1" })).toHaveProperty("arrangement");
    const three = parseStudioForm(form({ arrangement: "one_dollar", duration: "3" }), NOW);
    expect(three.ok && agreementTerms(three.value.offer, true)).toMatchObject({ arrangement: "one_dollar", offer_months: 3, grace_days: 0, free_through: null, practitioner_limit: 3 });
  });

  it("names the later price and when it starts, before anybody accepts", () => {
    expect(buildStatement(paid({ months: 3 }), true).headline).toBe("Studio costs $1 USD per month for 3 months, then $99 USD per month, plus any tax that applies.");
    expect(words(paid({ months: 3 }))).toContain("Price after that: $99 USD per month, plus any tax that applies, from the fourth payment, 3 months after the first");
    expect(words(paid({ months: 1, plan: "solo", practitioners: 1, receptionists: 0 }))).toContain("$49 USD per month, plus any tax that applies, from the second payment, 1 month after the first");
    expect(words(paid({ months: 1 }))).toContain("By accepting, you agree that the price becomes $99 USD per month after 1 month. You can cancel before that.");
    const ongoing = words(paid());
    expect(ongoing).not.toMatch(/\$99|Price after that/);
    expect(ongoing).toContain("If you change to another plan, it ends and you pay the standard price of the new plan.");
    expect(words(paid({ arrangement: "standard" }))).not.toContain("$1");
  });

  it("tells each reader what happens to them, and never that accepting charges the card", () => {
    expect(words(paid())).toContain("Accepting does not charge you.");
    expect(words(paid())).toContain("New bookings and new charts open when the first payment goes through.");
    expect(words(paid(), "current")).toContain("You have 7 days after accepting to pay.");
    const subscriber = words(paid({ months: 3 }), "subscriber");
    expect(subscriber).toContain("Due today: Nothing. You pay this price at your next renewal.");
    expect(subscriber).not.toMatch(/add a card|7 days/);
    for (const reader of ["new", "current", "subscriber"] as const) expect(words(paid({ months: 1 }), reader)).not.toMatch(/undefined|null|NaN|—/);
  });
});

describe("the invitation email", () => {
  const mail = (o = offer(), studioName = "Glow & <Co>") => buildStudioInvitationEmail({ studioId: "11111111-1111-4111-8111-111111111111", studioName, ownerFirstName: "Test", statement: buildStatement(o, true), origin: "https://twin.example.test/" });

  it("says the same as the agreement, with one button to this studio's activation", () => {
    for (const o of all) {
      const { html, text, link } = mail(o, "Example Studio");
      expect(link).toBe("https://twin.example.test/accept-invitation?studio=11111111-1111-4111-8111-111111111111");
      expect(text).toContain("Activate my studio: " + link);
      expect(html.match(/Activate my studio/g)).toHaveLength(1);
      expect(html.split(link)).toHaveLength(2);
      const s = buildStatement(o, true);
      for (const part of [s.headline, ...s.sentences]) expect(text).toContain(part);
      for (const row of s.rows) expect(text).toContain(row.label + ": " + row.value);
      for (const part of ["https://twin.example.test/terms", "https://twin.example.test/privacy", "hello@hone.care"]) expect([html.includes(part), text.includes(part)]).toEqual([true, true]);
    }
  });

  it("escapes what the operator typed", () => {
    expect(mail().html).toContain("Glow &amp; &lt;Co&gt;");
    expect(mail().html).not.toContain("<Co>");
  });
});

describe("what a studio is to Hone", () => {
  const inForce = { plan: "studio" as const, arrangement: "free_until" as const, freeThrough: "2027-06-30" };
  it("a paid plan wins, an old studio is named as one, and a failed read is never shown as either", () => {
    expect(studioClass({ paidPlan: "solo", inForce, open: null }).label).toBe("Solo, paid");
    expect(studioClass({ paidPlan: null, inForce, open: null }).label).toBe("Studio, free through June 30, 2027");
    expect(studioClass({ paidPlan: null, inForce: null, open: { state: "sent" } }).label).toBe("Waiting for the owner");
    expect(studioClass({ paidPlan: null, inForce: null, open: null }).label).toBe("Existing studio, no subscription");
    expect(studioClass(null).key).toBe("unreadable");
  });

  it("an accepted price waits for its payment, and a paying studio shows $1 only while that price runs", () => {
    const dollar = { plan: "solo" as const, arrangement: "one_dollar" as const, freeThrough: null, months: 1 as const };
    expect(studioClass({ paidPlan: null, inForce: dollar, open: null }).label).toBe("Solo, waiting for payment");
    const label = (days: number, months: 1 | null = 1) => studioClass({ paidPlan: "solo", inForce: { ...dollar, months, acceptedAt: new Date(Date.now() - days * 86_400_000).toISOString() }, open: null }).label;
    expect([label(3), label(40), label(400, null)]).toEqual(["Solo, $1 per month", "Solo, paid", "Solo, $1 per month"]);
    expect(studioClass({ paidPlan: "studio", inForce: { ...dollar, acceptedAt: new Date().toISOString() }, open: null }).label).toBe("Studio, paid");
  });

  it("never calls a sent email delivered, and says why one was not sent", () => {
    const states: MessageState[] = ["pending", "sending", "sent", "delivered", "failed", "bounced", "uncertain"];
    expect(new Set(states.map((state) => messageLabel({ state, errorCode: null }).label)).size).toBe(7);
    expect(messageLabel({ state: "sent", errorCode: null }).detail).toContain("not confirmed");
    expect(messageLabel({ state: "failed", errorCode: "recipient_not_allowed" }).detail).toContain("approved test addresses");
    expect(messageLabel({ state: "failed", errorCode: "some_new_code" }).detail).not.toContain("some_new_code");
  });

  it("can read the accepted studio offer created by the texting fixture in the directory", () => {
    const raw = ACCEPTED_PLAN_SQL.match(/'(\{[^']+\})'::jsonb/)?.[1];
    expect(raw).toBeDefined();
    const statement: unknown = JSON.parse(raw!);
    const row = { id: "a", version: 1, state: "accepted", plan: "studio", practitioner_limit: 3, receptionist_limit: 1, arrangement: "complimentary", statement };
    expect(agreementFromRow(row)).toMatchObject({ state: "accepted", plan: "studio", arrangement: "complimentary" });
    expect(agreementFromRow({ ...row, statement: { rows: [], sentences: [] } })).toBeNull();
  });

  it("refuses a stored agreement it does not know", () => {
    const row = { id: "a", version: 1, state: "sent", plan: "studio", practitioner_limit: 3, receptionist_limit: 1, arrangement: "complimentary", statement: buildStatement(offer(), true), grace_days: 7 };
    expect(agreementFromRow(row)).toMatchObject({ plan: "studio", freeThrough: null });
    expect(agreementFromRow({ ...row, arrangement: "founding" })).toBeNull();
    expect(agreementFromRow({ ...row, statement: {} })).toBeNull();
  });
});

describe("reusing an offer", () => {
  it("copies plan, team and arrangement, and marks a team that differs from the plan", () => {
    expect(offerFields({ plan: "solo", practitioners: 1, receptionists: PLANS.solo.receptionistLimit, arrangement: "complimentary", freeThrough: null }))
      .toEqual({ plan: "solo", customSeats: PLANS.solo.practitionerLimit !== 1, practitioners: "1", receptionists: String(PLANS.solo.receptionistLimit), arrangement: "complimentary", freeThrough: "", duration: "" });
    expect(offerFields({ plan: "studio", practitioners: 3, receptionists: 1, arrangement: "one_dollar", freeThrough: null, months: null })).toMatchObject({ customSeats: false, duration: "ongoing" });
    expect(offerFields({ plan: "solo", practitioners: 9, receptionists: 0, arrangement: "free_until", freeThrough: "2027-01-31" })).toMatchObject({ customSeats: true, freeThrough: "2027-01-31" });
  });
  it("turns a number of days into the last free day, in the studio's own timezone", () => {
    const late = new Date("2026-12-24T03:00:00Z");
    expect(lastFreeDay("30", "America/Toronto", late)).toBe("2027-01-22");
    expect(lastFreeDay("30", "UTC", late)).toBe("2027-01-23");
    for (const bad of ["", "0", "-3", "1.5", "9999"]) expect(lastFreeDay(bad, "UTC", late)).toBeNull();
    expect(lastFreeDay("30", "", late)).toBeNull();
  });
});
