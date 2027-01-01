import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined, claimOpsAlertOnce: async () => "claimed" }));
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { ACCEPTED_PLAN_SQL } from "@/tests/fixtures/shared-texting-sql";
import { HONE_OPEN_ENV, LEGACY_ENV } from "@/tests/fixtures/twilio-accounts";
import { asRole, closePool, verifyAuthUser, type UserQuery } from "./helpers/harness";
import { inRolledBackTx, rpcOver, sid } from "./helpers/deploy-first";

const UP = "supabase/migrations/0722_own_number_needs_a_plan.sql";
const DOWN = "supabase/rollbacks/0722_own_number_needs_a_plan.down.sql";
const DOWN_0663 = "supabase/rollbacks/0663_shared_number_by_itself.down.sql";
const inner = (path: string) => readFileSync(path, "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const hex = () => randomUUID().replace(/-/g, "");

type Studio = { studioId: string; practitionerId: string; userId: string; number: string };
type Owner = "hone" | "legacy" | null;

afterAll(closePool);
beforeEach(() => {
  for (const [name, value] of Object.entries({ ...LEGACY_ENV, ...HONE_OPEN_ENV, HONE_SMS_STUDIO_ALLOWLIST: randomUUID() })) vi.stubEnv(name, value);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function asReplica(q: UserQuery, act: () => Promise<unknown>) {
  await q("set local session_replication_role = replica");
  await act();
  await q("set local session_replication_role = origin");
}

async function studio(q: UserQuery, country: "CA" | "US"): Promise<Studio> {
  const s: Studio = { studioId: randomUUID(), practitionerId: randomUUID(), userId: randomUUID(), number: `+1844555${String(Math.floor(Math.random() * 10_000)).padStart(4, "0")}` };
  const email = `owner-${s.userId}@harness.local`;
  await q("insert into auth.users (id, email) values ($1, $2)", [s.userId, email]);
  await q("insert into public.studios (id, name, owner_email) values ($1, 'Own number studio', $2)", [s.studioId, email]);
  await q("insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active) values ($1, $2, $3, 'Owner', $4, 'owner', true)", [s.practitionerId, s.studioId, s.userId, email]);
  await q("select * from public.set_studio_payment_jurisdiction($1, $2, $3, 'fixture:db-harness', 'Synthetic verified onboarding pair', false, $4)", [s.studioId, country, country === "CA" ? "cad" : "usd", `fixture:${s.studioId}`]);
  return s;
}

/** A US studio with an active toll-free number whose carrier approval is made up here. */
async function make(q: UserQuery, owner: Owner = "hone"): Promise<Studio> {
  const s = await studio(q, "US");
  const account = owner === "hone" ? `AC${hex()}` : null;
  const sender = randomUUID();
  await asReplica(q, async () => {
    if (account) await q("insert into public.studio_twilio_accounts (studio_id, account_sid, state) values ($1, $2, 'active')", [s.studioId, account]);
    await q(
      `insert into public.studio_sms_senders
         (id, studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid, provisioning_claim_key,
          provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at, carrier_verified_at,
          account_owner, account_sid, account_country)
       values ($1, $2, 'twilio', 'active', 'US', $3, $3, $4, $5, $6, now(), $7, 1, now(), now(), now(), $8, $9, $10)`,
      [sender, s.studioId, s.number, `PN${hex()}`, `MG${hex()}`, `hone-sms-${hex()}`, s.practitionerId, owner, account, owner ? "US" : null]);
    await q("insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status) values ($1, $2, $3, 'toll_free_verification', 'approved')", [s.studioId, sender, s.number]);
  });
  return s;
}
const plan = (q: UserQuery, s: Studio) => q(ACCEPTED_PLAN_SQL, [s.studioId]);
/** Free access whose last moment, with its days of grace, is this many days from now. */
const endsIn = (q: UserQuery, s: Studio, days: number, grace = 0) =>
  asReplica(q, () => q("update public.hone_studio_agreements set arrangement = 'free_until', free_through = current_date + $2::int, free_ends_at = now() + make_interval(days => $2::int), grace_days = $3 where studio_id = $1", [s.studioId, days, grace]));
const sender = (q: UserQuery, s: Studio) => resolveStudioSmsSender(rpcOver(q) as unknown as SupabaseClient, s.studioId);
const own = (s: Studio) => expect.objectContaining({ ok: true, source: "studio", senderE164: s.number });
const NO_SENDER = { ok: false, reason: "no_active_sender" };
const word = async (q: UserQuery, s: { studioId: string }) => (await q("select public.studio_own_number_plan($1) as r", [s.studioId])).rows[0]!.r;

describe("0722: a US studio's own number and its plan", () => {
  it("without a plan nothing is sent; with one it texts, and again by itself after the plan ended and came back", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    expect(await sender(q, s), "never had a plan").toEqual(NO_SENDER);
    await plan(q, s);
    expect(await sender(q, s)).toEqual(own(s));
    await endsIn(q, s, -10);
    expect(await sender(q, s), "the plan has ended").toEqual(NO_SENDER);
    await endsIn(q, s, 30);
    expect(await sender(q, s), "good again, and nobody pressed anything").toEqual(own(s));
  }));

  it("the days of grace still text, as they still take bookings", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    await plan(q, s);
    await endsIn(q, s, -3, 7);
    expect(await sender(q, s)).toEqual(own(s));
    await endsIn(q, s, -9, 7);
    expect(await sender(q, s)).toEqual(NO_SENDER);
  }));

  it("a paid plan: seven days after an unpaid invoice the texts stop, a payment starts them again, and a canceled subscription ends them", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    await verifyAuthUser(s.userId, q);
    const attempt = ((await q("select public.claim_hone_studio_plan($1, $2, 'studio', gen_random_uuid(), 'Test owner', 'US') as a", [s.userId, s.studioId])).rows[0]!.a as { id: string }).id;
    const n = randomUUID();
    await q("select public.apply_hone_billing_invoice($1, $2, $3, 'studio', $4, $5, $6, 'initial_paid', now())", [`evt_${n}`, attempt, s.userId, `cus_${n}`, `sub_${n}`, `in_${n}`]);
    expect(await sender(q, s)).toEqual(own(s));
    const invoice = `in_late_${n}`;
    await asReplica(q, () => q("insert into public.hone_renewal_invoices (invoice_id, attempt_id, failed_at) values ($1, $2, now() - interval '167 hours')", [invoice, attempt]));
    expect(await sender(q, s), "inside the seven days").toEqual(own(s));
    await asReplica(q, () => q("update public.hone_renewal_invoices set failed_at = now() - interval '169 hours' where invoice_id = $1", [invoice]));
    expect(await sender(q, s), "suspended").toEqual(NO_SENDER);
    await asReplica(q, () => q("update public.hone_renewal_invoices set paid = true where invoice_id = $1", [invoice]));
    expect(await sender(q, s), "paid").toEqual(own(s));
    await asReplica(q, () => q("update public.hone_signup_attempts set canceled_at = now() - interval '1 minute' where id = $1", [attempt]));
    expect(await sender(q, s), "canceled").toEqual(NO_SENDER);
  }));

  it.each(["legacy", null] as const)("a number that Hone did not open an account for (%s) is asked nothing: no plan, and the same number as before", (owner) => inRolledBackTx(async (q) => {
    const s = await make(q, owner);
    expect(await word(q, s)).toBe("no_number");
    expect((await q("select phone_number from public.resolve_approved_studio_sms_sender($1)", [s.studioId])).rows).toEqual([{ phone_number: s.number }]);
    if (owner === "legacy") expect(await sender(q, s)).toEqual(own(s));
  }));

  it("STOP, START and HELP go on for a studio without a plan", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    expect(await sender(q, s)).toEqual(NO_SENDER);
    const phone = "+12125550142";
    const keyword = async (kind: string) => (await q("select public.record_sms_keyword(p_sender => $1, p_phone => $2, p_kind => $3, p_message_sid => $4) as r", [s.number, phone, kind, sid()])).rows[0]!.r;
    expect(await keyword("stop")).toBe("recorded");
    expect(await keyword("start"), "it lifts that STOP").toBe("restored");
    expect((await q("select studio_name from public.sms_help_studio_for_number($1)", [s.number])).rows).toEqual([{ studio_name: "Own number studio" }]);
  }));

  it("a database that cannot answer, as after the way back of 0663, stops only the numbers it is asked about", () => inRolledBackTx(async (q) => {
    const [s, older] = [await make(q), await make(q, "legacy")];
    await plan(q, s);
    await q("alter function public.studio_has_running_plan(uuid) rename to studio_has_running_plan_gone");
    expect(await sender(q, s)).toEqual({ ok: false, reason: "read_failed" });
    expect(await sender(q, older), "a number of the older account").toEqual(own(older));
    expect((await q("select * from public.resolve_approved_studio_sms_sender($1)", [randomUUID()])).rows, "a studio on the shared number").toEqual([]);
  }));

  it("0663 taken back while 0722 is in: the studio on the shared number and a number of the older account go on, and only a number that needs a plan stops", () => inRolledBackTx(async (q) => {
    const [shared, older, asked] = [await studio(q, "CA"), await make(q, "legacy"), await make(q)];
    await plan(q, asked);
    const listed = { TWILIO_FROM_NUMBER: "+16045550163", HONE_SMS_STUDIO_ALLOWLIST: shared.studioId };
    const fromShared = () => resolveStudioSmsSender(rpcOver(q) as unknown as SupabaseClient, shared.studioId, listed);
    const today = expect.objectContaining({ ok: true, source: "shared", senderE164: "+16045550163" });
    expect(await fromShared()).toEqual(today);
    expect(await sender(q, asked)).toEqual(own(asked));
    // The way back is refused while an agreement or a counted text exists, and other test files leave some.
    for (const table of ["studio_shared_texting_days", "studio_shared_texting_agreements"]) await q(`delete from public.${table}`);
    await q(inner(DOWN_0663));
    expect((await q("select to_regprocedure('public.studio_has_running_plan(uuid)') as f")).rows).toEqual([{ f: null }]);
    expect(await fromShared(), "the shared number").toEqual(today);
    expect(await sender(q, older), "the older account").toEqual(own(older));
    expect(await sender(q, asked), "a plan that nobody can read").toEqual({ ok: false, reason: "read_failed" });
  }));

  it("the word for the pages: a number that costs money without a plan, and no word about anybody else", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    expect(await word(q, s)).toBe("no_plan");
    await plan(q, s);
    expect(await word(q, s)).toBe("runs");
    await asReplica(q, () => q("update public.studio_sms_senders set status = 'released', released_at = now() where studio_id = $1", [s.studioId]));
    expect(await word(q, s), "given back").toBe("no_number");
    expect(await word(q, { studioId: randomUUID() })).toBe("no_number");
  }));

  it.each(["anon", "authenticated"] as const)("%s may not ask", async (role) => {
    await expect(asRole(role, (q) => q("select public.studio_own_number_plan($1)", [randomUUID()]))).rejects.toMatchObject({ code: "42501" });
  });

  it("out and in again: without it the number texts without a plan, with it not", () => inRolledBackTx(async (q) => {
    const s = await make(q);
    await q(inner(DOWN));
    expect(await sender(q, s)).toEqual(own(s));
    await q(inner(UP));
    expect(await sender(q, s)).toEqual(NO_SENDER);
  }));
});
