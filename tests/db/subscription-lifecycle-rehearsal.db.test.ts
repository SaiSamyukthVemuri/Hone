// The subscription lifecycle rehearsal on the real database commands. The scenario table, the fake Stripe and the walk are
// shared with tests/lib/subscriptions/lifecycle-rehearsal.test.ts; here the purchase, renewals, emails and studio live in
// the local Postgres, so row locks, the event ledger and the new-work lock are the shipped ones. Two deliveries run here:
// "repeated" includes everything "in order" does, and "out of order" is the harder of the two late ones.

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, vi } from "vitest";
import { adminQuery, adminTx, asUser, closePool, userQuery, verifyAuthUser } from "./helpers/harness";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { expectNothingNew, expectOnce, expectOneStudioAfterStartingAgain, expectOneStudioAfterTheCorrection, loadShippedCode, Rehearsal, type Owner, type RehearsalStore, type SignedInClient } from "../lib/subscriptions/rehearsal/rehearsal";
import { PLANS, SCENARIOS, type Plan, type Status } from "../lib/subscriptions/rehearsal/scenarios";

const answer = async (work: Promise<unknown>) => work.then((data) => ({ data, error: null }), (error: unknown) => ({ data: null, error }));

function signedIn(owner: Owner): SignedInClient {
  return {
    rpc: (fn, args = {}) => {
      if (!/^my_\w+$|^request_hone_subscription_change$/.test(fn)) throw new Error("not a command a signed-in owner calls: " + fn);
      const names = Object.keys(args);
      const call = `select public.${fn}(${names.map((name, n) => name + " => $" + (n + 1)).join(", ")}) as r`;
      return answer(userQuery(owner.id, call, Object.values(args)).then((result) => result.rows[0].r));
    },
    receptionistSeats: () =>
      answer(asUser(owner.id, (q) => q("select id from public.studio_receptionists where user_id=$1 and active limit 1", [owner.id])).then((r) => r.rows)),
  };
}

class RolledBack extends Error {}

/** Tries a real booking and undoes it. */
async function canBook(studio: string, owner: Owner): Promise<boolean> {
  try {
    await adminTx(async (q) => {
      const client = (await q("insert into public.clients(studio_id,name) values($1,'Rehearsal client') returning id", [studio])).rows[0].id;
      await q(
        "insert into public.appointments(studio_id,client_id,practitioner_id,starts_at,ends_at,duration_minutes) " +
        "select $1,$2,p.id,now()+interval '1 day',now()+interval '1 day 15 min',15 from public.practitioners p where p.studio_id=$1 and p.user_id=$3",
        [studio, client, owner.id],
      );
      throw new RolledBack();
    });
  } catch (error) {
    if (error instanceof RolledBack) return true;
    if (/subscription_(canceled|payment_required)/.test(String(error))) return false;
    throw error;
  }
  return true;
}

const store: RehearsalStore = {
  async newOwner() {
    const id = randomUUID();
    const email = "rehearsal-" + id + "@resend.dev";
    await adminQuery("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [id, email]);
    await verifyAuthUser(id);
    return { id, email };
  },
  signedIn,
  async passGracePeriod(owner) {
    await adminQuery(
      "update public.hone_renewal_invoices i set failed_at=now()-interval '8 days' from public.hone_signup_attempts a " +
      "where a.id=i.attempt_id and a.user_id=$1 and not i.paid and i.failed_at is not null and i.former_subscription is null", [owner.id],
    );
  },
  async ending(owner) {
    const studios = (await adminQuery("select id from public.studios where owner_email=$1", [owner.email])).rows.map((r) => r.id as string);
    const status = (await userQuery(owner.id, "select public.my_hone_billing_status($1) as s", [studios[0]])).rows[0].s as { plan: Plan; status: Status };
    const alerts = await adminQuery(
      "select o.event from public.ops_alerts o join public.hone_signup_attempts a on a.id::text=o.safe_details->>'attempt_id' where a.user_id=$1 order by o.created_at", [owner.id],
    );
    return { studios, plan: status.plan, status: status.status, newBookings: await canBook(studios[0], owner), operatorAlerts: alerts.rows.map((r) => r.event as string) };
  },
};

/** A paid Studio purchase lists its studio for Front Desk; suites that switch that rollout need the list clean. */
const leaveNoFrontDeskListing = () => adminQuery(
  "delete from public.platform_rollout_studios r using public.studios s where s.id=r.studio_id and s.owner_email like 'rehearsal-%@resend.dev'",
);

describe("subscription lifecycle rehearsal on the real database", () => {
  beforeAll(async () => {
    // The webhook and the email job also take emails other suites left owed. Put those off, so only this run's are sent.
    await adminQuery("update public.studio_welcome_emails set next_attempt_at=now()+interval '1 day' where status in ('pending','sending')");
    await adminQuery("update public.hone_signup_attempts set signup_alert_due_at=now()+interval '1 day' where signup_alert_due_at is not null");
    await loadShippedCode();
  }, 60_000);
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", E2E_SUPABASE_URL);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", E2E_SERVICE_ROLE_KEY);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await leaveNoFrontDeskListing();
  });
  afterAll(closePool);

  it.each(PLANS)("%s: a first payment that Hone refused, sent again from Stripe after the correction, opens exactly one studio", async (plan) => {
    await expectOneStudioAfterTheCorrection(new Rehearsal(store, plan, "repeated"), plan);
  });

  it.each(PLANS)("%s: a first payment that was refused, refunded and canceled in Stripe lets the same buyer start again, once", async (plan) => {
    await expectOneStudioAfterStartingAgain(new Rehearsal(store, plan, "repeated"), plan);
  });

  describe.each(SCENARIOS)("$name", (scenario) => {
    it.each(PLANS)("%s, events repeated, then every old event once more", async (plan) => {
      const rehearsal = new Rehearsal(store, plan, "repeated");
      const outcome = await rehearsal.run(scenario.steps);
      expectOnce(outcome, scenario, plan, "repeated");
      await rehearsal.send(rehearsal.history);
      expectNothingNew(await rehearsal.outcome(), outcome, scenario);
    });

    it.each(PLANS)("%s with 13%% tax, events out of order", async (plan) => {
      expectOnce(await new Rehearsal(store, plan, "out of order", "13% tax").run(scenario.steps), scenario, plan, "out of order", "13% tax");
    });
  });
});
