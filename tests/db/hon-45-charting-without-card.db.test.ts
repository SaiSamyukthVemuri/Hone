import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createServerClient } from "@supabase/ssr";
import { adminQuery, asUser, closePool, seedMember } from "./helpers/harness";
import { getAppointmentPaymentStates } from "@/lib/billing/appointment-payment-state";
import { loadUnpaidAttention } from "@/lib/dashboard/unpaid-attention";
import {
  E2E_SERVICE_ROLE_KEY,
  E2E_SUPABASE_URL,
  E2E_WEB_SERVER_ENV,
} from "../../e2e/helpers/local-env";

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...jar.entries()].map(([name, value]) => ({ name, value })),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
const ANON = E2E_WEB_SERVER_ENV.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const savedServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const TZ = "America/Toronto";
import {
  cleanupPaymentScenario,
  seedEligibleQuickCheckoutScenario,
  type PaymentScenario,
} from "./helpers/payment-seed";

const LIVE = true;
const PRICE = 15000;

const created: string[] = [];
afterAll(async () => {
  for (const studioId of created) {
    await cleanupPaymentScenario(studioId).catch(() => undefined);
  }
  if (savedServiceKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = savedServiceKey;
  await closePool();
});

async function cardlessChartedVisit(): Promise<PaymentScenario & { sessionId: string; entryId: string }> {
  const s = await seedEligibleQuickCheckoutScenario({
    label: "hon45",
    connect: "missing_account",
    withCard: false,
    bookedService: { name: "Electrolysis 60", priceCents: PRICE },
    appointmentStatus: "confirmed",
    withSession: false,
  });
  created.push(s.studioId);

  const started = await asUser(s.practitionerUserId, (q) =>
    q(`select session_id from public.start_session($1, $2, $3, $4, $5)`, [
      s.clientId,
      "electrolysis",
      s.appointmentId,
      0,
      s.studioId,
    ]),
  );
  const sessionId = started.rows[0]?.session_id as string | undefined;
  if (!sessionId) throw new Error("hon45: start_session returned no session for a cardless studio");

  const pass = await asUser(s.practitionerUserId, (q) =>
    q(
      `select entry_id from public.add_electrolysis_pass(
         p_session_id => $1, p_client_id => $2, p_block_id => null, p_block_defaults => '{}'::jsonb,
         p_area => 'upper lip', p_areas_list => null, p_probe_size => null, p_probe_lot_id => null,
         p_mode => null, p_intensity => null, p_duration_seconds => null, p_pulse_count => 3,
         p_pulse_delay_seconds => null, p_comments => 'cardless chart', p_observation_chips => null,
         p_apilus_modality => null, p_energy_level => null, p_minutes_performed => 15, p_probe_type => null,
         p_machine_frequency => null, p_hairs_treated => null, p_galvanic_ma => null,
         p_galvanic_duration_seconds => null, p_thermolysis_intensity_percent => null,
         p_thermolysis_duration_seconds => null, p_units_of_lye => null)`,
      [sessionId, s.clientId],
    ),
  );
  const entryId = pass.rows[0]?.entry_id as string | undefined;
  if (!entryId) throw new Error("hon45: add_electrolysis_pass charted nothing for a cardless studio");

  await adminQuery(`select public.mark_appointment_complete($1, $2, $3)`, [
    s.appointmentId,
    s.studioId,
    s.practitionerId,
  ]);
  return { ...s, sessionId, entryId };
}

async function record(userId: string, studioId: string, appointmentId: string, method: string, cents: number) {
  return asUser(userId, async (q) => {
    const r = await q(
      `select * from public.record_appointment_settlement($1,$2,$3,$4,$5,$6)`,
      [studioId, appointmentId, method, cents, null, LIVE],
    );
    return r.rows[0] as { result: string; settlement_id: string | null };
  });
}

async function supersede(userId: string, studioId: string, targetId: string, method: string, cents: number, reason: string) {
  return asUser(userId, async (q) => {
    const r = await q(
      `select * from public.supersede_appointment_settlement($1,$2,$3,$4,$5,$6,$7)`,
      [studioId, targetId, method, cents, reason, null, LIVE],
    );
    return r.rows[0] as { result: string; settlement_id: string | null };
  });
}

async function settlements(studioId: string) {
  const r = await adminQuery(
    `select id, method, amount_cents, quoted_amount_cents, superseded_at, supersedes_id, supersede_reason
       from public.appointment_settlements where studio_id = $1 order by recorded_at`,
    [studioId],
  );
  return r.rows as Array<{
    id: string;
    method: string;
    amount_cents: number;
    quoted_amount_cents: number | null;
    superseded_at: string | null;
    supersedes_id: string | null;
    supersede_reason: string | null;
  }>;
}

type SignedIn = { userId: string; cookies: Map<string, string> };

async function signIn(practitionerId: string, label: string): Promise<SignedIn> {
  const email = `${label}-${randomUUID().slice(0, 8)}@harness.local`;
  const password = `Pw-${randomUUID()}`;
  const created = await fetch(`${E2E_SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: {
      apikey: E2E_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${E2E_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (!created.ok) throw new Error(`local GoTrue createUser failed: ${created.status}`);
  const authUser = (await created.json()) as { id: string };
  await adminQuery(`update public.practitioners set user_id = $2, email = $3 where id = $1`, [
    practitionerId,
    authUser.id,
    email,
  ]);
  const token = await fetch(`${E2E_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!token.ok) throw new Error(`local sign-in failed: ${token.status}`);
  const session = (await token.json()) as { access_token: string; refresh_token: string };
  const cookies = new Map<string, string>();
  const writer = createServerClient(E2E_SUPABASE_URL, ANON, {
    cookies: {
      getAll: () => [...cookies.entries()].map(([name, value]) => ({ name, value })),
      setAll: (list: Array<{ name: string; value: string }>) =>
        list.forEach(({ name, value }) => cookies.set(name, value)),
    },
  });
  await writer.auth.setSession({ access_token: session.access_token, refresh_token: session.refresh_token });
  if (cookies.size === 0) throw new Error("no auth cookie was written");
  return { userId: authUser.id, cookies };
}

async function ownerView(who: SignedIn, studioId: string, appointmentId: string): Promise<string | undefined> {
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
  process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
  jar.clear();
  for (const [name, value] of who.cookies) jar.set(name, value);
  let state: string | undefined;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    state = (await getAppointmentPaymentStates(studioId, [appointmentId], TZ, true)).get(appointmentId);
    if (state !== "unavailable") return state;
    await new Promise((r) => setTimeout(r, 250));
  }
  return state;
}

async function cardFacts(studioId: string) {
  const r = await adminQuery(
    `select
       (select count(*)::int from public.payment_charge_attempts where studio_id = $1) as attempts,
       (select count(*)::int from public.studio_payment_settings where studio_id = $1) as accounts,
       (select count(*)::int from public.client_payment_methods where studio_id = $1) as cards`,
    [studioId],
  );
  return r.rows[0] as { attempts: number; accounts: number; cards: number };
}

async function chartIntact(s: PaymentScenario & { sessionId: string; entryId: string }) {
  const r = await adminQuery(
    `select
       (select count(*)::int from public.sessions where id = $1) as sessions,
       (select count(*)::int from public.electrolysis_entries where id = $2 and session_id = $1) as entries,
       (select status from public.appointments where id = $3) as appointment_status,
       (select price_paid_cents from public.sessions where id = $1) as price_paid_cents`,
    [s.sessionId, s.entryId, s.appointmentId],
  );
  return r.rows[0] as {
    sessions: number;
    entries: number;
    appointment_status: string;
    price_paid_cents: number | null;
  };
}

const INTACT_UNPAID = { sessions: 1, entries: 1, appointment_status: "completed", price_paid_cents: null };

describe("HON-45 — a cardless clinic completes a charted visit with the amount left outstanding", () => {
  it("the visit is completed and charted with no payment account, no card and no charge attempt", async () => {
    const s = await cardlessChartedVisit();
    expect(await cardFacts(s.studioId)).toEqual({ attempts: 0, accounts: 0, cards: 0 });
    expect(await chartIntact(s)).toEqual(INTACT_UNPAID);
  });

  it("the OWNER records the visit as STILL OWED (a practitioner is refused: owner_only, HON-44); nothing reads as money received", async () => {
    const s = await cardlessChartedVisit();
    const member = await seedMember(
      { studioId: s.studioId, userId: s.practitionerUserId, practitionerId: s.practitionerId, clientId: s.clientId },
      "hon45-member",
    );
    const owner = await signIn(s.practitionerId, "hon45-owner");
    const beforeView = await ownerView(owner, s.studioId, s.appointmentId);
    expect(beforeView).toBeDefined();
    expect(["settled_owing", "unavailable"]).not.toContain(beforeView);

    const refused = await record(member.userId, s.studioId, s.appointmentId, "still_owes", PRICE);
    expect(refused.result).toBe("owner_only");
    expect(await settlements(s.studioId)).toHaveLength(0);

    const out = await record(owner.userId, s.studioId, s.appointmentId, "still_owes", PRICE);
    expect(out.result).toBe("recorded");

    const rows = await settlements(s.studioId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      method: "still_owes",
      amount_cents: PRICE,
      quoted_amount_cents: PRICE,
      superseded_at: null,
    });
    expect(rows[0].amount_cents).toBe(rows[0].quoted_amount_cents);

    expect(await cardFacts(s.studioId)).toEqual({ attempts: 0, accounts: 0, cards: 0 });
    const flags = await adminQuery(
      `select public.appointment_has_live_card_money($1,$2,$3) as card_money,
              public.appointment_has_blocking_settlement($1,$2) as blocking`,
      [s.studioId, s.appointmentId, LIVE],
    );
    expect(flags.rows[0]).toEqual({ card_money: false, blocking: false });

    expect(await ownerView(owner, s.studioId, s.appointmentId)).toBe("settled_owing");
    const other = await cardlessChartedVisit();
    const otherOwner = await signIn(other.practitionerId, "hon45-other");
    const otherView = await ownerView(otherOwner, s.studioId, s.appointmentId);
    expect(otherView).toBeDefined();
    expect(["settled_owing", "unavailable"]).not.toContain(otherView);

    expect(await chartIntact(s)).toEqual(INTACT_UNPAID);
  });

  it("today, when the third party pays later, only the OWNER can record it, and the outstanding history is kept", async () => {
    const s = await cardlessChartedVisit();
    const member = await seedMember(
      { studioId: s.studioId, userId: s.practitionerUserId, practitionerId: s.practitionerId, clientId: s.clientId },
      "hon45-payer",
    );
    const owner = await signIn(s.practitionerId, "hon45-owner");
    const owed = await record(owner.userId, s.studioId, s.appointmentId, "still_owes", PRICE);
    expect(owed.result).toBe("recorded");

    const byMember = await supersede(member.userId, s.studioId, owed.settlement_id!, "paid_other_external", PRICE, "insurer paid");
    expect(byMember.result).toBe("not_owner");
    expect((await settlements(s.studioId)).filter((r) => r.superseded_at === null)).toEqual([
      expect.objectContaining({ method: "still_owes", amount_cents: PRICE }),
    ]);
    expect(await ownerView(owner, s.studioId, s.appointmentId)).toBe("settled_owing");

    const byOwner = await supersede(owner.userId, s.studioId, owed.settlement_id!, "paid_other_external", PRICE, "insurer paid");
    expect(byOwner.result).toBe("corrected");

    const rows = await settlements(s.studioId);
    expect(rows).toHaveLength(2);
    const original = rows.find((r) => r.id === owed.settlement_id)!;
    expect(original).toMatchObject({ method: "still_owes", amount_cents: PRICE });
    expect(original.superseded_at).not.toBeNull();
    const live = rows.filter((r) => r.superseded_at === null);
    expect(live).toEqual([
      expect.objectContaining({
        method: "paid_other_external",
        amount_cents: PRICE,
        supersedes_id: owed.settlement_id,
        supersede_reason: "insurer paid",
      }),
    ]);

    expect(await ownerView(owner, s.studioId, s.appointmentId)).toBe("settled_other");

    expect(await cardFacts(s.studioId)).toEqual({ attempts: 0, accounts: 0, cards: 0 });
    expect(await chartIntact(s)).toEqual(INTACT_UNPAID);
  });
});

async function ownerUnpaid(who: SignedIn, studioId: string, viewerIsOwner = true) {
  process.env.NEXT_PUBLIC_SUPABASE_URL = E2E_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON;
  process.env.SUPABASE_SERVICE_ROLE_KEY = E2E_SERVICE_ROLE_KEY;
  jar.clear();
  for (const [name, value] of who.cookies) jar.set(name, value);
  let load = await loadUnpaidAttention({ studioId, studioTimezone: TZ, viewerIsOwner, now: new Date(Date.now() + 60_000), windowDays: null });
  for (let attempt = 0; viewerIsOwner && !load.ok && attempt < 20; attempt += 1) {
    await new Promise((r) => setTimeout(r, 250));
    load = await loadUnpaidAttention({ studioId, studioTimezone: TZ, viewerIsOwner, now: new Date(Date.now() + 60_000), windowDays: null });
  }
  return load;
}

describe("HON-45 — clinical completion, appointment completion, payment and charge are separate facts, and an unpaid visit says so", () => {
  it("completion alone writes no payment fact: the owner reads exactly 'chargeable', and a non-owner is told 'unavailable', never free or paid", async () => {
    const s = await cardlessChartedVisit();
    expect(await chartIntact(s)).toEqual(INTACT_UNPAID);
    expect(await settlements(s.studioId)).toHaveLength(0);
    expect(await cardFacts(s.studioId)).toEqual({ attempts: 0, accounts: 0, cards: 0 });
    const owner = await signIn(s.practitionerId, "hon45-fact-owner");
    expect(await ownerView(owner, s.studioId, s.appointmentId)).toBe("chargeable");
    const asNonOwner = await getAppointmentPaymentStates(s.studioId, [s.appointmentId], TZ, false);
    expect(asNonOwner.get(s.appointmentId)).toBe("unavailable");
  });

  it("the owner's unpaid list shows the finished visit with the full price owed, keeps it owed after 'still owes' is recorded, and drops it only once a payment is recorded", async () => {
    const s = await cardlessChartedVisit();
    const owner = await signIn(s.practitionerId, "hon45-list-owner");
    const itemFor = (load: Awaited<ReturnType<typeof ownerUnpaid>>) => (load.ok ? load.items.find((i) => i.appointmentId === s.appointmentId) : undefined);

    const first = await ownerUnpaid(owner, s.studioId);
    expect(first.ok).toBe(true);
    expect(itemFor(first)?.balance).toMatchObject({ kind: "owed", outstandingCents: PRICE });

    expect((await record(owner.userId, s.studioId, s.appointmentId, "still_owes", PRICE)).result).toBe("recorded");
    const owing = await ownerUnpaid(owner, s.studioId);
    expect(owing.ok).toBe(true);
    expect(itemFor(owing)?.balance).toMatchObject({ kind: "owed", outstandingCents: PRICE });

    const owed = (await settlements(s.studioId)).find((r) => r.method === "still_owes")!;
    expect((await supersede(owner.userId, s.studioId, owed.id, "paid_other_external", PRICE, "insurer paid")).result).toBe("corrected");
    const paid = await ownerUnpaid(owner, s.studioId);
    expect(paid.ok).toBe(true);
    expect(itemFor(paid)).toBeUndefined();
    expect(await cardFacts(s.studioId)).toEqual({ attempts: 0, accounts: 0, cards: 0 });
  });

  it("a non-owner gets no answer from the unpaid loader, which is not an empty list", async () => {
    const s = await cardlessChartedVisit();
    const owner = await signIn(s.practitionerId, "hon45-guard-owner");
    expect(await ownerUnpaid(owner, s.studioId, false)).toEqual({ ok: false });
  });

  it("Finish pressed again, and from two sessions at once, completes the visit once and takes no payment", async () => {
    const s = await cardlessChartedVisit();
    const finish = () =>
      adminQuery(`select public.mark_appointment_complete($1, $2, $3) as r`, [s.appointmentId, s.studioId, s.practitionerId]).then(
        (r) => ({ ok: true as const, value: JSON.stringify(r.rows[0]?.r ?? null) }),
        (e: { message?: string }) => ({ ok: false as const, error: String(e.message ?? e) }),
      );
    const audit = async () =>
      (await adminQuery(`select count(*)::int as n from public.appointment_audit where appointment_id = $1 and action = 'marked_complete'`, [s.appointmentId]))
        .rows[0].n as number;
    expect(await audit()).toBe(1);

    const again = await finish();
    const together = await Promise.all([finish(), finish()]);
    console.info("HON-45 D1 repeat results:", JSON.stringify([again, ...together]));
    expect(await audit()).toBe(1);
    expect(await chartIntact(s)).toEqual(INTACT_UNPAID);
    expect(await settlements(s.studioId)).toHaveLength(0);
    expect(await cardFacts(s.studioId)).toEqual({ attempts: 0, accounts: 0, cards: 0 });
    const pay = await adminQuery(`select count(*)::int as n from public.appointment_payments where appointment_id = $1`, [s.appointmentId]);
    expect(pay.rows[0].n).toBe(0);
  });

  it("two sessions pressing Finish at the same moment on a started visit complete it exactly once", async () => {
    const s = await seedEligibleQuickCheckoutScenario({
      label: "hon45-race",
      connect: "missing_account",
      withCard: false,
      bookedService: { name: "Electrolysis 60", priceCents: PRICE },
      appointmentStatus: "confirmed",
      withSession: false,
    });
    created.push(s.studioId);
    const finish = () =>
      adminQuery(`select public.mark_appointment_complete($1, $2, $3) as r`, [s.appointmentId, s.studioId, s.practitionerId]).then(
        () => "completed" as const,
        (e: { message?: string }) => String(e.message ?? e),
      );
    const before = await adminQuery(`select status from public.appointments where id = $1`, [s.appointmentId]);
    expect(before.rows[0].status).toBe("confirmed");

    const results = await Promise.all([finish(), finish()]);
    console.info("HON-45 D1 race results:", JSON.stringify(results));
    expect(results.filter((r) => r === "completed")).toHaveLength(1);
    expect(results.filter((r) => r !== "completed")).toEqual([expect.stringMatching(/not confirmed/i)]);
    const after = await adminQuery(
      `select (select status from public.appointments where id = $1) as status,
              (select count(*)::int from public.appointment_audit where appointment_id = $1 and action = 'marked_complete') as audits,
              (select count(*)::int from public.appointment_payments where appointment_id = $1) as payments`,
      [s.appointmentId],
    );
    expect(after.rows[0]).toEqual({ status: "completed", audits: 1, payments: 0 });
    expect(await settlements(s.studioId)).toHaveLength(0);
    expect(await cardFacts(s.studioId)).toEqual({ attempts: 0, accounts: 0, cards: 0 });
  });
});
