import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, closePool, enableFrontDesk, userQuery, verifyAuthUser } from "./helpers/harness";

// HON-84 / 0413: the durable once-per-studio "signup alert" record. EXACTLY ONE signup email per new studio, whichever path
// announces it: the invited owner's activation, or (#1878) the paid signup's studio creation. Both paths claim THIS row.
//
// * A row is OWED (pending) the first time a studio has an active owner bound to a signed-in account, whichever path
//   activated it: the invitation acceptance command, the sign-in reconciliation, or a direct provisioning insert (the shape
//   #1878's paid signup uses). Nothing is owed for an invitation alone, a receptionist or practitioner, or a later owner.
// * claim_owner_signup_alerts (activation path, by owner) and claim_studio_signup_alert (paid path, by studio) hand each owed
//   row to ONE claimer across BOTH commands; a repeat, a replay or a concurrent claim on either gets nothing.
// * record_studio_signup_alert_result is compare-and-set on the claim's attempt.
// * Browser roles can neither read the record nor call the commands.

afterAll(async () => {
  await closePool();
});

const tag = () => randomUUID().slice(0, 8);

async function newAuthUser(prefix: string): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = `${prefix}-${tag()}@harness.local`;
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [id, email]);
  await verifyAuthUser(id);
  return { id, email };
}

async function bareStudio(label: string): Promise<string> {
  const id = randomUUID();
  await adminQuery(`insert into public.studios (id, name, owner_email) values ($1, $2, $3)`, [
    id,
    `Harness ${label} ${tag()}`,
    `${label}-${tag()}@harness.local`,
  ]);
  return id;
}

async function invite(studioId: string, email: string, role: "owner" | "practitioner" | "receptionist"): Promise<void> {
  await adminQuery(
    `insert into public.pending_invitations (studio_id, email, role, display_name) values ($1, $2, $3, 'Invited')`,
    [studioId, email, role],
  );
}

async function accept(userId: string): Promise<Record<string, unknown>> {
  const r = await adminQuery(`select public.admin_accept_pending_invitation($1) as r`, [userId]);
  return r.rows[0].r as Record<string, unknown>;
}

async function reconcile(userId: string): Promise<Record<string, unknown>> {
  const r = await userQuery(userId, `select public.reconcile_my_pending_invitation() as r`);
  return r.rows[0].r as Record<string, unknown>;
}

type Claimed = { studio_id: string; attempt_id: string; delivery_key: string };

async function claim(userId: string): Promise<Claimed[]> {
  const r = await adminQuery(`select * from public.claim_owner_signup_alerts($1)`, [userId]);
  return r.rows as Claimed[];
}

async function claimStudio(studioId: string): Promise<Claimed | null> {
  const r = await adminQuery(`select * from public.claim_studio_signup_alert($1)`, [studioId]);
  return (r.rows[0] as Claimed | undefined) ?? null;
}

// Every sweep here is SCOPED to the test's own studios: other DB files (and #1878's) sweep in parallel, and an unscoped claim
// here would take, and leave 'sending', a studio another file is waiting to send (the cross-file race found on #1878's full run).
async function claimDue(limit: number, studios: string[]): Promise<Claimed[]> {
  const r = await adminQuery(`select * from public.claim_due_signup_alerts($1, $2::uuid[])`, [limit, studios]);
  return r.rows as Claimed[];
}

async function record(studioId: string, attemptId: string, status: string): Promise<boolean> {
  const r = await adminQuery(`select public.record_studio_signup_alert_result($1, $2, $3) as applied`, [studioId, attemptId, status]);
  return r.rows[0].applied === true;
}

async function row(studioId: string) {
  const r = await adminQuery(
    `select status, attempts, delivery_key, attempt_id, sent_at from public.studio_signup_alerts where studio_id = $1`,
    [studioId],
  );
  return r.rows[0] ?? null;
}

async function insertOwner(studioId: string, userId: string, email: string, active = true): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active) values ($1, $2, $3, 'Owner', $4, 'owner', $5)`,
    [id, studioId, userId, email, active],
  );
  return id;
}

describe("what makes an alert owed", () => {
  it("an invitation alone owes nothing; the owner's acceptance owes exactly one", async () => {
    const studio = await bareStudio("invited");
    const owner = await newAuthUser("owner");
    await invite(studio, owner.email, "owner");
    expect(await row(studio)).toBeNull();

    expect((await accept(owner.id)).status).toBe("linked");
    expect(await row(studio)).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("sign-in reconciliation never links an owner invitation (0447), so it owes nothing until acceptance", async () => {
    const elsewhere = await bareStudio("evidence");
    const target = await bareStudio("target");
    const owner = await newAuthUser("recon");
    // Even current-version acceptance evidence from another studio no longer lets reconciliation link (0447).
    await adminQuery(
      `insert into public.practitioners (studio_id, user_id, display_name, email, role, active,
         terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
       values ($1, $2, 'P', $3, 'practitioner', true, now(), public.current_terms_version(), now(), public.current_privacy_version())`,
      [elsewhere, owner.id, owner.email],
    );
    await invite(target, owner.email, "owner");
    expect((await reconcile(owner.id)).status).toBe("acceptance_required");
    expect(await row(target)).toBeNull();
    expect((await accept(owner.id)).status).toBe("linked");
    expect(await row(target)).toMatchObject({ status: "pending" });
    // A practitioner membership never owes one.
    expect(await row(elsewhere)).toBeNull();
  });

  it("a paid-signup provisioning insert (the #1878 0387 shape: owner, active, in one statement) owes exactly one", async () => {
    const studio = await bareStudio("paid");
    const owner = await newAuthUser("paid");
    await insertOwner(studio, owner.id, owner.email);
    expect(await row(studio)).toMatchObject({ status: "pending", attempts: 0 });
    const first = await claim(owner.id);
    expect(first.map((c) => c.studio_id)).toEqual([studio]);
    expect(await claim(owner.id)).toEqual([]);
    expect(await record(studio, first[0].attempt_id, "sent")).toBe(true);
    expect(await claim(owner.id)).toEqual([]);
    const r = await adminQuery(`select count(*)::int as n from public.studio_signup_alerts where studio_id = $1`, [studio]);
    expect(r.rows[0].n).toBe(1);
  });

  it("receptionist and practitioner acceptances owe nothing", async () => {
    for (const role of ["practitioner", "receptionist"] as const) {
      const studio = await bareStudio(role);
      const u = await newAuthUser(role);
      // #1878 (0390): a receptionist invitation needs the studio's Front Desk switched on and a seat.
      if (role === "receptionist") await enableFrontDesk(studio, 1);
      await invite(studio, u.email, role);
      expect((await accept(u.id)).status).toBe("linked");
      expect(await row(studio), role).toBeNull();
    }
  });

  it("an inactive owner row owes nothing until it becomes active", async () => {
    const studio = await bareStudio("inactive");
    const u = await newAuthUser("inactive");
    const id = await insertOwner(studio, u.id, u.email, false);
    expect(await row(studio)).toBeNull();
    await adminQuery(`update public.practitioners set active = true where id = $1`, [id]);
    expect(await row(studio)).toMatchObject({ status: "pending" });
  });

  it("is keyed on the studio: a deactivate/reactivate, a second owner or a role change never owes a second one", async () => {
    const studio = await bareStudio("keyed");
    const a = await newAuthUser("a");
    const id = await insertOwner(studio, a.id, a.email);
    const [c] = await claim(a.id);
    expect(await record(studio, c.attempt_id, "sent")).toBe(true);
    const before = await row(studio);

    await adminQuery(`update public.practitioners set active = false where id = $1`, [id]);
    await adminQuery(`update public.practitioners set active = true where id = $1`, [id]);
    const b = await newAuthUser("b");
    await insertOwner(studio, b.id, b.email);
    const p = await newAuthUser("p");
    const pid = randomUUID();
    await adminQuery(
      `insert into public.practitioners (id, studio_id, user_id, display_name, email, role, active) values ($1, $2, $3, 'P', $4, 'practitioner', true)`,
      [pid, studio, p.id, p.email],
    );
    await adminQuery(`update public.practitioners set role = 'owner' where id = $1`, [pid]);

    expect(await row(studio)).toEqual(before);
    expect(await claim(a.id)).toEqual([]);
    expect(await claim(b.id)).toEqual([]);
  });
});

describe("claim: one claimer per owed alert", () => {
  it("only an active owner of the studio can have its alert claimed on their behalf", async () => {
    const studio = await bareStudio("whose");
    const owner = await newAuthUser("owner");
    const stranger = await newAuthUser("stranger");
    await insertOwner(studio, owner.id, owner.email);
    expect(await claim(stranger.id)).toEqual([]);
    expect(await row(studio)).toMatchObject({ status: "pending", attempts: 0 });
    expect(await claim(owner.id)).toHaveLength(1);
  });

  it("concurrent claims for the same owner hand the alert out exactly once", async () => {
    const studio = await bareStudio("race");
    const owner = await newAuthUser("race");
    await insertOwner(studio, owner.id, owner.email);
    const results = await Promise.all(Array.from({ length: 6 }, () => claim(owner.id)));
    expect(results.flat()).toHaveLength(1);
    expect(await row(studio)).toMatchObject({ status: "sending", attempts: 1 });
  });

  it("a live claim is not re-claimable; a stale one (15 minutes) is, under the SAME delivery key", async () => {
    const studio = await bareStudio("stale");
    const owner = await newAuthUser("stale");
    await insertOwner(studio, owner.id, owner.email);
    const [first] = await claim(owner.id);
    expect(await claim(owner.id)).toEqual([]);
    await adminQuery(
      `update public.studio_signup_alerts set last_attempted_at = now() - interval '16 minutes' where studio_id = $1`,
      [studio],
    );
    const [second] = await claim(owner.id);
    expect(second.delivery_key).toBe(first.delivery_key);
    expect(second.attempt_id).not.toBe(first.attempt_id);
    // The superseded attempt can no longer write its result.
    expect(await record(studio, first.attempt_id, "sent")).toBe(false);
    expect(await record(studio, second.attempt_id, "sent")).toBe(true);
    expect(await row(studio)).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("pending goes back to the pool; sent, unconfirmed and failed are final", async () => {
    for (const final of ["sent", "unconfirmed", "failed"]) {
      const studio = await bareStudio(final);
      const owner = await newAuthUser(final);
      await insertOwner(studio, owner.id, owner.email);
      const [c] = await claim(owner.id);
      expect(await record(studio, c.attempt_id, final)).toBe(true);
      expect(await claim(owner.id), final).toEqual([]);
      expect((await row(studio)).status).toBe(final);
    }
    const studio = await bareStudio("again");
    const owner = await newAuthUser("again");
    await insertOwner(studio, owner.id, owner.email);
    const [c] = await claim(owner.id);
    expect(await record(studio, c.attempt_id, "pending")).toBe(true);
    const [again] = await claim(owner.id);
    expect(again.delivery_key).toBe(c.delivery_key);
  });

  it("sent_at is stamped only by a sent result, and an unknown status is refused", async () => {
    const studio = await bareStudio("stamp");
    const owner = await newAuthUser("stamp");
    await insertOwner(studio, owner.id, owner.email);
    const [c] = await claim(owner.id);
    await expect(record(studio, c.attempt_id, "preexisting")).rejects.toThrow(/invalid/i);
    await expect(record(studio, c.attempt_id, "sending")).rejects.toThrow(/invalid/i);
    expect(await record(studio, c.attempt_id, "sent")).toBe(true);
    expect((await row(studio)).sent_at).not.toBeNull();
  });
});

describe("the paid path claims the same record by studio (#1878's provisioning, Stripe replays)", () => {
  it("provisioning owes one; the studio claim takes it; a replay, an owner sign-in drain and a second claim get nothing", async () => {
    const studio = await bareStudio("paid-claim");
    const owner = await newAuthUser("paid-claim");
    await insertOwner(studio, owner.id, owner.email);
    const first = await claimStudio(studio);
    expect(first?.studio_id).toBe(studio);
    expect(await claimStudio(studio)).toBeNull();
    expect(await claim(owner.id)).toEqual([]);
    expect(await record(studio, first!.attempt_id, "sent")).toBe(true);
    expect(await claimStudio(studio)).toBeNull();
    expect(await claim(owner.id)).toEqual([]);
    expect(await row(studio)).toMatchObject({ status: "sent", attempts: 1 });
  });

  it("an owner-path claim first leaves nothing for the paid path (either order, one email)", async () => {
    const studio = await bareStudio("owner-first");
    const owner = await newAuthUser("owner-first");
    await insertOwner(studio, owner.id, owner.email);
    expect(await claim(owner.id)).toHaveLength(1);
    expect(await claimStudio(studio)).toBeNull();
  });

  it("a concurrent pair, one claim on each path, hands the record out once", async () => {
    for (let i = 0; i < 5; i++) {
      const studio = await bareStudio(`pair-${i}`);
      const owner = await newAuthUser(`pair-${i}`);
      await insertOwner(studio, owner.id, owner.email);
      const [byStudio, byOwner, byStudio2, byOwner2] = await Promise.all([claimStudio(studio), claim(owner.id), claimStudio(studio), claim(owner.id)]);
      const won = [byStudio, byStudio2].filter(Boolean).length + byOwner.length + byOwner2.length;
      expect(won, `round ${i}`).toBe(1);
      expect(await row(studio)).toMatchObject({ status: "sending", attempts: 1 });
    }
  });

  it("a studio with no active owner, or one that was announced before 0413 (preexisting), is never claimed by studio", async () => {
    const empty = await bareStudio("no-owner");
    expect(await claimStudio(empty)).toBeNull();
    expect(await row(empty)).toBeNull();

    const old = await bareStudio("preexisting");
    const owner = await newAuthUser("preexisting");
    await insertOwner(old, owner.id, owner.email);
    await adminQuery(`update public.studio_signup_alerts set status = 'preexisting' where studio_id = $1`, [old]);
    expect(await claimStudio(old)).toBeNull();
    expect(await claim(owner.id)).toEqual([]);
  });

  it("claims by studio even when the row is missing (an owner activated while the trigger was absent), at most once", async () => {
    const studio = await bareStudio("missing-row");
    const owner = await newAuthUser("missing-row");
    await insertOwner(studio, owner.id, owner.email);
    await adminQuery(`delete from public.studio_signup_alerts where studio_id = $1`, [studio]);
    const [a, b] = await Promise.all([claimStudio(studio), claimStudio(studio)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });
});

describe("the provider's idempotency window bounds stale-claim recovery (Codex P2 on #1955)", () => {
  // Resend keeps an idempotency key for 24 hours. A 'sending' row whose FIRST attempt is older than 23 hours may have been
  // accepted under a key the provider no longer remembers, so re-sending could mail twice: it becomes unconfirmed, never re-sent.
  async function staleSending(firstAttemptAgo: string) {
    const studio = await bareStudio("window");
    const owner = await newAuthUser("window");
    await insertOwner(studio, owner.id, owner.email);
    const [c] = await claim(owner.id);
    await adminQuery(
      `update public.studio_signup_alerts
          set first_attempted_at = now() - $2::interval, last_attempted_at = now() - interval '16 minutes'
        where studio_id = $1`,
      [studio, firstAttemptAgo],
    );
    return { studio, owner, c };
  }

  it("inside the window a stale claim is recovered under the same key", async () => {
    const { studio, owner, c } = await staleSending("22 hours");
    const [again] = await claim(owner.id);
    expect(again.delivery_key).toBe(c.delivery_key);
    expect(await row(studio)).toMatchObject({ status: "sending", attempts: 2 });
  });

  it("past the window no claim path re-sends it, and it is recorded unconfirmed", async () => {
    for (const path of ["owner", "studio", "due"] as const) {
      const { studio, owner } = await staleSending("23 hours 1 minute");
      const got = path === "owner" ? await claim(owner.id) : path === "studio" ? await claimStudio(studio) : (await claimDue(50, [studio])).filter((x) => x.studio_id === studio);
      expect(got === null || (Array.isArray(got) && got.length === 0), path).toBe(true);
      expect((await row(studio)).status, path).toBe("unconfirmed");
      expect(await claim(owner.id), path).toEqual([]);
    }
  });

  it("the window runs from the FIRST attempt: re-claims never extend it", async () => {
    const { studio, owner } = await staleSending("22 hours");
    await claim(owner.id); // recovered once, inside the window
    await adminQuery(`update public.studio_signup_alerts set last_attempted_at = now() - interval '2 hours', first_attempted_at = first_attempted_at - interval '2 hours' where studio_id = $1`, [studio]);
    expect(await claim(owner.id)).toEqual([]);
    expect((await row(studio)).status).toBe("unconfirmed");
  });

  it("a pending row (only ever refused, never possibly accepted) stays sendable at any age", async () => {
    const studio = await bareStudio("old-pending");
    const owner = await newAuthUser("old-pending");
    await insertOwner(studio, owner.id, owner.email);
    const [c] = await claim(owner.id);
    expect(await record(studio, c.attempt_id, "pending")).toBe(true);
    await adminQuery(`update public.studio_signup_alerts set first_attempted_at = now() - interval '5 days' where studio_id = $1`, [studio]);
    expect(await claim(owner.id)).toHaveLength(1);
  });
});

describe("the recovery sweep claims owed alerts across studios (Codex P2 on #1955)", () => {
  it("claims owed rows (pending, or a stale claim inside the window), never preexisting, sent or ownerless ones", async () => {
    const owed = await bareStudio("due-owed");
    const o1 = await newAuthUser("due-owed");
    await insertOwner(owed, o1.id, o1.email);
    const done = await bareStudio("due-done");
    const o2 = await newAuthUser("due-done");
    await insertOwner(done, o2.id, o2.email);
    const [c2] = await claim(o2.id);
    await record(done, c2.attempt_id, "sent");
    const old = await bareStudio("due-old");
    const o3 = await newAuthUser("due-old");
    await insertOwner(old, o3.id, o3.email);
    await adminQuery(`update public.studio_signup_alerts set status = 'preexisting' where studio_id = $1`, [old]);

    // Oldest activation first: put all three far in the past, so a full database's other owed rows cannot crowd them out.
    await adminQuery(`update public.studio_signup_alerts set activated_at = '2000-01-01T00:00:00Z' where studio_id = any($1::uuid[])`, [[owed, done, old]]);
    const mine = (rows: Claimed[]) => rows.map((x) => x.studio_id).filter((id) => [owed, done, old].includes(id));
    expect(mine(await claimDue(50, [owed, done, old]))).toEqual([owed]);
    expect(mine(await claimDue(50, [owed, done, old]))).toEqual([]);
  });

  it("bounds each run by its limit (at least 1)", async () => {
    // Statistics from before these rows make PostgreSQL choose the plan that broke the limit before 0654.
    await adminQuery("analyze public.studio_signup_alerts");
    const studios: string[] = [];
    for (let i = 0; i < 5; i++) {
      const s = await bareStudio(`lim-${i}`);
      const o = await newAuthUser(`lim-${i}`);
      await insertOwner(s, o.id, o.email);
      studios.push(s);
    }
    expect(await claimDue(2, studios)).toHaveLength(2);
    expect(await claimDue(0, studios)).toHaveLength(1);
    expect(await claimDue(50, studios)).toHaveLength(2);
    expect(await claimDue(50, studios)).toHaveLength(0);
  });

  it("a scoped sweep never claims an owed row outside its scope", async () => {
    const inside = await bareStudio("scope-in");
    const outside = await bareStudio("scope-out");
    for (const s of [inside, outside]) {
      const o = await newAuthUser("scope");
      await insertOwner(s, o.id, o.email);
    }
    expect((await claimDue(50, [inside])).map((x) => x.studio_id)).toEqual([inside]);
    expect(await row(outside)).toMatchObject({ status: "pending", attempts: 0 });
  });

  it("two concurrent sweeps and an owner drain hand each owed row out once", async () => {
    const studios: string[] = [];
    const owners: string[] = [];
    for (let i = 0; i < 4; i++) {
      const s = await bareStudio(`sweep-${i}`);
      const o = await newAuthUser(`sweep-${i}`);
      await insertOwner(s, o.id, o.email);
      studios.push(s);
      owners.push(o.id);
    }
    const results = await Promise.all([claimDue(50, studios), claimDue(50, studios), ...owners.map((o) => claim(o)), ...studios.map((s) => claimStudio(s))]);
    const handed = results.flatMap((r) => (r === null ? [] : Array.isArray(r) ? r : [r])).map((x) => x.studio_id).filter((id) => studios.includes(id));
    expect(handed.sort()).toEqual([...studios].sort());
  });
});

describe("privileges", () => {
  it("anon and authenticated can call neither command, and cannot read the record", async () => {
    const u = await newAuthUser("probe");
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select * from public.claim_owner_signup_alerts($1)`, [u.id]))).rejects.toThrow(
        /permission denied/i,
      );
      await expect(asRole(role, (q) => q(`select * from public.claim_studio_signup_alert($1)`, [randomUUID()]))).rejects.toThrow(
        /permission denied/i,
      );
      await expect(asRole(role, (q) => q(`select * from public.claim_due_signup_alerts(1, null)`))).rejects.toThrow(/permission denied/i);
      await expect(
        asRole(role, (q) => q(`select public.record_studio_signup_alert_result($1, $2, 'sent')`, [randomUUID(), randomUUID()])),
      ).rejects.toThrow(/permission denied/i);
      await expect(asRole(role, (q) => q(`select * from public.studio_signup_alerts`))).rejects.toThrow(/permission denied/i);
    }
  });

  it("service_role can call both commands but cannot read or write the table directly", async () => {
    const u = await newAuthUser("svc");
    await expect(asRole("service_role", (q) => q(`select * from public.claim_owner_signup_alerts($1)`, [u.id]))).resolves.toBeTruthy();
    await expect(asRole("service_role", (q) => q(`select * from public.claim_studio_signup_alert($1)`, [randomUUID()]))).resolves.toBeTruthy();
    await expect(
      asRole("service_role", (q) => q(`select public.record_studio_signup_alert_result($1, $2, 'sent')`, [randomUUID(), randomUUID()])),
    ).resolves.toBeTruthy();
    await expect(asRole("service_role", (q) => q(`select * from public.studio_signup_alerts`))).rejects.toThrow(/permission denied/i);
  });

  it("no browser or service role can execute the trigger function", async () => {
    const r = await adminQuery(
      `select r.rolname, has_function_privilege(r.rolname, 'public.note_studio_owner_activation()', 'execute') as can
         from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role')`,
    );
    expect(r.rows.filter((x) => x.can)).toEqual([]);
  });
});
