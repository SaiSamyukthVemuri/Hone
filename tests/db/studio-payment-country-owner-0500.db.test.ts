import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, asUser, closePool, seedMember, seedSession, seedStudio, type SeededStudio } from "./helpers/harness";

// HON-90 / 0500. The owner sets the studio's country and client currency. Every studio here is seeded WITHOUT a
// jurisdiction, so the first save is the owner's own.
afterAll(async () => {
  await closePool();
});

const rid = () => randomUUID().replace(/-/g, "").slice(0, 14);
const studio = (label: string) => seedStudio(`c500-${label}`, { verifiedPaymentJurisdiction: false });

async function raw(table: string, row: Record<string, unknown>): Promise<void> {
  const cols = Object.keys(row);
  await adminTx(async (q) => {
    await q(`set local session_replication_role = replica`);
    await q(
      `insert into public.${table} (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
      cols.map((c) => row[c]),
    );
  });
}

const SET = `select * from public.set_studio_payment_country_as_owner($1,$2,$3,$4)`;
const DISPLAY = `select * from public.get_studio_payment_country_display($1)`;

async function save(userId: string, studioId: string, expected: string | null, country: string, confirmed = false) {
  const r = await asUser(userId, (q) => q(SET, [studioId, expected, country, confirmed]));
  return r.rows[0] as { out_result: string; out_payment_country: string | null; out_payment_currency: string | null };
}
async function display(userId: string, studioId: string) {
  return (await asUser(userId, (q) => q(DISPLAY, [studioId]))).rows;
}
async function jurisdiction(studioId: string) {
  return (await adminQuery(
    `select payment_country, payment_currency, source from public.studio_payment_jurisdictions where studio_id=$1`, [studioId],
  )).rows[0];
}
async function audit(studioId: string) {
  return (await adminQuery(
    `select from_country, to_country, to_currency, actor, prices_acknowledged
       from public.studio_payment_jurisdiction_changes where studio_id=$1 order by created_at, id`, [studioId],
  )).rows;
}
async function rejection(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { return (e as Error).message; }
  throw new Error("expected the statement to be refused");
}
async function receptionist(s: SeededStudio): Promise<string> {
  const user = randomUUID();
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [user, `desk-${user.slice(0, 8)}@harness.local`]);
  await adminQuery(
    `insert into public.studio_receptionists (studio_id, user_id, display_name, active) values ($1, $2, 'Front desk', true)`,
    [s.studioId, user],
  );
  return user;
}
async function pricedService(s: SeededStudio): Promise<void> {
  await adminQuery(
    `insert into public.services (studio_id,name,default_duration_minutes,active,modality,price_cents)
     values ($1,'Consultation',30,true,'consultation',8000)`,
    [s.studioId],
  );
}
async function bind(s: SeededStudio, live: boolean, country: string | null): Promise<void> {
  await raw("studio_payment_settings", {
    studio_id: s.studioId, stripe_account_id: `acct_${live ? "L" : "T"}${rid()}`, stripe_livemode: live,
    stripe_account_status: "enabled", stripe_account_country: country,
  });
}
async function settlement(s: SeededStudio, currency: string): Promise<void> {
  await raw("appointment_settlements", {
    studio_id: s.studioId, appointment_id: randomUUID(), method: "paid_cash", amount_cents: 4500,
    recorded_by_practitioner_id: s.practitionerId, currency,
  });
}
async function collectionOn(s: SeededStudio): Promise<void> {
  await raw("studio_tax_settings", {
    studio_id: s.studioId, version: 1, created_by_kind: "owner", created_by_practitioner_id: s.practitionerId,
    effective_from: "2027-01-01", tax_point: "visit_date", late_cancellation_fee_taxed: false, no_show_fee_taxed: false,
    rules_confirmed_by: "Studio owner", rules_confirmed_on: "2027-01-01", rules_reference: "owner-responsibility-v1",
    rules_recorded_by_user_id: s.userId, collection: "on", collection_confirmed_by_practitioner_id: s.practitionerId,
    collection_confirmed_at: new Date().toISOString(),
  });
}

describe("0500 grants", () => {
  it("only authenticated can run the two commands, and no app role can run the helpers", async () => {
    const r = await adminQuery(
      `select f, r, has_function_privilege(r, f, 'execute') as ok
         from unnest(array['public.get_studio_payment_country_display(uuid)',
                           'public.set_studio_payment_country_as_owner(uuid,text,text,boolean)',
                           'public.studio_payment_trace(uuid)',
                           'public.studio_has_configured_prices(uuid)']) f,
              unnest(array['anon','authenticated','service_role']) r`,
    );
    const granted = r.rows.filter((x) => x.ok).map((x) => `${x.f}:${x.r}`).sort();
    expect(granted).toEqual([
      "public.get_studio_payment_country_display(uuid):authenticated",
      "public.set_studio_payment_country_as_owner(uuid,text,text,boolean):authenticated",
    ]);
  });
});

describe("0500 who may set the country", () => {
  it("the owner initializes a studio with no history, audited as the owner, with currency from the country", async () => {
    const s = await studio("owner");
    expect(await display(s.userId, s.studioId)).toEqual([{ payment_country: null, payment_currency: null, has_prices: false, change_blocked: null }]);
    expect(await save(s.userId, s.studioId, null, "US")).toEqual({ out_result: "initialized", out_payment_country: "US", out_payment_currency: "usd" });
    expect(await jurisdiction(s.studioId)).toEqual({ payment_country: "US", payment_currency: "usd", source: "operator" });
    expect(await audit(s.studioId)).toEqual([
      { from_country: null, to_country: "US", to_currency: "usd", actor: `owner:${s.practitionerId}`, prices_acknowledged: false },
    ]);
    expect(await display(s.userId, s.studioId)).toEqual([{ payment_country: "US", payment_currency: "usd", has_prices: false, change_blocked: null }]);
  });

  it("a practitioner of the studio is refused and sees nothing", async () => {
    const s = await studio("colleague");
    const member = await seedMember(s, "c500-colleague");
    expect((await save(member.userId, s.studioId, null, "CA")).out_result).toBe("not_owner");
    expect(await display(member.userId, s.studioId)).toEqual([]);
    expect(await jurisdiction(s.studioId)).toBeUndefined();
  });

  it("a receptionist of the studio is refused before any read and sees nothing", async () => {
    const s = await studio("desk");
    const desk = await receptionist(s);
    expect(await rejection(save(desk, s.studioId, null, "CA"))).toMatch(/Inactive practitioners cannot edit sessions/);
    expect(await display(desk, s.studioId)).toEqual([]);
    expect(await jurisdiction(s.studioId)).toBeUndefined();
  });

  it("the owner of another studio is refused and sees nothing", async () => {
    const a = await studio("cross-a");
    const b = await studio("cross-b");
    expect(await rejection(save(a.userId, b.studioId, null, "CA"))).toMatch(/Inactive practitioners cannot edit sessions/);
    expect(await display(a.userId, b.studioId)).toEqual([]);
    expect(await jurisdiction(b.studioId)).toBeUndefined();
  });

  it("refuses a country it does not offer", async () => {
    const s = await studio("invalid");
    for (const country of ["GB", "", "cad"]) {
      expect((await save(s.userId, s.studioId, null, country)).out_result).toBe("invalid_input");
    }
    expect(await jurisdiction(s.studioId)).toBeUndefined();
  });
});

describe("0500 saving and changing", () => {
  it("is a compare-and-set on the country the page showed", async () => {
    const s = await studio("cas");
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("initialized");
    expect((await save(s.userId, s.studioId, null, "US")).out_result).toBe("stale");
    expect((await save(s.userId, s.studioId, "US", "US")).out_result).toBe("stale");
    expect((await save(s.userId, s.studioId, "CA", "CA")).out_result).toBe("unchanged");
    expect((await save(s.userId, s.studioId, "CA", "US")).out_result).toBe("changed");
    expect(await jurisdiction(s.studioId)).toMatchObject({ payment_country: "US", payment_currency: "usd" });
    expect((await audit(s.studioId)).map((a) => [a.from_country, a.to_country])).toEqual([[null, "CA"], ["CA", "US"]]);
  });

  it("requires the owner to confirm existing prices, on the first save and on a change", async () => {
    const s = await studio("prices");
    await pricedService(s);
    expect((await display(s.userId, s.studioId))[0]).toMatchObject({ has_prices: true });
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("prices_unconfirmed");
    expect(await jurisdiction(s.studioId)).toBeUndefined();
    expect((await save(s.userId, s.studioId, null, "CA", true)).out_result).toBe("initialized");
    expect((await save(s.userId, s.studioId, "CA", "US")).out_result).toBe("prices_unconfirmed");
    expect((await save(s.userId, s.studioId, "CA", "US", true)).out_result).toBe("changed");
    expect((await audit(s.studioId)).map((a) => a.prices_acknowledged)).toEqual([true, true]);
  });

  it("refuses a change while tax collection is on", async () => {
    const s = await studio("tax-on");
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("initialized");
    await collectionOn(s);
    expect((await display(s.userId, s.studioId))[0]).toMatchObject({ change_blocked: "tax_collection_on" });
    expect((await save(s.userId, s.studioId, "CA", "US", true)).out_result).toBe("refused_tax_collection_on");
    expect(await jurisdiction(s.studioId)).toMatchObject({ payment_country: "CA" });
  });

  it("refuses a change once a Stripe account or money exists, and changes nothing", async () => {
    const acct = await studio("lock-account");
    expect((await save(acct.userId, acct.studioId, null, "CA")).out_result).toBe("initialized");
    await bind(acct, true, "CA");
    expect((await display(acct.userId, acct.studioId))[0]).toMatchObject({ change_blocked: "payment_account" });
    expect((await save(acct.userId, acct.studioId, "CA", "US", true)).out_result).toBe("refused_payment_account");

    const money = await studio("lock-money");
    expect((await save(money.userId, money.studioId, null, "CA")).out_result).toBe("initialized");
    await settlement(money, "cad");
    expect((await display(money.userId, money.studioId))[0]).toMatchObject({ change_blocked: "payment_history" });
    expect((await save(money.userId, money.studioId, "CA", "US", true)).out_result).toBe("refused_payment_history");
    expect(await jurisdiction(money.studioId)).toMatchObject({ payment_country: "CA", payment_currency: "cad" });
    expect(await audit(money.studioId)).toHaveLength(1);
  });
});

// Sam (16 Dec): a change is allowed only before any Stripe account, payment, financial history or tax collection.
// One row of each kind of financial history, as the studio's own currency, must lock the country.
const HISTORY: Record<string, (s: SeededStudio) => Promise<void>> = {
  "a card charge": (s) => raw("payment_charge_attempts", {
    studio_id: s.studioId, charge_reason: "no_show_fee", client_id: s.clientId, created_by_practitioner_id: s.practitionerId,
    appointment_id: randomUUID(), amount_cents: 5000, currency: "cad", status: "ready", stripe_livemode: false,
    stripe_account_id: `acct_T${rid()}`,
  }),
  "a booking-time card hold (deposit)": (s) => {
    const start = new Date("2027-02-01T15:00:00Z");
    return raw("pending_booking_payment_sessions", {
      token_hash: `tok_${rid()}`, studio_id: s.studioId, service_id: randomUUID(), client_id: s.clientId,
      requested_starts_at: start.toISOString(), requested_ends_at: new Date(start.getTime() + 3_600_000).toISOString(),
      requested_duration_minutes: 60, stripe_account_id: `acct_T${rid()}`, stripe_livemode: false, stripe_customer_id: `cus_${rid()}`,
    });
  },
  "a visit bill (invoice)": (s) => raw("visit_bills", {
    studio_id: s.studioId, appointment_id: randomUUID(), currency: "cad", total_cents: 8000,
    created_by_practitioner_id: s.practitionerId,
  }),
  "an external payment (receipt)": (s) => raw("visit_external_payments", {
    studio_id: s.studioId, appointment_id: randomUUID(), bill_id: randomUUID(), method: "paid_e_transfer", amount_cents: 4500,
    currency: "cad", state: "pending_confirmation", submission_id: randomUUID(), recorded_by_practitioner_id: s.practitionerId,
  }),
  "a cash settlement": (s) => settlement(s, "cad"),
  "a refund": (s) => raw("payment_refunds", {
    studio_id: s.studioId, attempt_id: randomUUID(), amount_cents: 500, currency: "cad", kind: "payment_reversal",
    reason: "Refund", status: "pending_stripe", source: "hone", submission_id: randomUUID(),
  }),
  "a refund under review": (s) => raw("payment_refund_reviews", {
    studio_id: s.studioId, attempt_id: randomUUID(), stripe_refund_id: `re_${rid()}`, stripe_refund_status: "pending",
    amount_cents: 500, currency: "cad", stripe_event_id: `evt_${rid()}`, stripe_event_created: 1, reason_code: "stuck_pending_24h",
  }),
  "collected tax": (s) => raw("sale_tax_lines", {
    studio_id: s.studioId, sale_kind: "settlement", sale_id: randomUUID(), studio_tax_id: randomUUID(), label: "GST",
    rate_milli_pct: 5000, pricing_mode: "exclusive", tax_date: "2027-01-01", taxable_cents: 8000, tax_cents: 400,
  }),
  "a paid amount recorded on a session": async (s) => {
    const { sessionId } = await seedSession(s);
    await adminQuery(`update public.sessions set price_paid_cents = 8000 where id = $1`, [sessionId]);
  },
};

describe("0500 decision 1: financial history locks the country", () => {
  it.each(Object.keys(HISTORY))("%s refuses a change and changes nothing", async (kind) => {
    const s = await studio(`hist-${rid()}`);
    expect((await save(s.userId, s.studioId, null, "CA", true)).out_result).toBe("initialized");
    await HISTORY[kind]!(s);
    expect((await display(s.userId, s.studioId))[0]).toMatchObject({ change_blocked: "payment_history" });
    expect((await save(s.userId, s.studioId, "CA", "US", true)).out_result).toBe("refused_payment_history");
    expect(await jurisdiction(s.studioId)).toMatchObject({ payment_country: "CA", payment_currency: "cad" });
    expect(await audit(s.studioId)).toHaveLength(1);
  });

  it("tax collection turned off with no tax collected no longer blocks a change", async () => {
    const s = await studio("tax-off");
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("initialized");
    await collectionOn(s);
    await raw("studio_tax_settings", {
      studio_id: s.studioId, version: 2, created_by_kind: "owner", created_by_practitioner_id: s.practitionerId,
      effective_from: "2027-01-01", tax_point: "visit_date", late_cancellation_fee_taxed: false, no_show_fee_taxed: false,
      rules_confirmed_by: "Studio owner", rules_confirmed_on: "2027-01-01", rules_reference: "owner-responsibility-v1",
      rules_recorded_by_user_id: s.userId, collection: "off",
    });
    expect((await display(s.userId, s.studioId))[0]).toMatchObject({ change_blocked: null });
    expect((await save(s.userId, s.studioId, "CA", "US")).out_result).toBe("changed");
  });
});

async function feeTiers(s: SeededStudio, noticeMode: "fixed" | "percent", sameDayMode: "fixed" | "percent"): Promise<void> {
  await raw("studio_cancellation_fee_rules", {
    studio_id: s.studioId, revision: 1, enabled: false, notice_hours: 24, notice_mode: noticeMode, notice_value: 2500,
    same_day_mode: sameDayMode, same_day_value: 5000, policy_snapshot_hash: "a".repeat(64),
  });
}

describe("0500 decision 1: a fixed cancellation fee is a price the owner confirms", () => {
  it("asks for confirmation on the first save and on a change", async () => {
    const s = await studio("fee-fixed");
    await feeTiers(s, "fixed", "percent");
    expect((await display(s.userId, s.studioId))[0]).toMatchObject({ has_prices: true });
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("prices_unconfirmed");
    expect(await jurisdiction(s.studioId)).toBeUndefined();
    expect((await save(s.userId, s.studioId, null, "CA", true)).out_result).toBe("initialized");
    expect((await save(s.userId, s.studioId, "CA", "US")).out_result).toBe("prices_unconfirmed");
    expect((await save(s.userId, s.studioId, "CA", "US", true)).out_result).toBe("changed");
  });

  it("percentage tiers carry no currency and need no confirmation", async () => {
    const s = await studio("fee-percent");
    await feeTiers(s, "percent", "percent");
    expect((await display(s.userId, s.studioId))[0]).toMatchObject({ has_prices: false });
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("initialized");
  });
});

describe("0500 existing studios: evidence decides the first save", () => {
  it("history that agrees with the choice initializes, rewriting nothing", async () => {
    const s = await studio("agree");
    await bind(s, true, "CA");
    await settlement(s, "cad");
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("initialized");
    expect(await jurisdiction(s.studioId)).toMatchObject({ payment_country: "CA", payment_currency: "cad" });
  });

  it("money in another currency is a conflict, and nothing is written", async () => {
    const s = await studio("conflict-money");
    await settlement(s, "usd");
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("refused_currency_history");
    expect(await jurisdiction(s.studioId)).toBeUndefined();
    expect(await audit(s.studioId)).toEqual([]);
  });

  it("a Stripe account reported in another country is a conflict", async () => {
    const s = await studio("conflict-account");
    await bind(s, true, "US");
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("refused_account_mismatch");
    expect(await jurisdiction(s.studioId)).toBeUndefined();
  });

  it("a live account Stripe has not reported yet asks the owner to refresh, not support", async () => {
    const s = await studio("unobserved");
    await bind(s, true, null);
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("refused_account_unobserved");
    expect(await jurisdiction(s.studioId)).toBeUndefined();
  });
});

describe("Books and commission entries protect only their own studio", () => {
  it.each(["budget", "commission"] as const)("refuses a change after a %s without locking a different studio", async kind => {
    const target = await studio(`guard-${rid()}`);
    const control = await studio(`clear-${rid()}`);
    for (const s of [target, control]) {
      expect((await save(s.userId, s.studioId, null, "CA", true)).out_result).toBe("initialized");
    }
    const before = await audit(target.studioId);
    if (kind === "budget") {
      await adminQuery(
        "insert into public.practice_budgets(studio_id, category_key, monthly_cents) values ($1, 'supplies', 101)",
        [target.studioId],
      );
    } else {
      await adminQuery(
        `insert into public.commission_adjustments
          (studio_id, practitioner_id, currency, kind, amount_cents, effective_on, reason, request_id, created_by)
         values ($1, $2, 'cad', 'bonus', 101, date '2026-12-01', 'Synthetic adjustment', $3, $2)`,
        [target.studioId, target.practitionerId, randomUUID()],
      );
    }
    expect((await display(target.userId, target.studioId))[0]).toMatchObject({ change_blocked: "payment_history" });
    expect((await save(target.userId, target.studioId, "CA", "US", true)).out_result).toBe("refused_payment_history");
    expect(await jurisdiction(target.studioId)).toMatchObject({ payment_country: "CA", payment_currency: "cad" });
    expect(await audit(target.studioId)).toEqual(before);
    expect((await display(control.userId, control.studioId))[0]).toMatchObject({ change_blocked: null });
    expect((await save(control.userId, control.studioId, "CA", "US", true)).out_result).toBe("changed");
    expect(await jurisdiction(control.studioId)).toMatchObject({ payment_country: "US", payment_currency: "usd" });
  });
});
