import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, verifyAuthUser } from "./helpers/harness";
import {
  deliverOwnerSignupAlerts,
  deliverStudioSignupAlert,
  sweepSignupAlerts,
  type SignupAlertClaim,
  type SignupAlertDeps,
  type SignupAlertStore,
} from "@/lib/platform-alerts/signup-alert";
import { resolveOperatorAlertRoute } from "@/lib/platform-alerts/routing";

// HON-84 contract (Sam, 5 Dec): EXACTLY ONE signup email to the founder's inbox per new studio, ACROSS BOTH alert types, counted
// BY RECIPIENT ADDRESS. The real 0413 commands and the real sender, with a recording fake transport. The one stand-in address is
// configured on EVERY list that could reach it (signups, ops, leads), so an email from any path to any list is counted.
//
//   invited path  Admin invitation -> the owner's acceptance (admin_accept_pending_invitation) -> the activation drain
//   paid path     #1878's provisioning shape (owner inserted active in one statement) -> the paid drain by studio, whose
//                 content is #1878's "Paid Hone studio created" email, routed through paid_studio_created
//
// Nothing is sent: the transport is an in-memory recorder. Only harness addresses appear here.

afterAll(async () => {
  await closePool();
});

const FOUNDER = "founder@harness.local";
const EVERY_LIST = { SIGNUP_ALERT_RECIPIENTS: FOUNDER, OPS_ALERT_EMAILS: FOUNDER, LEAD_ALERT_RECIPIENTS: FOUNDER };
const tag = () => randomUUID().slice(0, 8);

const pgStore: SignupAlertStore = {
  async claimForOwner(userId) {
    const r = await adminQuery(`select * from public.claim_owner_signup_alerts($1)`, [userId]);
    return r.rows.map((x) => ({ studioId: x.studio_id, attemptId: x.attempt_id, deliveryKey: x.delivery_key }));
  },
  async claimForStudio(studioId) {
    const r = await adminQuery(`select * from public.claim_studio_signup_alert($1)`, [studioId]);
    const x = r.rows[0];
    return x ? { studioId: x.studio_id, attemptId: x.attempt_id, deliveryKey: x.delivery_key } : null;
  },
  // Unscoped here; the sweep tests below scope it to their own studio (see scoped()), because other DB files sweep in parallel.
  async claimDue(limit) {
    const r = await adminQuery(`select * from public.claim_due_signup_alerts($1, null)`, [limit]);
    return r.rows.map((x) => ({ studioId: x.studio_id, attemptId: x.attempt_id, deliveryKey: x.delivery_key }));
  },
  async finish(claim: SignupAlertClaim, result) {
    await adminQuery(`select public.record_studio_signup_alert_result($1, $2, $3)`, [claim.studioId, claim.attemptId, result]);
  },
};

function recorder(opts: { refuse?: () => boolean } = {}) {
  const sent: Array<{ to: string[]; subject: string; key: string | undefined }> = [];
  const transport = {
    emails: {
      send: async (p: { to: string[]; subject: string }, o?: { idempotencyKey?: string }) => {
        // A refused request reaches no inbox: it is not counted as an email received.
        if (opts.refuse?.()) return { data: null, error: { name: "rate_limit_exceeded" } };
        sent.push({ to: [...p.to], subject: p.subject, key: o?.idempotencyKey });
        return { data: { id: `msg_${sent.length}` }, error: null };
      },
    },
  };
  const deps: SignupAlertDeps = {
    store: pgStore,
    transport,
    env: EVERY_LIST,
    from: "Hone <hello@harness.local>",
    retry: { maxAttempts: 3, backoffMs: [0, 0], budgetMs: 2_000, minAttemptMs: 1 },
  };
  /** Emails received per address, across every email type. */
  const perAddress = () => {
    const counts: Record<string, number> = {};
    for (const m of sent) for (const to of m.to) counts[to] = (counts[to] ?? 0) + 1;
    return counts;
  };
  return { sent, deps, perAddress };
}

// #1878's paid email content, as its renderer produces it (subject shape only matters here).
const paidRender = () => ({ subject: "Paid Hone studio created (Studio, 2026-12-05 10:00 UTC)", text: "Paid studio created", html: "<p>Paid studio created</p>" });

async function invitedOwner(): Promise<{ studioId: string; userId: string }> {
  const studioId = randomUUID();
  const userId = randomUUID();
  const email = `inv-${tag()}@harness.local`;
  await adminQuery(`insert into public.studios (id, name, owner_email) values ($1, $2, $3)`, [studioId, `Invited ${tag()}`, email]);
  await adminQuery(`insert into public.pending_invitations (studio_id, email, role, display_name) values ($1, $2, 'owner', 'Owner')`, [
    studioId,
    email,
  ]);
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [userId, email]);
  await verifyAuthUser(userId);
  return { studioId, userId };
}

async function paidOwner(): Promise<{ studioId: string; userId: string }> {
  const studioId = randomUUID();
  const userId = randomUUID();
  const email = `paid-${tag()}@harness.local`;
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [userId, email]);
  // The 0387 provisioning statement's shape: studio, then the owner inserted active.
  await adminQuery(`insert into public.studios (id, name, owner_email) values ($1, $2, $3)`, [studioId, `Paid ${tag()}`, email]);
  await adminQuery(
    `insert into public.practitioners (studio_id, user_id, display_name, email, role, active) values ($1, $2, 'Owner', $3, 'owner', true)`,
    [studioId, userId, email],
  );
  return { studioId, userId };
}

async function acceptAndDrain(userId: string, deps: SignupAlertDeps) {
  const r = await adminQuery(`select public.admin_accept_pending_invitation($1) as r`, [userId]);
  const status = (r.rows[0].r as { status: string }).status;
  // The app drains after a linked or already-linked answer (app/(auth)/accept-invitation/actions.ts, the auth callback).
  if (status === "linked" || status === "already_linked") await deliverOwnerSignupAlerts(userId, deps);
  return status;
}

describe("the routing premise: the founder's address on every list", () => {
  it("both signup intents resolve to the signup list only", () => {
    for (const intent of ["owner_verified", "paid_studio_created"] as const) {
      expect(resolveOperatorAlertRoute(intent, EVERY_LIST)).toMatchObject({ ok: true, list: "signups", recipients: [FOUNDER] });
    }
  });
});

describe("invited path: exactly one email to the founder", () => {
  it("first sign-in 1; a second sign-in 0 more; a retried acceptance 0 more", async () => {
    const h = recorder();
    const { userId } = await invitedOwner();
    expect(await acceptAndDrain(userId, h.deps)).toBe("linked");
    expect(h.perAddress()).toEqual({ [FOUNDER]: 1 });

    // A second sign-in: the callback drains again on an already-linked owner.
    await deliverOwnerSignupAlerts(userId, h.deps);
    // A retried acceptance (double submit): the invitation is accepted, so no_invitation, and a drain anyway.
    expect(await acceptAndDrain(userId, h.deps)).toBe("no_invitation");
    await deliverOwnerSignupAlerts(userId, h.deps);
    expect(h.perAddress()).toEqual({ [FOUNDER]: 1 });
    expect(h.sent[0].subject).toBe("[Hone] New studio owner activated");
  });

  it("a concurrent pair of drains (double-submitted acceptance) sends one", async () => {
    const h = recorder();
    const { userId } = await invitedOwner();
    await adminQuery(`select public.admin_accept_pending_invitation($1)`, [userId]);
    await Promise.all([deliverOwnerSignupAlerts(userId, h.deps), deliverOwnerSignupAlerts(userId, h.deps)]);
    expect(h.perAddress()).toEqual({ [FOUNDER]: 1 });
  });
});

describe("paid path: exactly one email to the founder across both email types", () => {
  it("provisioning + the paid drain 1; the owner's sign-in 0 more; a Stripe replay + re-drain 0 more", async () => {
    const h = recorder();
    const { studioId, userId } = await paidOwner();
    await deliverStudioSignupAlert(studioId, h.deps, paidRender);
    expect(h.perAddress()).toEqual({ [FOUNDER]: 1 });

    // The owner signs in (the activation drain runs for them).
    await deliverOwnerSignupAlerts(userId, h.deps);
    // A replayed invoice.paid re-runs the paid drain, twice.
    await deliverStudioSignupAlert(studioId, h.deps, paidRender);
    await deliverStudioSignupAlert(studioId, h.deps, paidRender);
    expect(h.perAddress()).toEqual({ [FOUNDER]: 1 });
    expect(h.sent.map((m) => m.subject)).toEqual([paidRender().subject]);
  });

  it("if the owner's sign-in drains first, that is the one email and the paid drain sends none", async () => {
    const h = recorder();
    const { studioId, userId } = await paidOwner();
    await deliverOwnerSignupAlerts(userId, h.deps);
    await deliverStudioSignupAlert(studioId, h.deps, paidRender);
    expect(h.perAddress()).toEqual({ [FOUNDER]: 1 });
  });

  it("a concurrent pair (paid drain and owner drain at once, and two webhook deliveries at once) sends one", async () => {
    for (let i = 0; i < 4; i++) {
      const h = recorder();
      const { studioId, userId } = await paidOwner();
      await Promise.all([
        deliverStudioSignupAlert(studioId, h.deps, paidRender),
        deliverStudioSignupAlert(studioId, h.deps, paidRender),
        deliverOwnerSignupAlerts(userId, h.deps),
      ]);
      expect(h.perAddress(), `round ${i}`).toEqual({ [FOUNDER]: 1 });
    }
  });
});

describe("an alert left owed is sent later, exactly once (Codex P2 on #1955)", () => {
  // The sweep is the daily recovery run (app/api/cron/lead-alerts). Other tests' owed rows may be swept too, so each count below is
  // for the studio under test, by its delivery key.
  async function keyOf(studioId: string): Promise<string> {
    const r = await adminQuery(`select delivery_key from public.studio_signup_alerts where studio_id = $1`, [studioId]);
    return `hone-studio-signup-${r.rows[0].delivery_key}`;
  }
  const forStudio = (h: ReturnType<typeof recorder>, key: string) => h.sent.filter((m) => m.key === key).flatMap((m) => m.to);
  // The sweep, scoped to the studio under test: other DB files sweep in parallel and must not take, or be taken by, this one.
  async function sweepUntilQuiet(deps: SignupAlertDeps, studioId: string) {
    const store: SignupAlertStore = {
      ...deps.store,
      async claimDue(limit) {
        const r = await adminQuery(`select * from public.claim_due_signup_alerts($1, $2::uuid[])`, [limit, [studioId]]);
        return r.rows.map((x) => ({ studioId: x.studio_id, attemptId: x.attempt_id, deliveryKey: x.delivery_key }));
      },
    };
    for (let i = 0; i < 5; i++) if ((await sweepSignupAlerts({ ...deps, store }, 50)).claimed === 0) return;
  }

  it("rate-limited at activation: 0 then; the sweep sends 1; a later sweep, sign-in and paid drain send 0 more", async () => {
    let refusing = true;
    const h = recorder({ refuse: () => refusing });
    const { studioId, userId } = await invitedOwner();
    expect(await acceptAndDrain(userId, h.deps)).toBe("linked");
    const key = await keyOf(studioId);
    expect(forStudio(h, key)).toEqual([]);
    refusing = false;
    await sweepUntilQuiet(h.deps, studioId);
    expect(forStudio(h, key)).toEqual([FOUNDER]);
    await sweepUntilQuiet(h.deps, studioId);
    await deliverOwnerSignupAlerts(userId, h.deps);
    await deliverStudioSignupAlert(studioId, h.deps, paidRender);
    expect(forStudio(h, key)).toEqual([FOUNDER]);
  });

  it("unconfigured at activation: nothing is claimed; once configured, the sweep sends 1 and no more", async () => {
    const h = recorder();
    const { studioId, userId } = await paidOwner();
    await deliverStudioSignupAlert(studioId, { ...h.deps, env: {} }, paidRender);
    await deliverOwnerSignupAlerts(userId, { ...h.deps, env: {} });
    const key = await keyOf(studioId);
    expect(h.sent).toEqual([]);
    await sweepUntilQuiet(h.deps, studioId);
    await sweepUntilQuiet(h.deps, studioId);
    await deliverStudioSignupAlert(studioId, h.deps, paidRender);
    expect(forStudio(h, key)).toEqual([FOUNDER]);
  });

  it("accepted but not recorded, then stale past the provider's key window: recorded unconfirmed and never re-sent", async () => {
    const h = recorder();
    const { studioId, userId } = await paidOwner();
    const lostFinish: SignupAlertDeps = { ...h.deps, store: { ...pgStore, finish: async () => { throw new Error("store down"); } } };
    await deliverStudioSignupAlert(studioId, lostFinish, paidRender);
    const key = await keyOf(studioId);
    expect(forStudio(h, key)).toEqual([FOUNDER]);
    await adminQuery(
      `update public.studio_signup_alerts set first_attempted_at = now() - interval '25 hours', last_attempted_at = now() - interval '25 hours' where studio_id = $1`,
      [studioId],
    );
    await sweepUntilQuiet(h.deps, studioId);
    await deliverOwnerSignupAlerts(userId, h.deps);
    await deliverStudioSignupAlert(studioId, h.deps, paidRender);
    expect(forStudio(h, key)).toEqual([FOUNDER]);
    const r = await adminQuery(`select status from public.studio_signup_alerts where studio_id = $1`, [studioId]);
    expect(r.rows[0].status).toBe("unconfirmed");
  });
});
