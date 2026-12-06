import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const identity = {
  practitioner: { id: "prac-1", role: "owner" as string, active: true },
  studio: { id: "studio-1", timezone: "America/Toronto" },
};

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: identity.practitioner,
    studio: identity.studio,
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: async () => {} }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));

const settlements = vi.hoisted(() => ({
  load: { ok: true, byAppointmentId: new Map() } as unknown,
}));
vi.mock("@/lib/billing/appointment-settlement", () => ({
  getAppointmentSettlements: async () => settlements.load,
}));

const inserted: Array<Record<string, unknown>> = [];

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.insert = (payload: Record<string, unknown>) => {
        if (table === "payment_charge_attempts") inserted.push(payload);
        return {
          select: () => ({
            single: async () => ({ data: { id: "attempt-new" }, error: null }),
          }),
        };
      };
      const chain = () => q;
      q.select = chain;
      q.eq = chain;
      q.maybeSingle = async () => ({ data: null, error: null });
      return q;
    },
  }),
}));

const ELIGIBLE = {
  eligible: true as const,
  session: {
    id: "sess-1",
    modality: "electrolysis",
    startedAt: null,
    endedAt: null,
    pricePaidCents: null,
  },
  appointment: { id: "appt-1", status: "completed", startsAt: null },
  client: { id: "client-SERVER", name: "Test Client" },
  card: { id: "card-SERVER", brand: "visa", last4: "4242", expMonth: 1, expYear: 2030 },
  cardAuthorization: {
    signatureId: "sig-SERVER",
    templateVersion: 1,
    signedAt: "2026-01-01T00:00:00.000Z",
  },
  stripeAccountId: "acct_SERVER",
  stripeCustomerId: "cus_SERVER",
  stripePaymentMethodId: "pm_SERVER",
  existingAttempts: [],
  jurisdiction: { country: "CA", currency: "cad" },
};

let eligibility: unknown = ELIGIBLE;

vi.mock("@/lib/billing/session-payment-eligibility", () => ({
  getSessionPaymentEligibility: async () => eligibility,
}));

let referenceLoad: unknown = {
  ok: true,
  result: {
    kind: "resolved",
    amountCents: 12_000,
    source: "service_price",
    serviceName: "Electrolysis 60 min",
    durationMinutes: 60,
    customPricingNote: null,
  },
  appointmentId: "appt-1",
};

vi.mock("@/lib/billing/authoritative-session-payment", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    getAuthoritativeSessionPaymentAmount: async () => referenceLoad,
  };
});

const { prepareSessionPaymentChargeAction } = await import(
  "@/app/(app)/clients/[id]/sessions/[sessionId]/payment-actions"
);

type FormFields = {
  expected?: string;
  final?: string;
  reason?: string;
  note?: string;
  session?: string;
  shownCurrency?: string | null;
};

function form(fields: FormFields = {}): FormData {
  const fd = new FormData();
  fd.set("session_id", fields.session ?? "sess-1");
  fd.set("expected_amount_cents", fields.expected ?? "12000");
  if (fields.shownCurrency !== null) fd.set("expected_currency", fields.shownCurrency ?? "cad");
  if (fields.final !== undefined) fd.set("final_amount_dollars", fields.final);
  if (fields.reason !== undefined) fd.set("adjustment_reason", fields.reason);
  if (fields.note !== undefined) fd.set("internal_note", fields.note);
  return fd;
}

beforeEach(() => {
  inserted.length = 0;
  identity.practitioner = { id: "prac-1", role: "owner", active: true };
  eligibility = ELIGIBLE;
  referenceLoad = {
    ok: true,
    result: {
      kind: "resolved",
      amountCents: 12_000,
      source: "service_price",
      serviceName: "Electrolysis 60 min",
      durationMinutes: 60,
      customPricingNote: null,
    },
    appointmentId: "appt-1",
  };
});
afterEach(() => {
  vi.clearAllMocks();
});

describe("A · final equals the current reference", () => {
  it("prepares at the reference amount with no adjustment reason", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "120.00" }),
    );
    expect(res.ok).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].amount_cents).toBe(12_000);
    expect(inserted[0].internal_note).toBeNull();
  });

  it("leaves every payment lineage field server-derived", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "120.00" }),
    );
    expect(res.ok).toBe(true);
    expect(inserted[0]).toMatchObject({
      studio_id: "studio-1",
      client_id: "client-SERVER",
      created_by_practitioner_id: "prac-1",
      client_payment_method_id: "card-SERVER",
      card_authorization_signature_id: "sig-SERVER",
      stripe_account_id: "acct_SERVER",
      stripe_customer_id: "cus_SERVER",
      stripe_payment_method_id: "pm_SERVER",
      charge_reason: "session_payment",
      status: "ready",
      currency: "cad",
    });
  });

  it("a non-owner can no longer prepare a charge at all (HON-44, Sam decision 12: card charges are owner-only)", async () => {
    identity.practitioner = { id: "prac-2", role: "practitioner", active: true };
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "120.00" }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });
});

describe("B · owner-authored discount", () => {
  it("persists $100 against a $120 reference", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "100.00", reason: "Client discount" }),
    );
    expect(res.ok).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].amount_cents).toBe(10_000);
  });

  it("preserves the reference, the final and the reason as audit context", async () => {
    await prepareSessionPaymentChargeAction(
      form({ final: "100.00", reason: "Client discount" }),
    );
    const note = String(inserted[0].internal_note);
    expect(note).toContain("$120.00");
    expect(note).toContain("$100.00");
    expect(note).toContain("Client discount");
  });
});

describe("C · owner-authored add-on", () => {
  it("persists $145 against a $120 reference", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "145.00", reason: "Aftercare product" }),
    );
    expect(res.ok).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].amount_cents).toBe(14_500);
  });

  it("writes exactly the known columns — no itemisation is smuggled in", async () => {
    await prepareSessionPaymentChargeAction(
      form({ final: "145.00", reason: "Aftercare product" }),
    );
    expect(inserted).toHaveLength(1);
    expect(Object.keys(inserted[0]).sort()).toEqual(
      [
        "amount_cents",
        "appointment_id",
        "card_authorization_signature_id",
        "charge_reason",
        "client_id",
        "client_payment_method_id",
        "created_by_practitioner_id",
        "currency",
        "internal_note",
        "session_id",
        "status",
        "stripe_account_id",
        "stripe_customer_id",
        "stripe_livemode",
        "stripe_payment_method_id",
        "studio_id",
      ].sort(),
    );
  });
});

describe("D · changed amount with no reason", () => {
  it("rejects and inserts nothing", async () => {
    const res = await prepareSessionPaymentChargeAction(form({ final: "100.00" }));
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });

  it("rejects a whitespace-only reason", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "100.00", reason: "   " }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });
});

describe("E · non-owner direct post of a changed amount", () => {
  it("rejects and inserts nothing", async () => {
    identity.practitioner = { id: "prac-2", role: "practitioner", active: true };
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "100.00", reason: "Client discount" }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });

  it("cannot be unlocked by a forged is_owner field", async () => {
    identity.practitioner = { id: "prac-2", role: "practitioner", active: true };
    const fd = form({ final: "100.00", reason: "Client discount" });
    fd.set("is_owner", "true");
    fd.set("isOwner", "true");
    fd.set("practitioner_role", "owner");
    const res = await prepareSessionPaymentChargeAction(fd);
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });

  it("rejects an upward adjustment by a non-owner too", async () => {
    identity.practitioner = { id: "prac-2", role: "practitioner", active: true };
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "145.00", reason: "Aftercare product" }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });
});

describe("F · the displayed reference no longer matches the current one", () => {
  beforeEach(() => {
    referenceLoad = {
      ok: true,
      result: {
        kind: "resolved",
        amountCents: 13_000,
        source: "service_price",
        serviceName: "Electrolysis 60 min",
        durationMinutes: 60,
        customPricingNote: null,
      },
      appointmentId: "appt-1",
    };
  });

  it("rejects an unchanged final of $120 against a moved reference", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ expected: "12000", final: "120.00" }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });

  it("rejects a custom final of $100 against a moved reference", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ expected: "12000", final: "100.00", reason: "Client discount" }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });

  it("rejects a missing expected reference outright", async () => {
    const fd = form({ final: "130.00" });
    fd.delete("expected_amount_cents");
    const res = await prepareSessionPaymentChargeAction(fd);
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });
});

describe("G · strict final-amount parsing", () => {
  const REJECTED = [
    ["blank", ""],
    ["whitespace", "   "],
    ["negative", "-100"],
    ["negative decimal", "-0.01"],
    ["NaN", "NaN"],
    ["Infinity", "Infinity"],
    ["-Infinity", "-Infinity"],
    ["scientific notation", "1e2"],
    ["uppercase scientific", "1E2"],
    ["hexadecimal", "0x64"],
    ["three decimals", "12.345"],
    ["rounding bait", "10.999"],
    ["trailing dot", "120."],
    ["leading dot", ".50"],
    ["double dot", "1.2.3"],
    ["stray comma", "1,20.00"],
    ["comma only", ",100"],
    ["letters", "one hundred"],
    ["units suffix", "100 dollars"],
    ["plus sign", "+100"],
    ["above ceiling", "2000.01"],
    ["far above ceiling", "999999999"],
    ["unsafe magnitude", "9007199254740993"],
  ] as const;

  for (const [label, raw] of REJECTED) {
    it(`rejects ${label} (${JSON.stringify(raw)}) and inserts nothing`, async () => {
      const res = await prepareSessionPaymentChargeAction(
        form({ final: raw, reason: "Client discount" }),
      );
      expect(res.ok).toBe(false);
      expect(inserted).toHaveLength(0);
    });
  }

  it("rejects a missing final_amount_dollars field outright", async () => {
    const res = await prepareSessionPaymentChargeAction(form({}));
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });

  const ACCEPTED: Array<[string, string, number]> = [
    ["bare integer", "120", 12_000],
    ["one decimal", "120.5", 12_050],
    ["two decimals", "120.50", 12_050],
    ["dollar sign", "$120.00", 12_000],
    ["exactly the ceiling", "2000.00", 200_000],
  ];

  for (const [label, raw, cents] of ACCEPTED) {
    it(`accepts ${label} (${JSON.stringify(raw)}) as ${cents} cents`, async () => {
      referenceLoad = {
        ok: true,
        result: {
          kind: "resolved",
          amountCents: cents,
          source: "service_price",
          serviceName: "Electrolysis 60 min",
          durationMinutes: 60,
          customPricingNote: null,
        },
        appointmentId: "appt-1",
      };
      const res = await prepareSessionPaymentChargeAction(
        form({ expected: String(cents), final: raw }),
      );
      expect(res.ok).toBe(true);
      expect(inserted[0].amount_cents).toBe(cents);
    });
  }

  it("never rounds a third decimal into an accepted amount", async () => {
    await prepareSessionPaymentChargeAction(
      form({ final: "10.999", reason: "Client discount" }),
    );
    expect(inserted).toHaveLength(0);
  });

  it("produces exactly 1010 cents for a float-hostile amount", async () => {
    referenceLoad = {
      ok: true,
      result: {
        kind: "resolved",
        amountCents: 1_010,
        source: "service_price",
        serviceName: "Electrolysis 60 min",
        durationMinutes: 60,
        customPricingNote: null,
      },
      appointmentId: "appt-1",
    };
    const res = await prepareSessionPaymentChargeAction(
      form({ expected: "1010", final: "10.10" }),
    );
    expect(res.ok).toBe(true);
    expect(inserted[0].amount_cents).toBe(1_010);
  });
});

describe("zero final charge", () => {
  it("creates no attempt and says so calmly", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "0.00", reason: "Comped" }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
    expect(res.ok === false && res.error).toMatch(/No charge is required/i);
  });

  it("treats a bare 0 the same way", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "0", reason: "Comped" }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
    expect(res.ok === false && res.error).toMatch(/No charge is required/i);
  });
});

describe("H · lineage cannot be substituted through the form", () => {
  it("ignores forged studio, client, card, practitioner and stripe fields", async () => {
    const fd = form({ final: "100.00", reason: "Client discount" });
    fd.set("studio_id", "studio-ATTACKER");
    fd.set("client_id", "client-ATTACKER");
    fd.set("practitioner_id", "prac-ATTACKER");
    fd.set("created_by_practitioner_id", "prac-ATTACKER");
    fd.set("client_payment_method_id", "card-ATTACKER");
    fd.set("card_authorization_signature_id", "sig-ATTACKER");
    fd.set("stripe_account_id", "acct_ATTACKER");
    fd.set("stripe_customer_id", "cus_ATTACKER");
    fd.set("stripe_payment_method_id", "pm_ATTACKER");
    fd.set("appointment_id", "appt-ATTACKER");
    fd.set("currency", "usd");
    fd.set("status", "succeeded");
    fd.set("amount_cents", "1");

    const res = await prepareSessionPaymentChargeAction(fd);
    expect(res.ok).toBe(true);
    expect(inserted[0]).toMatchObject({
      studio_id: "studio-1",
      client_id: "client-SERVER",
      created_by_practitioner_id: "prac-1",
      client_payment_method_id: "card-SERVER",
      card_authorization_signature_id: "sig-SERVER",
      stripe_account_id: "acct_SERVER",
      stripe_customer_id: "cus_SERVER",
      stripe_payment_method_id: "pm_SERVER",
      appointment_id: "appt-1",
      currency: "cad",
      status: "ready",
      amount_cents: 10_000,
    });
  });
});

describe("a custom total does not unlock a non-chargeable session", () => {
  it("a free service still prepares nothing", async () => {
    referenceLoad = {
      ok: true,
      result: { kind: "free", serviceName: "Consultation", durationMinutes: 15 },
      appointmentId: "appt-1",
    };
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "145.00", reason: "Aftercare product" }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });

  it("an unresolved price still prepares nothing", async () => {
    referenceLoad = {
      ok: true,
      result: { kind: "missing_price", serviceName: "Electrolysis 60 min" },
      appointmentId: "appt-1",
    };
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "145.00", reason: "Aftercare product" }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });

  it("a failed pricing read still prepares nothing", async () => {
    referenceLoad = { ok: false, failure: { kind: "read_failed", stage: "session" } };
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "145.00", reason: "Aftercare product" }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });

  it("an ineligible session still prepares nothing", async () => {
    eligibility = {
      eligible: false,
      blockingReasons: ["No card on file."],
      session: null,
      appointment: null,
      client: null,
      card: null,
      cardAuthorization: null,
      existingAttempts: [],
    };
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "145.00", reason: "Aftercare product" }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });
});

describe("adjustment audit context and the internal note share one column", () => {
  it("preserves an independent note alongside the adjustment context", async () => {
    await prepareSessionPaymentChargeAction(
      form({
        final: "100.00",
        reason: "Client discount",
        note: "Client mentioned skin sensitivity.",
      }),
    );
    const note = String(inserted[0].internal_note);
    expect(note).toContain("Client mentioned skin sensitivity.");
    expect(note).toContain("$120.00");
    expect(note).toContain("$100.00");
    expect(note).toContain("Client discount");
  });

  it("rejects rather than truncating when the two cannot both fit", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({
        final: "100.00",
        reason: "Client discount",
        note: "x".repeat(1000),
      }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });

  const INVISIBLE_ONLY_REASONS: Array<[string, string]> = [
    ["U+200B zero width space", "\u200B"],
    ["U+200C + U+200D", "\u200C\u200D"],
    ["U+2060 word joiner", "\u2060"],
    ["spaces around zero-width", "  \u200B  "],
    ["U+0000 NUL", "\u0000"],
    ["combining marks only", "\u0301\u0308"],
    ["bidi isolate only", "\u2066\u2069"],
  ];

  for (const [label, reason] of INVISIBLE_ONLY_REASONS) {
    it(`refuses a direct post whose reason is only ${label}`, async () => {
      const res = await prepareSessionPaymentChargeAction(
        form({ final: "100.00", reason }),
      );
      expect(res.ok).toBe(false);
      expect(inserted).toHaveLength(0);
    });
  }

  it("still accepts a real reason, so the guard is not simply refusing everything", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "100.00", reason: "Client discount" }),
    );
    expect(res.ok).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].amount_cents).toBe(10_000);
    expect(String(inserted[0].internal_note)).toContain("Client discount");
  });

  it("still accepts a non-English reason", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "100.00", reason: "R\u00E9duction client" }),
    );
    expect(res.ok).toBe(true);
    expect(String(inserted[0].internal_note)).toContain("R\u00E9duction client");
  });

  it("leaves the unchanged-amount path free of any reason requirement", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "120.00", reason: "\u200B" }),
    );
    expect(res.ok).toBe(true);
    expect(inserted[0].amount_cents).toBe(12_000);
    expect(inserted[0].internal_note).toBeNull();
  });

  const BLANK_FILLER_REASONS: Array<[string, string]> = [
    ["U+2800 braille pattern blank", "\u2800"],
    ["U+3164 hangul filler", "\u3164"],
    ["U+FFA0 halfwidth hangul filler", "\uFFA0"],
    ["U+115F + U+1160 hangul fillers", "\u115F\u1160"],
    ["fillers mixed with zero-width", "\u200B\u2800\u200D"],
    ["a bare emoji", "\u{1F642}"],
    ["a bare hyphen", "-"],
  ];

  for (const [label, reason] of BLANK_FILLER_REASONS) {
    it(`refuses a direct post whose reason is only ${label}`, async () => {
      const res = await prepareSessionPaymentChargeAction(
        form({ final: "100.00", reason }),
      );
      expect(res.ok).toBe(false);
      expect(inserted).toHaveLength(0);
    });
  }

  it("still accepts a real reason, so the filler guard is not refusing everything", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "100.00", reason: "Client discount" }),
    );
    expect(res.ok).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].amount_cents).toBe(10_000);
    expect(String(inserted[0].internal_note)).toContain("Client discount");
  });

  it("accepts real words carrying an emoji, and stores the emoji intact", async () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "100.00", reason: `Courtesy ${family}` }),
    );
    expect(res.ok).toBe(true);
    expect(String(inserted[0].internal_note)).toContain(family);
  });

  const NFKC_SYMBOL_REASONS: Array<[string, string]> = [
    ["U+2122 trade mark sign", "\u2122"],
    ["U+2116 numero sign", "\u2116"],
    ["U+2103 degree celsius", "\u2103"],
    ["U+33D2 square log", "\u33D2"],
  ];

  for (const [label, reason] of NFKC_SYMBOL_REASONS) {
    it(`refuses a direct post whose reason is only ${label}`, async () => {
      const res = await prepareSessionPaymentChargeAction(
        form({ final: "100.00", reason }),
      );
      expect(res.ok).toBe(false);
      expect(inserted).toHaveLength(0);
    });
  }

  it("accepts a real reason that merely CONTAINS a compatibility symbol", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "100.00", reason: "Client discount \u2122" }),
    );
    expect(res.ok).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].amount_cents).toBe(10_000);
    expect(String(inserted[0].internal_note)).toContain("Client discount \u2122");
  });

  it("bounds the adjustment reason itself", async () => {
    const res = await prepareSessionPaymentChargeAction(
      form({ final: "100.00", reason: "y".repeat(5000) }),
    );
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });
});

describe("prepare refuses a visit that already has an attested outcome", () => {
  const settled = (method: string) => ({
    ok: true,
    byAppointmentId: new Map([
      [
        "appt-1",
        {
          id: "s-1",
          appointmentId: "appt-1",
          method,
          amountCents: 4500,
          quotedAmountCents: 4500,
          recordedAt: "2026-08-24T00:00:00Z",
          supersedesId: null,
        },
      ],
    ]),
  });

  afterEach(() => {
    settlements.load = { ok: true, byAppointmentId: new Map() };
  });

  it("creates NO attempt when the visit was recorded as paid in cash", async () => {
    settlements.load = settled("paid_cash");
    const before = inserted.length;
    const r = await prepareSessionPaymentChargeAction(form({ final: "120.00" }));
    expect(r.ok).toBe(false);
    expect(inserted.length).toBe(before);
    if (!r.ok) expect(r.error).toMatch(/already has a recorded outcome/);
  });

  it("still allows a charge when the visit is only recorded as still owing", async () => {
    settlements.load = settled("still_owes");
    const before = inserted.length;
    const r = await prepareSessionPaymentChargeAction(form({ final: "120.00" }));
    expect(r.ok).toBe(true);
    expect(inserted.length).toBe(before + 1);
  });
});

describe("P1-C · the prepared attempt carries the jurisdiction's currency", () => {
  it("a US/usd eligible session inserts usd", async () => {
    eligibility = { ...ELIGIBLE, jurisdiction: { country: "US", currency: "usd" } };
    const res = await prepareSessionPaymentChargeAction(form({ final: "120.00", shownCurrency: "usd" }));
    expect(res.ok).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].currency).toBe("usd");
  });

  it("a CA/cad eligible session still inserts cad", async () => {
    const res = await prepareSessionPaymentChargeAction(form({ final: "120.00" }));
    expect(res.ok).toBe(true);
    expect(inserted[0].currency).toBe("cad");
  });

  it("a forged currency field cannot move a US studio to cad", async () => {
    eligibility = { ...ELIGIBLE, jurisdiction: { country: "US", currency: "usd" } };
    const fd = form({ final: "120.00", shownCurrency: "usd" });
    fd.set("currency", "cad");
    await prepareSessionPaymentChargeAction(fd);
    expect(inserted[0].currency).toBe("usd");
  });
});

describe("P1 #4369182087 · displayed currency must equal the verified jurisdiction currency", () => {
  const US = { country: "US", currency: "usd" };
  it("US studio, USD shown: prepared in usd (control)", async () => {
    eligibility = { ...ELIGIBLE, jurisdiction: US };
    const res = await prepareSessionPaymentChargeAction(form({ final: "120.00", shownCurrency: "usd" }));
    expect(res.ok).toBe(true);
    expect(inserted[0].currency).toBe("usd");
  });
  it("CA studio, CAD shown: prepared in cad (control)", async () => {
    const res = await prepareSessionPaymentChargeAction(form({ final: "120.00", shownCurrency: "cad" }));
    expect(res.ok).toBe(true);
    expect(inserted[0].currency).toBe("cad");
  });
  it.each([
    ["US studio but the page showed CAD (stale page / forged post)", US, "cad"],
    ["CA studio but the page showed USD", { country: "CA", currency: "cad" }, "usd"],
    ["no expected_currency posted", US, null],
    ["an empty expected_currency", US, ""],
    ["an unsupported currency", US, "eur"],
    ["upper-case code is not the contract", US, "USD"],
  ] as const)("%s: refused, nothing inserted", async (_l, jurisdiction, shown) => {
    eligibility = { ...ELIGIBLE, jurisdiction };
    const res = await prepareSessionPaymentChargeAction(form({ final: "120.00", shownCurrency: shown }));
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
    if (!res.ok) expect(res.error).toMatch(/currency shown for this charge no longer matches/i);
  });
  it("unknown / missing jurisdiction: eligibility refuses and nothing is inserted (never a CAD default)", async () => {
    eligibility = { eligible: false, blockingReasons: ["The studio's payment country and currency could not be verified. Refresh and try again."], existingAttempts: [] };
    const res = await prepareSessionPaymentChargeAction(form({ final: "120.00", shownCurrency: "cad" }));
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });
});
