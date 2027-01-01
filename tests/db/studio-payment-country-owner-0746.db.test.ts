import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { adminQuery, adminTx, asUser, closePool, seedMember, seedSession, resolveLocalDbUrl, seedStudio, type SeededStudio } from "./helpers/harness";

// HON-90 / 0746. The owner sets the studio's country and client currency. Every studio here is seeded WITHOUT a
// jurisdiction, so the first save is the owner's own.
afterAll(async () => {
  await closePool();
});

const rid = () => randomUUID().replace(/-/g, "").slice(0, 14);
const studio = (label: string) => seedStudio(`c746-${label}`, { verifiedPaymentJurisdiction: false });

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

describe("0746 grants", () => {
  it("only authenticated can run the two commands, and no app role can run the helpers", async () => {
    const r = await adminQuery(
      `select f, r, has_function_privilege(r, f, 'execute') as ok
         from unnest(array['public.get_studio_payment_country_display(uuid)',
                           'public.set_studio_payment_country_as_owner(uuid,text,text,boolean)',
                           'public.studio_payment_trace(uuid)',
                           'public.studio_country_change_block(uuid)',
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

describe("0746 who may set the country", () => {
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
    const member = await seedMember(s, "c746-colleague");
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

describe("0746 saving and changing", () => {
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

describe("0746 decision 1: financial history locks the country", () => {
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

describe("0746 decision 1: a fixed cancellation fee is a price the owner confirms", () => {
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

const expense = (s: SeededStudio) => ({
  studio_id: s.studioId, category_key: "supplies", total_cents: 2500, currency: "CAD", payment_method: "card", created_by: s.practitionerId,
});
const BOOKS: Record<string, (s: SeededStudio) => Promise<void>> = {
  "an expense": (s) => raw("practice_expenses", { ...expense(s), client_request_id: randomUUID(), incurred_on: "2027-01-01" }),
  "a repeating expense": (s) => raw("practice_recurring_expenses", { ...expense(s), frequency: "1m" }),
  "outside income": (s) => raw("practice_external_income", {
    studio_id: s.studioId, client_request_id: randomUUID(), received_on: "2027-01-01", category_key: "retail", amount_cents: 2500, currency: "CAD",
    created_by: s.practitionerId,
  }),
  "a budget": (s) => raw("practice_budgets", { studio_id: s.studioId, category_key: "supplies", monthly_cents: 2500 }),
  "a revenue target": (s) => raw("practice_finance_settings", { studio_id: s.studioId, revenue_target_monthly_cents: 2500, budget_currency: "CAD" }),
};

describe("0746 what main gained since: Books, the platform fee and plan payments", () => {
  it("knows every money table of this database, so an unknown one cannot lock every owner out", async () => {
    expect((await adminQuery(`select public.studio_payment_trace(null) as t`)).rows[0].t).toBeNull();
  });

  it("a money table it does not know refuses the change", async () => {
    const s = await studio("unknown-table");
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("initialized");
    const seen = await adminTx(async (q) => {
      await q(`create table public.zz_gift_cards (studio_id uuid, balance_cents integer)`);
      const r = (await q(`select public.studio_payment_trace($1) as t`, [s.studioId])).rows[0].t;
      await q(`drop table public.zz_gift_cards`);
      return r;
    });
    expect(seen).toBe("unlisted_money_table");
  });

  it.each(Object.keys(BOOKS))("%s in Books refuses a change and changes nothing", async (kind) => {
    const s = await studio(`books-${rid()}`);
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("initialized");
    await BOOKS[kind]!(s);
    expect((await display(s.userId, s.studioId))[0]).toMatchObject({ change_blocked: "books_history" });
    expect((await save(s.userId, s.studioId, "CA", "US", true)).out_result).toBe("refused_books_history");
    expect(await jurisdiction(s.studioId)).toMatchObject({ payment_country: "CA", payment_currency: "cad" });
  });

  it("an accepted platform fee that is on answers a refusal, not an error", async () => {
    const s = await studio("fee-on");
    expect((await save(s.userId, s.studioId, null, "US")).out_result).toBe("initialized");
    const open = await adminQuery(`select public.open_studio_platform_fee($1,$2,50,'v-test') as r`, [s.studioId, s.practitionerId]);
    expect(open.rows[0].r).toBe("ok");
    expect((await display(s.userId, s.studioId))[0]).toMatchObject({ change_blocked: "platform_fee_on" });
    expect((await save(s.userId, s.studioId, "US", "CA", true)).out_result).toBe("refused_platform_fee_on");
    expect(await jurisdiction(s.studioId)).toMatchObject({ payment_country: "US" });
  });

  it("an open plan payment for the other country refuses, an old or matching one does not, and a held one needs Hone", async () => {
    const s = await studio("plan");
    await adminQuery(
      `insert into public.hone_signup_attempts (user_id, plan, studio_name, owner_name, owner_email, intent, request_id, payment_country, target_studio_id)
       values ($1,'solo','Studio','Owner','owner@harness.local','existing',$2,'US',$3)`, [s.userId, randomUUID(), s.studioId]);
    const attempt = (set: string) => adminQuery(`update public.hone_signup_attempts set ${set} where target_studio_id = $1`, [s.studioId]);
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("refused_plan_checkout_open");
    expect(await jurisdiction(s.studioId)).toBeUndefined();
    await attempt(`last_activity_at = now() - interval '36 minutes'`);
    expect((await save(s.userId, s.studioId, null, "CA")).out_result).toBe("initialized");
    await attempt(`last_activity_at = now()`);
    expect((await save(s.userId, s.studioId, "CA", "US")).out_result).toBe("changed");
    await attempt(`held_at = now(), held_reason = 'seat_limit', held_invoice = 'in_${rid()}', customer_id = 'cus_${rid()}', subscription_id = 'sub_${rid()}', last_activity_at = now() - interval '1 day'`);
    expect((await save(s.userId, s.studioId, "US", "CA")).out_result).toBe("refused_needs_review");
  });
});

// Two real connections: the first holds its transaction open, the second must wait for it and then see its result.
async function race(first: (q: Client) => Promise<unknown>, second: () => Promise<{ out_result: string }>, whileWaiting?: (q: Client) => Promise<unknown>) {
  const a = new Client({ connectionString: resolveLocalDbUrl() });
  await a.connect();
  try {
    await a.query("begin");
    await first(a);
    const running = second();
    let settled = false;
    void running.finally(() => { settled = true; }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 400));
    const waited = !settled;
    await whileWaiting?.(a);
    await a.query("commit");
    return { waited, result: (await running).out_result };
  } finally {
    await a.end();
  }
}
async function actAs(c: Client, userId: string): Promise<void> {
  await c.query("set local role authenticated");
  await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
}

describe("0746 races end in one clean state", () => {
  it("two first saves at once: one wins, the other is stale", async () => {
    const s = await studio("race-first");
    const r = await race(async (a) => {
      await actAs(a, s.userId);
      expect((await a.query(SET, [s.studioId, null, "CA", false])).rows[0].out_result).toBe("initialized");
    }, () => save(s.userId, s.studioId, null, "US"));
    expect(r).toEqual({ waited: true, result: "stale" });
    expect(await jurisdiction(s.studioId)).toMatchObject({ payment_country: "CA", payment_currency: "cad" });
    expect(await audit(s.studioId)).toHaveLength(1);
  });

  it("two changes at once: the second sees the first and is stale", async () => {
    const s = await studio("race-change");
    await save(s.userId, s.studioId, null, "CA");
    const r = await race(async (a) => {
      await actAs(a, s.userId);
      expect((await a.query(SET, [s.studioId, "CA", "US", false])).rows[0].out_result).toBe("changed");
    }, () => save(s.userId, s.studioId, "CA", "US"));
    expect(r).toEqual({ waited: true, result: "stale" });
    expect(await jurisdiction(s.studioId)).toMatchObject({ payment_country: "US", payment_currency: "usd" });
    expect(await audit(s.studioId)).toHaveLength(2);
  });

  it("a payment being recorded at the same moment refuses the change", async () => {
    const s = await studio("race-payment");
    await save(s.userId, s.studioId, null, "CA");
    const appointment = randomUUID();
    await adminQuery(
      `insert into public.appointments (id, studio_id, client_id, practitioner_id, status, starts_at, ends_at, blocked_ends_at, duration_minutes, buffer_minutes_snapshot)
       values ($1,$2,$3,$4,'completed', now() - interval '2 hours', now() - interval '1 hour', now() - interval '1 hour', 60, 0)`,
      [appointment, s.studioId, s.clientId, s.practitionerId]);
    const r = await race(async (a) => {
      await actAs(a, s.userId);
      const paid = await a.query(`select * from public.record_appointment_settlement($1,$2,'paid_cash',4500,null,false)`, [s.studioId, appointment]);
      expect(paid.rows[0].result).toBe("recorded");
    }, () => save(s.userId, s.studioId, "CA", "US", true));
    expect(r).toEqual({ waited: true, result: "refused_payment_history" });
    expect((await adminQuery(`select currency, amount_cents from public.appointment_settlements where studio_id = $1`, [s.studioId])).rows)
      .toEqual([{ currency: "cad", amount_cents: 4500 }]);
  });

  it("Stripe setup starting at the same moment refuses the change", async () => {
    const s = await studio("race-stripe");
    await save(s.userId, s.studioId, null, "CA");
    const r = await race((a) => a.query(
      `insert into public.stripe_account_provisioning_attempts (studio_id, status, idempotency_key) values ($1,'pending',$2)`, [s.studioId, rid()]),
    () => save(s.userId, s.studioId, "CA", "US"));
    expect(r).toEqual({ waited: true, result: "refused_payment_account" });
  });

  it("a price added at the same moment still needs the owner's confirmation", async () => {
    const s = await studio("race-price");
    await save(s.userId, s.studioId, null, "CA");
    const r = await race((a) => a.query(`insert into public.services (studio_id, name, price_cents) values ($1,'Session',8000)`, [s.studioId]),
      () => save(s.userId, s.studioId, "CA", "US"));
    expect(r).toEqual({ waited: true, result: "prices_unconfirmed" });
  });

  it("a Hone plan payment opening at the same moment refuses the change", async () => {
    const s = await studio("race-plan");
    await save(s.userId, s.studioId, null, "CA");
    await adminQuery(`update auth.users set email_confirmed_at = now() where id = $1`, [s.userId]);
    await adminQuery(
      `insert into auth.identities (provider_id, user_id, identity_data, provider)
       select id::text, id, jsonb_build_object('sub', id, 'email', email, 'email_verified', true), 'email' from auth.users where id = $1`, [s.userId]);
    const r = await race(async (a) => {
      const claim = await a.query(`select public.claim_hone_studio_plan($1,$2,'solo',$3,'Owner','CA') as c`, [s.userId, s.studioId, randomUUID()]);
      expect(claim.rows[0].c).toMatchObject({ state: "open", country: "CA" });
    }, () => save(s.userId, s.studioId, "CA", "US"));
    expect(r).toEqual({ waited: true, result: "refused_plan_checkout_open" });
    expect(await jurisdiction(s.studioId)).toMatchObject({ payment_country: "CA" });
  });

  it("tax settings being written at the same moment hold the change until they are saved", async () => {
    const s = await studio("race-tax");
    await save(s.userId, s.studioId, null, "CA");
    await collectionOn(s);
    const r = await race(async (a) => {
      await a.query(`select pg_advisory_xact_lock(hashtextextended('studio_tax_settings:' || $1::text, 0))`, [s.studioId]);
    }, () => save(s.userId, s.studioId, "CA", "US"));
    expect(r).toEqual({ waited: true, result: "refused_tax_collection_on" });
  });

  it("a Books amount being saved at the same moment refuses the change", async () => {
    const s = await studio("race-books");
    await save(s.userId, s.studioId, null, "CA");
    const r = await race((a) => a.query(
      `insert into public.practice_budgets (studio_id, category_key, monthly_cents) values ($1,'supplies',2500)`, [s.studioId]),
    () => save(s.userId, s.studioId, "CA", "US"));
    expect(r).toEqual({ waited: true, result: "refused_books_history" });
  });

  it("a Books target being saved at the same moment refuses the change, with no deadlock against the budget save", async () => {
    const s = await studio("race-target");
    await save(s.userId, s.studioId, null, "CA");
    await raw("practice_finance_settings", { studio_id: s.studioId, revenue_target_monthly_cents: null, budget_currency: "CAD" });
    const r = await race(async (a) => {
      await a.query(`update public.practice_finance_settings set revenue_target_monthly_cents = 2500 where studio_id = $1`, [s.studioId]);
    }, () => save(s.userId, s.studioId, "CA", "US"), (a) => a.query(
      `insert into public.practice_budgets (studio_id, category_key, monthly_cents) values ($1,'supplies',2500)`, [s.studioId]));
    expect(r).toEqual({ waited: true, result: "refused_books_history" });
  });

  it("no stored amount changes when the country does", async () => {
    const s = await studio("amounts");
    await pricedService(s);
    await adminQuery(`update public.studios set late_cancel_fee_cents = 2500, no_show_fee_cents = 5000 where id = $1`, [s.studioId]);
    await save(s.userId, s.studioId, null, "CA", true);
    expect((await save(s.userId, s.studioId, "CA", "US", true)).out_result).toBe("changed");
    expect((await adminQuery(
      `select sv.price_cents, st.late_cancel_fee_cents, st.no_show_fee_cents from public.services sv join public.studios st on st.id = sv.studio_id where st.id = $1`,
      [s.studioId])).rows).toEqual([{ price_cents: 8000, late_cancel_fee_cents: 2500, no_show_fee_cents: 5000 }]);
  });
});

describe("0746 existing studios: evidence decides the first save", () => {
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
