// Two independent Supabase test connections exercise the normal service commands.
// No provider calls. Receipts and welcomes stay pending in this disposable database.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, closePool, verifyAuthUser, type UserQuery } from "./helpers/harness";
import { parkedOrSettled } from "./helpers/waitlist-concurrency";

afterAll(closePool);

async function newOwner() {
  const user = randomUUID();
  await adminQuery("insert into auth.users(id,email) values($1,$2)", [user, user + "@example.test"]);
  await verifyAuthUser(user);
  return user;
}

const claim = async (q: UserQuery, user: string, plan: "solo" | "studio") =>
  (await q("select public.claim_hone_signup($1,$2,'A studio','An owner','US') as attempt", [user, plan]))
    .rows[0].attempt as { id: string; state: string; country: string; plan: string };

async function backend(query: UserQuery): Promise<number> {
  await query("set local statement_timeout = '6s'");
  const { rows } = await query("select pg_backend_pid() as pid");
  return rows[0].pid;
}

// The first command has returned but its transaction has not committed. Require the second
// command to be waiting on that very connection. Promise.all alone does not establish overlap.
async function contend<T>(
  first: (q: UserQuery) => Promise<T>,
  second: (q: UserQuery) => Promise<T>,
): Promise<[T, T]> {
  const started = Promise.withResolvers<number>();
  const inflight: Promise<T>[] = [];
  try {
    const { winner, pending } = await adminTx(async (a) => {
      const holder = await backend(a);
      const winner = await first(a);
      const pending = adminTx(async (b) => {
        started.resolve(await backend(b));
        return second(b);
      });
      inflight.push(pending);
      void pending.catch(started.reject);
      const waiter = await started.promise;
      expect(waiter).not.toBe(holder);
      expect(await parkedOrSettled(waiter, pending, 4_000)).toBe("parked");
      const { rows } = await adminQuery("select pg_blocking_pids($1) as blockers", [waiter]);
      expect(rows).toEqual([{ blockers: [holder] }]);
      return { winner, pending };
    });
    return [winner, await pending];
  } finally {
    // Let the first connection commit or roll back before waiting for the second.
    await Promise.allSettled(inflight);
  }
}

describe("one paid US studio under overlapping signup requests", () => {
  it("keeps the original plan even when a second tab requests a different one", async () => {
    const user = await newOwner();
    const [a, b] = await contend((q) => claim(q, user, "solo"), (q) => claim(q, user, "studio"));
    expect(a).toMatchObject({ state: "open", country: "US", plan: "solo" });
    expect(b).toMatchObject({ id: a.id, state: "open", country: "US", plan: "solo" });
    const attempts = await adminQuery(
      "select id, state, plan, payment_country from public.hone_signup_attempts where user_id=$1", [user],
    );
    expect(attempts.rows).toEqual([{ id: a.id, state: "open", plan: "solo", payment_country: "US" }]);
  });

  it("only lets one request claim a checkout generation", async () => {
    const user = await newOwner();
    const a = await claim(adminQuery, user, "solo");
    const generation = async (q: UserQuery) =>
      (await q("select public.claim_hone_checkout_generation($1,$2) as g", [a.id, user])).rows[0].g;
    expect(await contend(generation, generation)).toEqual([1, null]);
    const attempts = await adminQuery(
      `select state, checkout_generation, checkout_claimed_at is not null as claimed, session_id
         from public.hone_signup_attempts where user_id=$1`, [user],
    );
    expect(attempts.rows).toEqual([{ state: "open", checkout_generation: 1, claimed: true, session_id: null }]);
  });

  it.each([
    ["same event", "duplicate"],
    ["distinct event for the same invoice", "already_provisioned"],
  ] as const)("provisions one owner and owes one receipt and welcome for a %s", async (_, replay) => {
    const user = await newOwner();
    const { id } = await claim(adminQuery, user, "studio");
    const event = "evt_" + randomUUID();
    const otherEvent = replay === "duplicate" ? event : "evt_" + randomUUID();
    const customer = "cus_" + randomUUID();
    const subscription = "sub_" + randomUUID();
    const invoice = "in_" + randomUUID();
    const paidAt = new Date().toISOString();
    const apply = (key: string) => async (q: UserQuery) =>
      (await q(
        "select public.apply_hone_billing_invoice($1,$2,$3,'studio',$4,$5,$6,'initial_paid',$7) as outcome",
        [key, id, user, customer, subscription, invoice, paidAt],
      )).rows[0].outcome;
    expect(await contend(apply(event), apply(otherEvent))).toEqual(["provisioned", replay]);

    const events = await adminQuery("select id from public.hone_billing_events where id in ($1,$2)", [event, otherEvent]);
    expect(events.rows).toHaveLength(replay === "duplicate" ? 1 : 2);
    const attempts = await adminQuery(
      "select id, state, studio_id, customer_id, subscription_id from public.hone_signup_attempts where user_id=$1",
      [user],
    );
    expect(attempts.rows).toEqual([{
      id, state: "paid", studio_id: expect.any(String), customer_id: customer, subscription_id: subscription,
    }]);
    const studio = attempts.rows[0].studio_id;
    const owners = await adminQuery(
      "select studio_id, role, active from public.practitioners where user_id=$1", [user],
    );
    expect(owners.rows).toEqual([{ studio_id: studio, role: "owner", active: true }]);
    const studios = await adminQuery("select id from public.studios where owner_email=$1", [user + "@example.test"]);
    expect(studios.rows).toEqual([{ id: studio }]);
    const country = await adminQuery(
      "select payment_country, payment_currency from public.studio_payment_jurisdictions where studio_id=$1", [studio],
    );
    expect(country.rows).toEqual([{ payment_country: "US", payment_currency: "usd" }]);
    const notices = await adminQuery(
      "select kind, invoice_id, sent_at, first_send_at, lease, payload_hash from public.hone_subscription_notices where attempt_id=$1", [id],
    );
    expect(notices.rows).toEqual([{
      kind: "receipt", invoice_id: invoice, sent_at: null, first_send_at: null, lease: null, payload_hash: null,
    }]);
    const welcomes = await adminQuery(
      "select source, plan, status, attempts from public.studio_welcome_emails where studio_id=$1", [studio],
    );
    expect(welcomes.rows).toEqual([{ source: "paid", plan: "studio", status: "pending", attempts: 0 }]);
  });
});
