import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { assertMayMutateFrontDeskRollout } from "./helpers/rollout-mutation-guard";
import {
  adminQuery,
  asRole,
  asUser,
  closePool,
  seedLegacyRecordStatus,
  seedMember,
  seedSession,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";

// HON-135 / HON-152, Sam decision 5 (18 Dec), migration 0561: owner-configured "Care provided" shortcuts.
// A shortcut is only ever a suggestion. A care action exists only after a practitioner confirms it through
// record_session_care_actions; no other path, trigger, default or command writes one.

let a: SeededStudio;
let b: SeededStudio;

type Q = (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

async function createShortcut(userId: string, studioId: string, label: string) {
  return asUser(userId, async (q: Q) => {
    const r = await q(`select * from public.create_studio_care_shortcut($1, $2)`, [studioId, label]);
    return r.rows[0] as { result: string; shortcut_id: string | null };
  });
}

async function liveActions(sessionId: string) {
  const r = await adminQuery(
    `select id, shortcut_id, label_snapshot, recorded_by_practitioner_id from public.session_care_actions
      where session_id = $1 and removed_at is null order by recorded_at, id`,
    [sessionId],
  );
  return r.rows as { id: string; shortcut_id: string; label_snapshot: string; recorded_by_practitioner_id: string }[];
}

async function allActionRows(sessionId: string) {
  const r = await adminQuery(`select count(*)::int as n from public.session_care_actions where session_id = $1`, [sessionId]);
  return r.rows[0].n as number;
}

async function record(
  userId: string,
  studio: SeededStudio,
  sessionId: string,
  opts: { seen?: string[]; add?: string[]; labels?: string[]; remove?: string[]; requestId?: string },
) {
  const add = opts.add ?? [];
  const labels =
    opts.labels ??
    (await Promise.all(
      add.map(async (id) => ((await adminQuery(`select label from public.studio_care_shortcuts where id = $1`, [id])).rows[0]?.label as string) ?? "unknown"),
    ));
  return asUser(userId, async (q: Q) => {
    const r = await q(`select * from public.record_session_care_actions($1, $2, $3, $4, $5, $6, $7)`, [
      sessionId,
      studio.clientId,
      opts.seen ?? [],
      add,
      labels,
      opts.remove ?? [],
      opts.requestId ?? randomUUID(),
    ]);
    return r.rows[0] as { result: string };
  });
}

beforeAll(async () => {
  a = await seedStudio("care-a");
  b = await seedStudio("care-b");
});
afterAll(async () => {
  await closePool();
});

describe("0561 nothing is recorded without an explicit confirmation", () => {
  it("creating a shortcut records nothing on any chart", async () => {
    const { sessionId } = await seedSession(a);
    const s = await createShortcut(a.userId, a.studioId, "Used HydraPlus post treatment");
    expect(s.result).toBe("created");
    expect(await allActionRows(sessionId)).toBe(0);
  });

  it("a new chart for a client whose last visit had a care action starts with none", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Cold compress applied");
    const { sessionId: last } = await seedSession(a);
    expect((await record(a.userId, a, last, { add: [s.shortcut_id!] })).result).toBe("saved");
    const next = await asUser(a.userId, async (q: Q) => {
      const r = await q(`select * from public.start_session($1, 'electrolysis', null, 0, $2)`, [a.clientId, a.studioId]);
      return r.rows[0] as { session_id: string; reused: boolean };
    });
    expect(next.session_id).not.toBe(last);
    expect(await allActionRows(next.session_id)).toBe(0);
  });

  it("no function, trigger or default other than the one command inserts or updates a care action", async () => {
    const writers = await adminQuery(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.prosrc ~* '(insert\\s+into|update)\\s+public\\.session_care_actions'
        order by 1`,
    );
    expect(writers.rows.map((r) => r.proname)).toEqual(["record_session_care_actions"]);
    const defaults = await adminQuery(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name in ('sessions', 'session_blocks', 'electrolysis_entries', 'appointments')
          and column_default ilike '%care%'`,
    );
    expect(defaults.rows).toEqual([]);
    const triggers = await adminQuery(
      `select t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid
        where not t.tgisinternal and c.relname <> 'session_care_actions' and c.relname <> 'studio_care_shortcuts'
          and pg_get_functiondef(t.tgfoid) ~* 'session_care_actions'`,
    );
    expect(triggers.rows).toEqual([]);
  });

  it("an empty confirmation writes nothing", async () => {
    const { sessionId } = await seedSession(a);
    expect((await record(a.userId, a, sessionId, {})).result).toBe("unchanged");
    expect(await allActionRows(sessionId)).toBe(0);
  });
});

describe("0561 confirming, removing and retrying", () => {
  it("a confirmed shortcut is stored with the label as shown and the acting practitioner", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Aloe applied");
    const colleague = await seedMember(a, "care-colleague");
    const { sessionId } = await seedSession(a);
    expect((await record(colleague.userId, a, sessionId, { add: [s.shortcut_id!] })).result).toBe("saved");
    const rows = await liveActions(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ shortcut_id: s.shortcut_id, label_snapshot: "Aloe applied", recorded_by_practitioner_id: colleague.practitionerId });
  });

  it("a retried save after a lost reply records once", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Retry once");
    const { sessionId } = await seedSession(a);
    const requestId = randomUUID();
    expect((await record(a.userId, a, sessionId, { add: [s.shortcut_id!], requestId })).result).toBe("saved");
    expect((await record(a.userId, a, sessionId, { add: [s.shortcut_id!], requestId })).result).toBe("already_saved");
    expect(await liveActions(sessionId)).toHaveLength(1);
  });

  it("a shortcut reworded after the chart loaded is refused, and nothing is written (Codex P1)", async () => {
    const c = await seedStudio("care-codex");
    const s = await createShortcut(c.userId, c.studioId, "Wording seen");
    const { sessionId } = await seedSession(c);
    const updated = await adminQuery(`select updated_at::text as updated_at from public.studio_care_shortcuts where id = $1`, [s.shortcut_id]);
    await asUser(c.userId, (q: Q) => q(`select * from public.rename_studio_care_shortcut($1, $2, $3)`, [s.shortcut_id, updated.rows[0].updated_at, "Different care"]));
    expect((await record(c.userId, c, sessionId, { add: [s.shortcut_id!], labels: ["Wording seen"] })).result).toBe("shortcut_changed");
    expect(await allActionRows(sessionId)).toBe(0);
  });

  it("a label list that does not pair with the shortcut ids is refused", async () => {
    const c = await seedStudio("care-codex");
    const s = await createShortcut(c.userId, c.studioId, "Pairs one");
    const { sessionId } = await seedSession(c);
    await expect(record(c.userId, c, sessionId, { add: [s.shortcut_id!], labels: [] })).rejects.toMatchObject({ code: "22023" });
    expect(await allActionRows(sessionId)).toBe(0);
  });

  it("a request id reused with different choices is refused, never answered 'already saved' (Codex P2)", async () => {
    const c = await seedStudio("care-codex");
    const s1 = await createShortcut(c.userId, c.studioId, "Reuse one");
    const s2 = await createShortcut(c.userId, c.studioId, "Reuse two");
    const { sessionId } = await seedSession(c);
    const requestId = randomUUID();
    expect((await record(c.userId, c, sessionId, { add: [s1.shortcut_id!], requestId })).result).toBe("saved");
    const live = (await liveActions(sessionId)).map((r) => r.id as string);
    await expect(record(c.userId, c, sessionId, { seen: [], add: [s2.shortcut_id!], requestId })).rejects.toMatchObject({ code: "HN409" });
    await expect(record(c.userId, c, sessionId, { seen: live, add: [s2.shortcut_id!], requestId })).rejects.toMatchObject({ code: "HN409" });
    expect((await liveActions(sessionId)).map((r) => r.shortcut_id)).toEqual([s1.shortcut_id]);
  });

  it("a stale screen (the loaded set differs) is refused with HN409 and writes nothing", async () => {
    const s1 = await createShortcut(a.userId, a.studioId, "Stale one");
    const s2 = await createShortcut(a.userId, a.studioId, "Stale two");
    const { sessionId } = await seedSession(a);
    await record(a.userId, a, sessionId, { add: [s1.shortcut_id!] });
    await expect(record(a.userId, a, sessionId, { seen: [], add: [s2.shortcut_id!] })).rejects.toMatchObject({ code: "HN409" });
    expect((await liveActions(sessionId)).map((r) => r.shortcut_id)).toEqual([s1.shortcut_id]);
  });

  it("removal is explicit, keeps the row, and a removed action can be confirmed again", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Remove me");
    const { sessionId } = await seedSession(a);
    await record(a.userId, a, sessionId, { add: [s.shortcut_id!] });
    const [live] = await liveActions(sessionId);
    expect((await record(a.userId, a, sessionId, { seen: [live.id], remove: [live.id] })).result).toBe("saved");
    expect(await liveActions(sessionId)).toEqual([]);
    const kept = await adminQuery(`select removed_at is not null as removed, removed_by_practitioner_id from public.session_care_actions where id = $1`, [live.id]);
    expect(kept.rows[0]).toEqual({ removed: true, removed_by_practitioner_id: a.practitionerId });
    expect((await record(a.userId, a, sessionId, { add: [s.shortcut_id!] })).result).toBe("saved");
    expect(await liveActions(sessionId)).toHaveLength(1);
  });

  it("leaving a confirmed action out of a later save does not remove it", async () => {
    const s1 = await createShortcut(a.userId, a.studioId, "Stays one");
    const s2 = await createShortcut(a.userId, a.studioId, "Stays two");
    const { sessionId } = await seedSession(a);
    await record(a.userId, a, sessionId, { add: [s1.shortcut_id!] });
    const seen = (await liveActions(sessionId)).map((r) => r.id);
    await record(a.userId, a, sessionId, { seen, add: [s2.shortcut_id!] });
    expect((await liveActions(sessionId)).map((r) => r.shortcut_id).sort()).toEqual([s1.shortcut_id, s2.shortcut_id].sort());
  });

  it("care recorded or removed on a finished chart marks the chart edited, once per finish; before that it marks nothing (0558)", async () => {
    const shortcut = (await createShortcut(a.userId, a.studioId, "Aloe applied after finishing")).shortcut_id!;
    const { sessionId } = await seedSession(a);
    const edits = async () =>
      (await adminQuery(`select count(*)::int as n from public.session_chart_events where session_id = $1 and kind = 'edited_after_completion'`, [sessionId])).rows[0].n as number;
    expect((await record(a.userId, a, sessionId, { add: [shortcut] })).result).toBe("saved");
    await asUser(a.userId, (q: Q) => q(`select public.complete_session_chart($1)`, [sessionId]));
    expect(await edits(), "care saved before finishing is part of the finished chart").toBe(0);
    const [action] = await liveActions(sessionId);
    expect((await record(a.userId, a, sessionId, { seen: [action.id], remove: [action.id] })).result).toBe("saved");
    expect(await edits()).toBe(1);
    expect((await record(a.userId, a, sessionId, { add: [shortcut] })).result).toBe("saved");
    expect(await edits()).toBe(1);
  });

  it("an archived shortcut is refused and nothing is written", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Archived soon");
    const updated = await adminQuery(`select updated_at::text as updated_at from public.studio_care_shortcuts where id = $1`, [s.shortcut_id]);
    await asUser(a.userId, (q: Q) => q(`select * from public.set_studio_care_shortcut_archived($1, $2, true)`, [s.shortcut_id, updated.rows[0].updated_at]));
    const { sessionId } = await seedSession(a);
    expect((await record(a.userId, a, sessionId, { add: [s.shortcut_id!] })).result).toBe("shortcut_unavailable");
    expect(await allActionRows(sessionId)).toBe(0);
  });

  it("a rename changes future selections only; the chart keeps the label it was confirmed with", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Old wording");
    const { sessionId } = await seedSession(a);
    await record(a.userId, a, sessionId, { add: [s.shortcut_id!] });
    const updated = await adminQuery(`select updated_at::text as updated_at from public.studio_care_shortcuts where id = $1`, [s.shortcut_id]);
    const r = await asUser(a.userId, (q: Q) => q(`select * from public.rename_studio_care_shortcut($1, $2, $3)`, [s.shortcut_id, updated.rows[0].updated_at, "New wording"]));
    expect(r.rows[0].result).toBe("renamed");
    expect((await liveActions(sessionId))[0].label_snapshot).toBe("Old wording");
    const { sessionId: later } = await seedSession(a);
    await record(a.userId, a, later, { add: [s.shortcut_id!] });
    expect((await liveActions(later))[0].label_snapshot).toBe("New wording");
  });
});

describe("0561 studio scope and roles (fail-closed)", () => {
  it("a practitioner who is not the owner cannot manage shortcuts", async () => {
    const member = await seedMember(a, "care-nonowner");
    expect((await createShortcut(member.userId, a.studioId, "Not mine")).result).toBe("not_owner");
  });

  it("another studio's owner cannot create a shortcut here, and cannot see or use this studio's shortcuts", async () => {
    expect((await createShortcut(b.userId, a.studioId, "Cross studio")).result).toBe("not_owner");
    const s = await createShortcut(a.userId, a.studioId, "Same label");
    const sb = await createShortcut(b.userId, b.studioId, "Same label");
    expect(sb.result).toBe("created");
    const visible = await asUser(b.userId, (q: Q) => q(`select id from public.studio_care_shortcuts where id = $1`, [s.shortcut_id]));
    expect(visible.rows).toEqual([]);
    const { sessionId } = await seedSession(b);
    expect((await record(b.userId, b, sessionId, { add: [s.shortcut_id!] })).result).toBe("shortcut_unavailable");
    expect(await allActionRows(sessionId)).toBe(0);
  });

  it("another studio's practitioner cannot record on this studio's chart, nor read its care actions", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Private care");
    const { sessionId } = await seedSession(a);
    await record(a.userId, a, sessionId, { add: [s.shortcut_id!] });
    await expect(record(b.userId, a, sessionId, { add: [s.shortcut_id!] })).rejects.toThrow();
    const read = await asUser(b.userId, (q: Q) => q(`select id from public.session_care_actions where session_id = $1`, [sessionId]));
    expect(read.rows).toEqual([]);
    expect(await liveActions(sessionId)).toHaveLength(1);
  });

  it("a receptionist of the studio is refused and nothing is written", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Desk try");
    const { sessionId } = await seedSession(a);
    const reception = randomUUID();
    await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [reception, `care-desk-${reception.slice(0, 8)}@harness.local`]);
    let switchedOn = false;
    let enrolled = false;
    try {
      if ((await adminQuery(`select to_regclass('public.studio_front_desk_seats') is not null as gated`)).rows[0].gated) {
        await assertMayMutateFrontDeskRollout();
        switchedOn = ((await adminQuery(`update public.platform_rollouts set mode = 'pilot', updated_at = now() where key = 'front_desk' and mode = 'off'`)).rowCount ?? 0) > 0;
        enrolled = ((await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('front_desk', $1) on conflict do nothing`, [a.studioId])).rowCount ?? 0) > 0;
        await adminQuery(
          `insert into public.studio_front_desk_seats (studio_id, seats, source, reason, granted_by_admin)
           select $1, 5, 'pilot', 'fixture: synthetic test studio', 'fixture@harness.local' where not exists (select 1 from public.studio_front_desk_seats where studio_id = $1)`,
          [a.studioId],
        );
      }
      await adminQuery(`insert into public.studio_receptionists (studio_id, user_id, display_name, active) values ($1, $2, 'Front desk', true)`, [a.studioId, reception]);
    } finally {
      if (enrolled) await adminQuery(`delete from public.platform_rollout_studios where rollout_key='front_desk' and studio_id = $1`, [a.studioId]);
      if (switchedOn) await adminQuery(`update public.platform_rollouts set mode = 'off', updated_at = now() where key = 'front_desk' and mode = 'pilot'`);
    }
    await expect(record(reception, a, sessionId, { add: [s.shortcut_id!] })).rejects.toThrow();
    expect((await createShortcut(reception, a.studioId, "Desk shortcut")).result).toBe("not_owner");
    expect(await allActionRows(sessionId)).toBe(0);
  });

  it("a practitioner cannot record on another studio's session, even passing that session's own client", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Wrong studio session");
    const { sessionId } = await seedSession(b);
    await expect(record(a.userId, b, sessionId, { add: [s.shortcut_id!] })).rejects.toThrow();
    expect(await allActionRows(sessionId)).toBe(0);
  });

  it("a deleted session and a locked (legacy finalized or void) session are not writable", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Locked try");
    const { sessionId: deleted } = await seedSession(a);
    await adminQuery(`update public.sessions set deleted_at = now() where id = $1`, [deleted]);
    await expect(record(a.userId, a, deleted, { add: [s.shortcut_id!] })).rejects.toThrow(/not writable/);
    expect(await allActionRows(deleted)).toBe(0);
    for (const status of ["finalized", "void"] as const) {
      const { sessionId: locked } = await seedSession(a);
      await seedLegacyRecordStatus(locked, status);
      await expect(record(a.userId, a, locked, { add: [s.shortcut_id!] })).rejects.toThrow(/not writable/);
      expect(await allActionRows(locked)).toBe(0);
    }
  });

  it("a deactivated practitioner cannot record", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Inactive try");
    const gone = await seedMember(a, "care-inactive");
    await adminQuery(`update public.practitioners set active = false where id = $1`, [gone.practitionerId]);
    const { sessionId } = await seedSession(a);
    await expect(record(gone.userId, a, sessionId, { add: [s.shortcut_id!] })).rejects.toThrow();
    expect(await allActionRows(sessionId)).toBe(0);
  });

  it("direct writes are refused for members, the owner, anon and service_role", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Direct write");
    const { sessionId } = await seedSession(a);
    const insertAction = `insert into public.session_care_actions (studio_id, session_id, shortcut_id, label_snapshot, recorded_by_practitioner_id)
                          values ($1, $2, $3, 'x', $4)`;
    const params = [a.studioId, sessionId, s.shortcut_id, a.practitionerId];
    await expect(asUser(a.userId, (q: Q) => q(insertAction, params))).rejects.toThrow();
    await expect(asUser(a.userId, (q: Q) => q(`update public.studio_care_shortcuts set label = 'hijack' where id = $1`, [s.shortcut_id]))).rejects.toThrow();
    await expect(asRole("service_role", (q: Q) => q(insertAction, params))).rejects.toThrow();
    await expect(asRole("anon", (q: Q) => q(`select id from public.studio_care_shortcuts limit 1`))).rejects.toThrow();
    await expect(adminQuery(insertAction, params)).rejects.toThrow(/written only by/);
    expect(await allActionRows(sessionId)).toBe(0);
  });

  it("the commands are executable by authenticated only", async () => {
    const r = await adminQuery(
      `select p.proname,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('service_role', p.oid, 'execute') as service,
              has_function_privilege('authenticated', p.oid, 'execute') as authed
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('create_studio_care_shortcut', 'rename_studio_care_shortcut', 'set_studio_care_shortcut_archived',
                            'reorder_studio_care_shortcuts', 'record_session_care_actions')
        order by 1`,
    );
    expect(r.rows).toHaveLength(5);
    for (const row of r.rows) expect(row).toMatchObject({ anon: false, service: false, authed: true });
    const guard = await adminQuery(
      `select bool_or(has_function_privilege(role, 'public.guard_care_shortcut_writer()', 'execute')) as any
         from unnest(array['anon', 'authenticated', 'service_role']) role`,
    );
    expect(guard.rows[0].any).toBe(false);
  });
});

describe("0561 owner list management", () => {
  it("refuses a duplicate active label (any case) and a 21st active shortcut", async () => {
    const studio = await seedStudio("care-cap");
    expect((await createShortcut(studio.userId, studio.studioId, "Ice")).result).toBe("created");
    expect((await createShortcut(studio.userId, studio.studioId, "  ice ")).result).toBe("duplicate");
    for (let i = 2; i <= 20; i++) expect((await createShortcut(studio.userId, studio.studioId, `Care ${i}`)).result).toBe("created");
    expect((await createShortcut(studio.userId, studio.studioId, "One too many")).result).toBe("limit");
    expect((await createShortcut(studio.userId, studio.studioId, "")).result).toBe("invalid_label");
  });

  it("a rename from a stale screen is refused with HN409", async () => {
    const s = await createShortcut(a.userId, a.studioId, "Stale rename");
    await expect(
      asUser(a.userId, (q: Q) => q(`select * from public.rename_studio_care_shortcut($1, $2, $3)`, [s.shortcut_id, "2000-01-01T00:00:00Z", "Nope"])),
    ).rejects.toMatchObject({ code: "HN409" });
  });

  it("reorder takes the exact active set; anything else is HN409", async () => {
    const studio = await seedStudio("care-order");
    const x = await createShortcut(studio.userId, studio.studioId, "First");
    const y = await createShortcut(studio.userId, studio.studioId, "Second");
    const ok = await asUser(studio.userId, (q: Q) => q(`select * from public.reorder_studio_care_shortcuts($1, $2)`, [studio.studioId, [y.shortcut_id, x.shortcut_id]]));
    expect(ok.rows[0].result).toBe("reordered");
    const order = await adminQuery(`select label from public.studio_care_shortcuts where studio_id = $1 and archived_at is null order by sort_order`, [studio.studioId]);
    expect(order.rows.map((r) => r.label)).toEqual(["Second", "First"]);
    await expect(
      asUser(studio.userId, (q: Q) => q(`select * from public.reorder_studio_care_shortcuts($1, $2)`, [studio.studioId, [x.shortcut_id]])),
    ).rejects.toMatchObject({ code: "HN409" });
  });

  it("restoring an archived shortcut is refused while an active one has the same label", async () => {
    const studio = await seedStudio("care-restore");
    const s = await createShortcut(studio.userId, studio.studioId, "Twin");
    const u1 = await adminQuery(`select updated_at::text as updated_at from public.studio_care_shortcuts where id = $1`, [s.shortcut_id]);
    await asUser(studio.userId, (q: Q) => q(`select * from public.set_studio_care_shortcut_archived($1, $2, true)`, [s.shortcut_id, u1.rows[0].updated_at]));
    expect((await createShortcut(studio.userId, studio.studioId, "Twin")).result).toBe("created");
    const u2 = await adminQuery(`select updated_at::text as updated_at from public.studio_care_shortcuts where id = $1`, [s.shortcut_id]);
    const r = await asUser(studio.userId, (q: Q) => q(`select * from public.set_studio_care_shortcut_archived($1, $2, false)`, [s.shortcut_id, u2.rows[0].updated_at]));
    expect(r.rows[0].result).toBe("duplicate");
  });
});
