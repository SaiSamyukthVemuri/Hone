import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, asRole, asUser, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

vi.mock("server-only", () => ({}));

const { runWaitlistInvitationReminderSweep, sendWaitlistInvitationReminder, sendWaitlistWithdrawnNotice } = await import("@/lib/waitlist/client-notices");

const H = 3_600_000;
const ON = { HONE_WAITLIST_CLIENT_EMAILS_ENABLED: "true" } as unknown as NodeJS.ProcessEnv;
const IDENT = /^[a-z_][a-z0-9_]*$/;
const SETS = new Set(["read_waitlist_invitation_for_client_email", "read_waitlist_entry_for_client_email", "list_waitlist_invitations_to_remind"]);
const READS = [
  "read_waitlist_invitation_for_client_email(uuid,uuid)",
  "read_waitlist_entry_for_client_email(uuid,uuid)",
  "list_waitlist_invitations_to_remind(timestamptz,timestamptz,timestamptz,timestamptz,uuid,integer)",
];

// Every statement runs as service_role, as the deployed admin client does: a table or function it may not reach fails here.
function serviceRoleAdmin() {
  const run = (sql: string, params: unknown[]) => adminTx(async (q) => { await q("set local role service_role"); return (await q(sql, params)).rows; });
  const answer = async (work: () => Promise<unknown>) => {
    try {
      return { data: await work(), error: null };
    } catch (e) {
      const err = e as { code?: string; message?: string };
      return { data: null, error: { code: err.code, message: err.message } };
    }
  };
  return {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let columns = "";
      const q = {
        select: (c: string) => { columns = c.split(",").map((x) => x.trim()).join(", "); return q; },
        eq: (c: string, v: unknown) => { filters.push([c, v]); return q; },
        maybeSingle: () => answer(async () => {
          if (![table, ...columns.split(", "), ...filters.map(([c]) => c)].every((n) => IDENT.test(n))) throw new Error("bad identifier");
          const where = filters.map(([c], i) => `${c} = $${i + 1}`).join(" and ");
          return (await run(`select ${columns} from public.${table} where ${where} limit 1`, filters.map(([, v]) => v)))[0] ?? null;
        }),
      };
      return q;
    },
    rpc: (name: string, args: Record<string, unknown>) => answer(async () => {
      const keys = Object.keys(args);
      if (![name, ...keys].every((n) => IDENT.test(n))) throw new Error("bad identifier");
      const call = `public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`;
      const sql = SETS.has(name) ? `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) as r from ${call} t` : `select ${call} as r`;
      return (await run(sql, keys.map((k) => args[k])))[0].r;
    }),
  };
}

function deps(now: Date) {
  const sent: Array<{ to: string; subject: string }> = [];
  return { sent, d: { admin: serviceRoleAdmin() as never, env: ON, now: () => now, send: async (m: { to: string; subject: string }) => { sent.push(m); return { ok: true }; } } };
}

async function seedInvited(s: SeededStudio, delivery: string | null = "accepted") {
  const entryId = randomUUID();
  const invitationId = randomUUID();
  const email = `w-${entryId.slice(0, 8)}@harness.local`;
  await adminQuery(
    `insert into public.new_client_waitlist_entries (id, studio_id, name, email, status, claimed_at, claimed_by_practitioner_id, invited_at)
     values ($1,$2,'Prospect',$3,'invited', now(), $4, now())`, [entryId, s.studioId, email, s.practitionerId]);
  await adminQuery(
    `insert into public.new_client_waitlist_invitations (id, studio_id, entry_id, token_hash, issued_at, expires_at, issued_by_practitioner_id)
     values ($1,$2,$3,$4, now(), now() + interval '72 hours', $5)`,
    [invitationId, s.studioId, entryId, randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""), s.practitionerId]);
  if (delivery) await adminQuery(`select public.record_waitlist_invitation_delivery($1,$2,$3)`, [s.studioId, invitationId, delivery]);
  return { entryId, invitationId, email };
}
const switches = (s: SeededStudio, on: boolean) =>
  adminQuery(`update public.studios set send_waitlist_invitation_reminder_email = $2, send_waitlist_withdrawn_email = $2 where id = $1`, [s.studioId, on]);
const dueClock = () => new Date(Date.now() + 60 * H);

let A: SeededStudio;
let B: SeededStudio;
beforeAll(async () => {
  A = await seedStudio("wl-notice-a");
  B = await seedStudio("wl-notice-b");
});
afterAll(async () => {
  for (const s of [A, B]) await switches(s, false).catch(() => undefined);
  await closePool();
});

describe("0522 switches and reads: who may use them", () => {
  it("both switches are off for a new studio, and only its own owner's session can turn them on", async () => {
    const read = async () => (await adminQuery(`select send_waitlist_invitation_reminder_email as r, send_waitlist_withdrawn_email as w from public.studios where id = $1`, [B.studioId])).rows[0];
    expect(await read()).toEqual({ r: false, w: false });
    await asUser(A.userId, (q) => q(`update public.studios set send_waitlist_withdrawn_email = true where id = $1`, [B.studioId])).catch(() => undefined);
    expect(await read()).toEqual({ r: false, w: false });
    await asUser(B.userId, (q) => q(`update public.studios set send_waitlist_withdrawn_email = true where id = $1`, [B.studioId]));
    expect(await read()).toEqual({ r: false, w: true });
    await switches(B, false);
  });

  it("the service role still holds nothing on the waitlist tables", async () => {
    for (const t of ["new_client_waitlist_entries", "new_client_waitlist_invitations", "waitlist_followups"]) {
      await expect(asRole("service_role", (q) => q(`select 1 from public.${t} limit 1`)), t).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("each read is callable by service_role only", async () => {
    for (const fn of READS) {
      const r = await adminQuery(
        `select has_function_privilege('anon', $1, 'execute') as anon, has_function_privilege('authenticated', $1, 'execute') as authenticated,
                has_function_privilege('service_role', $1, 'execute') as service`, [`public.${fn}`]);
      expect(r.rows[0], fn).toEqual({ anon: false, authenticated: false, service: true });
    }
  });

  it("a read answers only for the studio that owns the row", async () => {
    const { entryId, invitationId } = await seedInvited(A);
    const count = async (sql: string, params: unknown[]) => (await asRole("service_role", (q) => q(sql, params))).rows.length;
    expect(await count(`select * from public.read_waitlist_invitation_for_client_email($1,$2)`, [A.studioId, invitationId])).toBe(1);
    expect(await count(`select * from public.read_waitlist_invitation_for_client_email($1,$2)`, [B.studioId, invitationId])).toBe(0);
    expect(await count(`select * from public.read_waitlist_entry_for_client_email($1,$2)`, [A.studioId, entryId])).toBe(1);
    expect(await count(`select * from public.read_waitlist_entry_for_client_email($1,$2)`, [B.studioId, entryId])).toBe(0);
  });
});

describe("the reminder on a migrated database, as the service role", () => {
  it("sends once, then is a duplicate; with the switch off it sends and claims nothing", async () => {
    const { invitationId, email } = await seedInvited(A);
    const { sent, d } = deps(dueClock());
    const args = { studioId: A.studioId, invitationId };
    await switches(A, false);
    expect(await sendWaitlistInvitationReminder(args, d)).toBe("studio_switch_off");
    await switches(A, true);
    expect(await sendWaitlistInvitationReminder(args, d)).toBe("sent");
    expect(await sendWaitlistInvitationReminder(args, d)).toBe("duplicate");
    expect(sent.map((m) => m.to)).toEqual([email]);
  });

  it("a request to leave stops the emails until the owner keeps the person on the waitlist", async () => {
    await switches(A, true);
    const { entryId, invitationId } = await seedInvited(A);
    const asked = async () => (await asRole("service_role", async (q) => [
      ...(await q(`select withdrawal_requested as r from public.read_waitlist_invitation_for_client_email($1,$2)`, [A.studioId, invitationId])).rows,
      ...(await q(`select withdrawal_requested as r from public.read_waitlist_entry_for_client_email($1,$2)`, [A.studioId, entryId])).rows,
    ])).map((x: { r: boolean }) => x.r);
    const { d } = deps(dueClock());
    const remind = () => sendWaitlistInvitationReminder({ studioId: A.studioId, invitationId }, d);
    const [f] = (await adminQuery(
      `insert into public.waitlist_followups (studio_id, entry_id, kind) values ($1,$2,'withdrawal') returning id`, [A.studioId, entryId])).rows;
    expect(await asked()).toEqual([true, true]);
    expect(await remind()).toBe("client_requested");
    await adminQuery(`update public.waitlist_followups set status = 'removed', closed_at = now() where id = $1`, [f.id]);
    expect(await asked()).toEqual([true, true]);
    await adminQuery(`update public.waitlist_followups set status = 'kept' where id = $1`, [f.id]);
    expect(await asked()).toEqual([false, false]);
    expect(await remind()).toBe("sent");
    await adminQuery(`insert into public.waitlist_followups (studio_id, entry_id, kind) values ($1,$2,'withdrawal')`, [A.studioId, entryId]);
    expect(await asked()).toEqual([true, true]);
  });

  it("the list pages in order, and leaves out reminded, undelivered and switched-off invitations", async () => {
    await switches(A, true);
    await switches(B, false);
    const mine = [await seedInvited(A), await seedInvited(A), await seedInvited(A)];
    const refused = await seedInvited(A, "refused");
    const other = await seedInvited(B);
    const now = dueClock();
    const window = [new Date(now.getTime() + H), new Date(now.getTime() + 24 * H), new Date(now.getTime() - 6 * H)];
    const page = async (after: { expires_at: string; id: string } | null, limit: number) =>
      (await asRole("service_role", (q) => q(
        `select id, studio_id, expires_at::text as expires_at from public.list_waitlist_invitations_to_remind($1,$2,$3,$4::timestamptz,$5,$6)`,
        [...window, after?.expires_at ?? null, after?.id ?? null, limit]))).rows as Array<{ id: string; studio_id: string; expires_at: string }>;
    const seen: string[] = [];
    let after: { expires_at: string; id: string } | null = null;
    for (;;) {
      const rows = await page(after, 2);
      seen.push(...rows.map((r) => r.id));
      if (rows.length < 2) break;
      after = rows[rows.length - 1];
    }
    expect(new Set(seen).size).toBe(seen.length);
    for (const m of mine) expect(seen).toContain(m.invitationId);
    expect(seen).not.toContain(refused.invitationId);
    expect(seen).not.toContain(other.invitationId);
    const { d } = deps(now);
    expect(await sendWaitlistInvitationReminder({ studioId: A.studioId, invitationId: mine[0].invitationId }, d)).toBe("sent");
    expect((await page(null, 500)).map((r) => r.id)).not.toContain(mine[0].invitationId);
  });

  it("the sweep reminds every due person once across two runs", async () => {
    await switches(A, true);
    const due = [await seedInvited(A), await seedInvited(A)];
    const { sent, d } = deps(dueClock());
    expect((await runWaitlistInvitationReminderSweep(d)).complete).toBe(true);
    await runWaitlistInvitationReminderSweep(d);
    for (const p of due) expect(sent.filter((m) => m.to === p.email)).toHaveLength(1);
  });
});

describe("the withdrawn notice on a migrated database, as the service role", () => {
  it("a release names the withdrawn invitation, and the removal that follows is not a second notice", async () => {
    await switches(A, true);
    const { entryId, email } = await seedInvited(A);
    const { sent, d } = deps(new Date());
    expect((await adminQuery(`select public.release_new_client_waitlist_entry($1,$2,$3) as r`, [A.studioId, entryId, A.userId])).rows[0].r).toBe("released");
    expect(await sendWaitlistWithdrawnNotice({ studioId: A.studioId, entryId, action: "release" }, d)).toBe("sent");
    expect((await adminQuery(`select public.remove_new_client_waitlist_entry($1,$2,$3) as r`, [A.studioId, entryId, A.userId])).rows[0].r).toBe("removed");
    expect(await sendWaitlistWithdrawnNotice({ studioId: A.studioId, entryId, action: "remove" }, d)).toBe("suppressed");
    expect(sent.map((m) => m.to)).toEqual([email]);
    expect(sent[0].subject).toContain("was withdrawn");
  });

  it("withdrawing a second invitation of the same person sends its own notice", async () => {
    await switches(A, true);
    const { entryId, email } = await seedInvited(A);
    const { sent, d } = deps(new Date());
    const release = async () => {
      expect((await adminQuery(`select public.release_new_client_waitlist_entry($1,$2,$3) as r`, [A.studioId, entryId, A.userId])).rows[0].r).toBe("released");
      return sendWaitlistWithdrawnNotice({ studioId: A.studioId, entryId, action: "release" }, d);
    };
    expect(await release()).toBe("sent");
    for (const [fn, result] of [["requeue_new_client_waitlist_entry", "requeued"], ["claim_new_client_waitlist_entry", "claimed"]]) {
      expect((await adminQuery(`select public.${fn}($1,$2,$3) as r`, [A.studioId, entryId, A.userId])).rows[0].r).toBe(result);
    }
    await adminQuery(`update public.new_client_waitlist_entries set status = 'invited', invited_at = now() where id = $1`, [entryId]);
    await adminQuery(
      `insert into public.new_client_waitlist_invitations (id, studio_id, entry_id, token_hash, issued_at, expires_at, issued_by_practitioner_id)
       values ($1,$2,$3,$4, now(), now() + interval '72 hours', $5)`,
      [randomUUID(), A.studioId, entryId, randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""), A.practitionerId]);
    expect(await release()).toBe("sent");
    expect(sent.map((m) => m.to)).toEqual([email, email]);
  });
});
