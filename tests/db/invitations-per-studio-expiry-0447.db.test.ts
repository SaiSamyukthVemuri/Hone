import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  adminQuery,
  adminTx,
  asRole,
  closePool,
  seedStudio,
  userQuery,
  verifyAuthUser,
} from "./helpers/harness";

afterAll(async () => {
  await closePool();
});

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> => (await adminQuery(text, params)).rows as T[];
const freshEmail = () => `inv0447-${randomUUID().slice(0, 8)}@harness.local`;

async function newUser(email: string): Promise<string> {
  const id = randomUUID();
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [id, email]);
  await verifyAuthUser(id);
  return id;
}

async function invite(studioId: string, email: string, expiresAt?: string): Promise<string> {
  const [row] = await q<{ id: string }>(
    `insert into public.pending_invitations (studio_id, email, role, display_name, expires_at)
     values ($1, $2, 'practitioner', 'Invited', coalesce($3::timestamptz, now() + interval '14 days')) returning id`,
    [studioId, email, expiresAt ?? null],
  );
  return row.id;
}

const status = async (id: string) => (await q<{ status: string }>(`select status from public.pending_invitations where id = $1`, [id]))[0].status;
const past = () => new Date(Date.now() - 60_000).toISOString();
const acceptById = async (userId: string, inviteId: string) =>
  (await q<{ r: Record<string, unknown> }>(`select public.admin_accept_pending_invitation($1, $2) as r`, [userId, inviteId]))[0].r;
const acceptLegacy = async (userId: string) =>
  (await q<{ r: Record<string, unknown> }>(`select public.admin_accept_pending_invitation($1) as r`, [userId]))[0].r;

describe("0447 one pending invitation per studio and email", () => {
  it("two studios can each hold a pending invitation for the same address, in any letter case", async () => {
    const a = await seedStudio("inv0447a");
    const b = await seedStudio("inv0447b");
    const email = freshEmail();
    await invite(a.studioId, email);
    const second = await invite(b.studioId, email.toUpperCase());
    expect(await status(second)).toBe("pending");
  });

  it("a second pending invitation for the same address at the same studio is refused 23505", async () => {
    const a = await seedStudio("inv0447c");
    const email = freshEmail();
    await invite(a.studioId, email);
    await expect(invite(a.studioId, email.toUpperCase())).rejects.toMatchObject({ code: "23505" });
  });

  it("every row has expires_at, and a new invitation defaults to 14 days out", async () => {
    const a = await seedStudio("inv0447d");
    const id = await invite(a.studioId, freshEmail());
    const [r] = await q<{ days: number }>(`select round(extract(epoch from (expires_at - created_at)) / 86400) as days from public.pending_invitations where id = $1`, [id]);
    expect(Number(r.days)).toBe(14);
    const [{ n }] = await q<{ n: number }>(`select count(*)::int as n from public.pending_invitations where expires_at is null`);
    expect(n).toBe(0);
  });
});

describe("0447 ends no open invitation at apply (operator decision, 23 Dec)", () => {
  const body = (path: string) => readFileSync(path, "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
  const UP = body("supabase/migrations/0447_pending_invitations_per_studio_expiry.sql");
  const DOWN = body("supabase/rollbacks/0447_pending_invitations_per_studio_expiry.down.sql");
  const UNDO = new Error("undo the replayed apply");

  it("applied over invitations of every age, an open one still works and has 14 fresh days; a closed one stays closed", async () => {
    const a = await seedStudio("inv0447apply");
    const [old, revoked, accepted] = [freshEmail(), freshEmail(), freshEmail()];
    const [oldUser, revokedUser, acceptedUser] = [await newUser(old), await newUser(revoked), await newUser(accepted)];
    const seen = await adminTx(async (x) => {
      // The way back refuses an address that is open at two studios; other tests leave such rows. Undone with the rest.
      await x(`update public.pending_invitations set status = 'revoked' where status = 'pending'`);
      await x("set constraints all immediate");
      await x(DOWN);
      const ins = async (email: string, age: string, status: string) =>
        (await x(
          `insert into public.pending_invitations (studio_id, email, role, display_name, status, created_at)
           values ($1, $2, 'practitioner', 'Invited', $3, now() - $4::interval) returning id`,
          [a.studioId, email, status, age],
        )).rows[0].id as string;
      const open = [await ins(old, "141 days", "pending"), await ins(freshEmail(), "15 days", "pending"), await ins(freshEmail(), "0 seconds", "pending")];
      const closed = [await ins(revoked, "141 days", "revoked"), await ins(accepted, "141 days", "accepted")];
      const count = async () => (await x(`select count(*)::int as n from public.pending_invitations where status = 'pending'`)).rows[0].n as number;
      const before = await count();
      await x("set constraints all immediate");
      await x(UP);
      const lost = before - (await count());
      const read = async (ids: string[]) => (await x(
        `select status, round(extract(epoch from (expires_at - now())) / 86400)::int as days
           from public.pending_invitations where id = any($1::uuid[]) order by array_position($1::uuid[], id)`, [ids])).rows as { status: string; days: number }[];
      const openRows = await read(open), closedRows = await read(closed);
      const accept = async (user: string, id: string) =>
        (await x(`select public.admin_accept_pending_invitation($1, $2) as r`, [user, id])).rows[0].r.status as string;
      const answers = [await accept(oldUser, open[0]), await accept(revokedUser, closed[0]), await accept(acceptedUser, closed[1])];
      throw Object.assign(UNDO, { seen: { lost, openRows, closedRows: closedRows.map((r) => r.status), answers } });
    }).catch((e) => {
      if (e !== UNDO) throw e;
      return (e as Error & { seen: unknown }).seen;
    });
    expect(seen).toEqual({
      lost: 0,
      openRows: Array(3).fill({ status: "pending", days: 14 }),
      closedRows: ["revoked", "accepted"],
      answers: ["linked", "no_invitation", "no_invitation"],
    });
  });
});

describe("0447 expired is final, like accepted and revoked (HON-169)", () => {
  it("pending -> expired is allowed, and an expired invitation cannot be reopened, accepted or revoked", async () => {
    const a = await seedStudio("inv0447e");
    const id = await invite(a.studioId, freshEmail());
    await adminQuery(`update public.pending_invitations set status = 'expired' where id = $1`, [id]);
    expect(await status(id)).toBe("expired");
    for (const next of ["pending", "accepted", "revoked"]) {
      await expect(adminQuery(`update public.pending_invitations set status = $2 where id = $1`, [id, next])).rejects.toMatchObject({
        code: "23514",
        message: expect.stringMatching(/already expired, which is final/),
      });
    }
    expect(await status(id)).toBe("expired");
  });

  it("the owner cannot reopen an expired invitation under row security either", async () => {
    const a = await seedStudio("inv0447f");
    const id = await invite(a.studioId, freshEmail());
    await adminQuery(`update public.pending_invitations set status = 'expired' where id = $1`, [id]);
    await expect(userQuery(a.userId, `update public.pending_invitations set status = 'pending' where id = $1`, [id])).rejects.toMatchObject({ code: "23514" });
  });

  it("after expiry the studio can invite the same address again", async () => {
    const a = await seedStudio("inv0447g");
    const email = freshEmail();
    const old = await invite(a.studioId, email, past());
    await adminQuery(`select public.expire_pending_invitations($1, $2)`, [a.studioId, email]);
    const fresh = await invite(a.studioId, email);
    expect([await status(old), await status(fresh)]).toEqual(["expired", "pending"]);
  });
});

describe("inviting again after an invitation lapsed", () => {
  const end = (user: string, id: string, studioId: string) => userQuery(
    user,
    `update public.pending_invitations set status = 'revoked'
      where id = $1 and studio_id = $2 and status = 'pending' and expires_at <= now() returning id`,
    [id, studioId],
  );
  const inviteAs = (user: string, studioId: string, email: string, invitedBy: string) => userQuery(
    user,
    `insert into public.pending_invitations (studio_id, email, role, display_name, invited_by) values ($1, $2, 'practitioner', 'Invited', $3)`,
    [studioId, email, invitedBy],
  );

  it("an owner ends their own studio's lapsed invitation and invites the same address, under row security", async () => {
    const a = await seedStudio("inv0447own1");
    const b = await seedStudio("inv0447own2");
    const email = freshEmail();
    const old = await invite(a.studioId, email, past());
    expect((await end(b.userId, old, a.studioId)).rowCount).toBe(0);
    expect(await status(old)).toBe("pending");
    expect((await end(a.userId, old, a.studioId)).rowCount).toBe(1);
    await inviteAs(a.userId, a.studioId, email, a.practitionerId);
    const rows = await q<{ status: string; live: boolean }>(
      `select status, expires_at > now() as live from public.pending_invitations where studio_id = $1 and email = $2 order by created_at`,
      [a.studioId, email],
    );
    expect(rows).toEqual([{ status: "revoked", live: false }, { status: "pending", live: true }]);
  });

  it("an open invitation is not ended by the same statement", async () => {
    const a = await seedStudio("inv0447own3");
    const open = await invite(a.studioId, freshEmail());
    expect((await end(a.userId, open, a.studioId)).rowCount).toBe(0);
    expect(await status(open)).toBe("pending");
  });

  it("two operators sending a new owner invitation at once leave exactly one", async () => {
    const a = await seedStudio("inv0447op");
    const email = freshEmail();
    await adminQuery(`update public.studios set owner_email = $2 where id = $1`, [a.studioId, email]);
    await adminQuery(
      `insert into public.pending_invitations (studio_id, email, role, expires_at) values ($1, $2, 'owner', now() - interval '1 day')`,
      [a.studioId, email],
    );
    // Committed calls as the service role: asRole rolls back, which would hide the second insert's collision.
    const asService = (sql: string) => adminTx(async (x) => {
      await x("set local role service_role");
      return (await x(sql, [a.studioId, email])).rows[0].r as unknown;
    });
    const send = async () => {
      await asService(`select public.expire_pending_invitations($1, $2) as r`);
      return asService(`select public.hone_admin_invite_studio_owner($1, $2, 'Owner', false) as r`);
    };
    const results = await Promise.allSettled([send(), send()]);
    expect(results.filter((r) => r.status === "fulfilled" && r.value === "invited")).toHaveLength(1);
    const rows = await q<{ status: string }>(`select status from public.pending_invitations where studio_id = $1 and role = 'owner' order by status`, [a.studioId]);
    expect(rows.map((r) => r.status)).toEqual(["expired", "pending"]);
  });
});

describe("0447 sweeper", () => {
  it("expires only overdue pending rows in its scope and returns how many", async () => {
    const a = await seedStudio("inv0447h");
    const b = await seedStudio("inv0447i");
    const overdue = await invite(a.studioId, freshEmail(), past());
    const live = await invite(a.studioId, freshEmail());
    const otherStudio = await invite(b.studioId, freshEmail(), past());
    const revoked = await invite(a.studioId, freshEmail(), past());
    await adminQuery(`update public.pending_invitations set status = 'revoked' where id = $1`, [revoked]);
    const [{ n }] = await q<{ n: number }>(`select public.expire_pending_invitations($1) as n`, [a.studioId]);
    expect(n).toBe(1);
    expect([await status(overdue), await status(live), await status(otherStudio), await status(revoked)]).toEqual(["expired", "pending", "pending", "revoked"]);
  });

  it("scoped by email, it touches only that address", async () => {
    const a = await seedStudio("inv0447j");
    const email = freshEmail();
    const mine = await invite(a.studioId, email, past());
    const other = await invite(a.studioId, freshEmail(), past());
    const [{ n }] = await q<{ n: number }>(`select public.expire_pending_invitations($1, $2) as n`, [a.studioId, ` ${email.toUpperCase()} `]);
    expect(n).toBe(1);
    expect([await status(mine), await status(other)]).toEqual(["expired", "pending"]);
  });
});

describe("0447 acceptance by chosen invitation", () => {
  it("with invitations from two studios, the legacy call answers ambiguous and the by-id call links only the chosen studio", async () => {
    const a = await seedStudio("inv0447k");
    const b = await seedStudio("inv0447l");
    const email = freshEmail();
    const user = await newUser(email);
    const atA = await invite(a.studioId, email);
    const atB = await invite(b.studioId, email);
    expect(await acceptLegacy(user)).toEqual({ status: "ambiguous", choose_studio: false });
    expect(await acceptById(user, atB)).toMatchObject({ status: "linked" });
    expect([await status(atA), await status(atB)]).toEqual(["pending", "accepted"]);
    const members = await q<{ studio_id: string }>(`select studio_id from public.practitioners where user_id = $1 and active`, [user]);
    expect(members.map((m) => m.studio_id)).toEqual([b.studioId]);
  });

  it("with two unexpired invitations, the caller's legacy reconcile and my_pending_invitation answer ambiguous and pick neither", async () => {
    const a = await seedStudio("inv0447amb1");
    const b = await seedStudio("inv0447amb2");
    const email = freshEmail();
    const user = await newUser(email);
    const atA = await invite(a.studioId, email);
    const atB = await invite(b.studioId, email.toUpperCase());
    expect((await userQuery(user, `select public.reconcile_my_pending_invitation() as r`)).rows[0].r).toEqual({ status: "ambiguous", choose_studio: false });
    expect((await userQuery(user, `select public.my_pending_invitation() as r`)).rows[0].r).toEqual({ status: "ambiguous" });
    expect(await acceptLegacy(user)).toEqual({ status: "ambiguous", choose_studio: false });
    expect([await status(atA), await status(atB)]).toEqual(["pending", "pending"]);
    expect(await q(`select 1 from public.practitioners where user_id = $1`, [user])).toEqual([]);
  });

  it("an id whose email is not the caller's, or that does not exist, answers no_invitation and changes nothing", async () => {
    const a = await seedStudio("inv0447m");
    const theirs = await invite(a.studioId, freshEmail());
    const user = await newUser(freshEmail());
    expect(await acceptById(user, theirs)).toEqual({ status: "no_invitation", choose_studio: false });
    expect(await acceptById(user, randomUUID())).toEqual({ status: "no_invitation", choose_studio: false });
    expect(await status(theirs)).toBe("pending");
  });

  it("an expired invitation is refused by id and ignored by the legacy call, even before the sweeper runs", async () => {
    const a = await seedStudio("inv0447n");
    const email = freshEmail();
    const user = await newUser(email);
    const id = await invite(a.studioId, email, past());
    expect(await acceptById(user, id)).toEqual({ status: "expired", choose_studio: false });
    expect(await acceptLegacy(user)).toEqual({ status: "no_invitation", choose_studio: false });
    const reconciled = await userQuery(user, `select public.reconcile_my_pending_invitation() as r`);
    expect(reconciled.rows[0].r).toEqual({ status: "no_invitation", choose_studio: false });
    const byId = await userQuery(user, `select public.reconcile_my_pending_invitation($1) as r`, [id]);
    expect(byId.rows[0].r).toEqual({ status: "expired", choose_studio: false });
    expect(await status(id)).toBe("pending");
  });

  it("the legacy call still accepts the single unexpired invitation", async () => {
    const a = await seedStudio("inv0447o");
    const email = freshEmail();
    const user = await newUser(email);
    await invite(a.studioId, freshEmail());
    const id = await invite(a.studioId, email);
    await invite((await seedStudio("inv0447p")).studioId, email, past());
    expect(await acceptLegacy(user)).toMatchObject({ status: "linked" });
    expect(await status(id)).toBe("accepted");
  });

  it("my_pending_invitations lists only the caller's unexpired pending invitations, oldest first", async () => {
    const a = await seedStudio("inv0447q");
    const b = await seedStudio("inv0447r");
    const c = await seedStudio("inv0447s");
    const email = freshEmail();
    const user = await newUser(email);
    const first = await invite(a.studioId, email);
    const second = await invite(b.studioId, email);
    await invite(c.studioId, email, past());
    await invite(a.studioId, freshEmail());
    const r = await userQuery(user, `select public.my_pending_invitations() as r`);
    const list = r.rows[0].r as { id: string; role: string; studio_name: string; expires_at: string }[];
    expect(list.map((x) => x.id)).toEqual([first, second]);
    expect(Object.keys(list[0]).sort()).toEqual(["expires_at", "id", "role", "studio_name"]);
    const nobody = await newUser(freshEmail());
    expect((await userQuery(nobody, `select public.my_pending_invitations() as r`)).rows[0].r).toEqual([]);
  });
});

describe("0447 signup hook admits only an unexpired invitation", () => {
  const decide = async (email: string) =>
    (await q<{ r: Record<string, unknown> }>(`select public.hone_before_user_created($1::jsonb) as r`, [
      JSON.stringify({ metadata: { name: "before-user-created" }, user: { email } }),
    ]))[0].r;

  it("an unexpired invitation allows sign-up; an expired one, swept or not, is refused", async () => {
    const [{ open }] = await q<{ open: boolean }>(`select self_serve_open as open from public.auth_signup_policy where id = 1`);
    expect(open).toBe(false);
    const a = await seedStudio("inv0447t");
    const live = freshEmail();
    const overdue = freshEmail();
    await invite(a.studioId, live);
    await invite(a.studioId, overdue, past());
    expect(await decide(live)).toEqual({});
    expect(await decide(overdue)).toMatchObject({ error: { http_code: 403 } });
    await adminQuery(`select public.expire_pending_invitations($1)`, [a.studioId]);
    expect(await decide(overdue)).toMatchObject({ error: { http_code: 403 } });
  });
});

describe("0447 execute privileges", () => {
  const priv = async (sig: string) =>
    (await q<{ a: boolean; u: boolean; s: boolean }>(
      `select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u,
              has_function_privilege('service_role', $1, 'execute') s`,
      [sig],
    ))[0];

  it.each([
    ["public.my_pending_invitations()", { a: false, u: true, s: false }],
    ["public.reconcile_my_pending_invitation(uuid)", { a: false, u: true, s: false }],
    ["public.admin_accept_pending_invitation(uuid,uuid)", { a: false, u: false, s: true }],
    ["public.expire_pending_invitations(uuid,text)", { a: false, u: false, s: true }],
    ["public.pending_invitations_final_status_guard()", { a: false, u: false, s: false }],
    ["public.hone_before_user_created(jsonb)", { a: false, u: false, s: false }],
  ])("%s", async (sig, expected) => {
    expect(await priv(sig)).toEqual(expected);
  });

  it("an authenticated caller cannot run the sweeper or accept for someone else", async () => {
    await expect(asRole("authenticated", (x) => x(`select public.expire_pending_invitations()`))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole("authenticated", (x) => x(`select public.admin_accept_pending_invitation($1, $2)`, [randomUUID(), randomUUID()]))).rejects.toMatchObject({ code: "42501" });
  });
});

describe("0447 consent is never reused across studios (HON-212, operator decision 9 Dec)", () => {
  const reconcile = async (user: string, id?: string) =>
    (id === undefined
      ? await userQuery(user, `select public.reconcile_my_pending_invitation() as r`)
      : await userQuery(user, `select public.reconcile_my_pending_invitation($1) as r`, [id])
    ).rows[0].r as Record<string, unknown>;
  const activeStudios = async (user: string) =>
    (await q<{ studio_id: string }>(`select studio_id from public.practitioners where user_id = $1 and active order by studio_id`, [user])).map((m) => m.studio_id);
  const anyMembershipAt = async (studioId: string, user: string) =>
    (await q(
      `select 1 from public.practitioners where studio_id = $1 and user_id = $2
       union all select 1 from public.studio_receptionists where studio_id = $1 and user_id = $2`,
      [studioId, user],
    )).length;

  it("a member of studio A with a pending invitation from B: reconcile answers acceptance_required and B stays pending", async () => {
    const a = await seedStudio("inv0447xa");
    const b = await seedStudio("inv0447xb");
    const email = freshEmail();
    const user = await newUser(email);
    const atA = await invite(a.studioId, email);
    const atB = await invite(b.studioId, email);
    expect(await acceptById(user, atA)).toMatchObject({ status: "linked" });
    expect(await reconcile(user)).toMatchObject({ status: "acceptance_required", choose_studio: false });
    expect(await reconcile(user, atB)).toMatchObject({ status: "acceptance_required", choose_studio: false });
    expect([await status(atA), await status(atB)]).toEqual(["accepted", "pending"]);
    expect(await activeStudios(user)).toEqual([a.studioId]);
    expect(await anyMembershipAt(b.studioId, user)).toBe(0);
  });

  it("current consent on an INACTIVE membership elsewhere does not link a new studio either", async () => {
    const a = await seedStudio("inv0447ya");
    const b = await seedStudio("inv0447yb");
    const email = freshEmail();
    const user = await newUser(email);
    await adminQuery(
      `insert into public.practitioners (studio_id, user_id, display_name, email, role, active,
         terms_accepted_at, terms_version, privacy_accepted_at, privacy_version)
       values ($1, $2, 'Existing', $3, 'practitioner', false,
         now(), public.current_terms_version(), now(), public.current_privacy_version())`,
      [a.studioId, user, email],
    );
    const atB = await invite(b.studioId, email);
    expect(await reconcile(user)).toMatchObject({ status: "acceptance_required", choose_studio: false });
    expect(await status(atB)).toBe("pending");
    expect(await activeStudios(user)).toEqual([]);
    expect(await anyMembershipAt(b.studioId, user)).toBe(0);
  });

  it("the same studio re-inviting an active member still reconciles as already_linked", async () => {
    const a = await seedStudio("inv0447za");
    const email = freshEmail();
    const user = await newUser(email);
    expect(await acceptById(user, await invite(a.studioId, email))).toMatchObject({ status: "linked" });
    const again = await invite(a.studioId, email);
    expect(await reconcile(user)).toMatchObject({ status: "already_linked", choose_studio: false });
    expect(await status(again)).toBe("accepted");
    expect(await activeStudios(user)).toEqual([a.studioId]);
  });
});
