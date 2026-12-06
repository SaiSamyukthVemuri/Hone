import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  adminQuery,
  asUser,
  closePool,
  seedMember,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";

const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

let dayCursor = 0;
function nextDayOffset(): number {
  dayCursor += 1;
  return dayCursor;
}

type ApptStatus = "confirmed" | "cancelled" | "completed" | "no_show";

async function mkAppt(opts: {
  studio: SeededStudio;
  when: "past" | "future";
  status?: ApptStatus;
  practitionerId?: string | null;
}): Promise<string> {
  const offset = nextDayOffset();
  const sign = opts.when === "past" ? "-" : "+";
  const r = await adminQuery(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, starts_at, ends_at,
        duration_minutes, status, cancellation_token_hash)
     values (gen_random_uuid(), $1, $2, $3,
             now() ${sign} make_interval(days => $4::int),
             now() ${sign} make_interval(days => $4::int) + interval '60 minutes',
             60, $5, $6)
     returning id`,
    [
      opts.studio.studioId,
      opts.practitionerId === undefined
        ? opts.studio.practitionerId
        : opts.practitionerId,
      opts.studio.clientId,
      offset,
      opts.status ?? "confirmed",
      hash64(),
    ],
  );
  return r.rows[0].id as string;
}

type ApptSnapshot = {
  row: Record<string, unknown>;
  auditCount: number;
};

const statusOf = (s: ApptSnapshot) => s.row.status as string;

async function snapshot(id: string): Promise<ApptSnapshot> {
  const r = await adminQuery(
    `select to_jsonb(a) as row,
            (select count(*)::int from public.appointment_audit aa
              where aa.appointment_id = a.id) as audit_count
       from public.appointments a
      where a.id = $1`,
    [id],
  );
  expect(r.rowCount, `snapshot target ${id} must exist`).toBe(1);
  return {
    row: r.rows[0].row as Record<string, unknown>,
    auditCount: r.rows[0].audit_count as number,
  };
}

function expectUnchanged(
  before: ApptSnapshot,
  after: ApptSnapshot,
  label: string,
): void {
  expect(
    after.row,
    `${label}: NO column of the appointments row may change`,
  ).toEqual(before.row);
  expect(
    after.auditCount,
    `${label}: appointment_audit row count must not change`,
  ).toBe(before.auditCount);
}

async function auditRows(apptId: string): Promise<
  Array<{
    actor_type: string;
    actor_id: string | null;
    action: string;
    details: Record<string, unknown> | null;
    created_at: Date;
  }>
> {
  const r = await adminQuery(
    `select actor_type, actor_id, action, details, created_at
       from public.appointment_audit
      where appointment_id = $1
      order by created_at, action`,
    [apptId],
  );
  return r.rows;
}

function markComplete(
  apptId: string,
  studioId: string,
  practitionerId: string,
): Promise<unknown> {
  return adminQuery(`select public.mark_appointment_complete($1, $2, $3)`, [
    apptId,
    studioId,
    practitionerId,
  ]);
}

async function markNoShow(
  apptId: string,
  studioId: string,
  practitionerId: string,
): Promise<string> {
  const r = await adminQuery(
    `select public.mark_appointment_no_show($1, $2, $3) as result`,
    [apptId, studioId, practitionerId],
  );
  return r.rows[0].result as string;
}

async function cancelAppt(
  apptId: string,
  studioId: string,
  practitionerId: string,
  reason: string | null,
): Promise<string> {
  const r = await adminQuery(
    `select public.practitioner_cancel_appointment($1, $2, $3, $4) as result`,
    [apptId, studioId, practitionerId, reason],
  );
  return r.rows[0].result as string;
}

let A: SeededStudio;
let B: SeededStudio;
let memberA: { userId: string; practitionerId: string };
let inactiveA: { userId: string; practitionerId: string };

beforeAll(async () => {
  A = await seedStudio("lifecycle-a");
  B = await seedStudio("lifecycle-b");
  memberA = await seedMember(A, "lifecycle-a-member");
  inactiveA = await seedMember(A, "lifecycle-a-inactive");
  await adminQuery(`update public.practitioners set active = false where id = $1`, [
    inactiveA.practitionerId,
  ]);
  for (const s of [A, B]) {
    await adminQuery(`update public.studios set buffer_minutes = 0 where id = $1`, [
      s.studioId,
    ]);
  }
});

afterAll(async () => {
  await closePool();
});

describe("T6.1 mark_appointment_complete — unauthorized actor", () => {
  it("refuses a practitioner belonging to a DIFFERENT studio (42501, documented message)", async () => {
    const id = await mkAppt({ studio: A, when: "past" });
    const before = await snapshot(id);

    await expect(
      markComplete(id, A.studioId, B.practitionerId),
    ).rejects.toMatchObject({
      code: "42501",
      message: "practitioner is not an active member of this studio",
    });

    expectUnchanged(before, await snapshot(id), "T6.1 foreign practitioner");
  });

  it("refuses an INACTIVE practitioner of the appointment's own studio", async () => {
    const id = await mkAppt({ studio: A, when: "past" });
    const before = await snapshot(id);

    await expect(
      markComplete(id, A.studioId, inactiveA.practitionerId),
    ).rejects.toMatchObject({
      code: "42501",
      message: "practitioner is not an active member of this studio",
    });

    expectUnchanged(before, await snapshot(id), "T6.1 inactive practitioner");
  });

  it("positive control: an ACTIVE practitioner of the studio completes an eligible appointment", async () => {
    const id = await mkAppt({ studio: A, when: "past" });
    await markComplete(id, A.studioId, memberA.practitionerId);

    const after = await snapshot(id);
    expect(statusOf(after)).toBe("completed");
    expect(after.auditCount).toBe(1);
  });
});

describe("T6.2 mark_appointment_complete — appointment scope", () => {
  it("an unknown appointment id raises P0002 'appointment not found'", async () => {
    await expect(
      markComplete(randomUUID(), A.studioId, A.practitionerId),
    ).rejects.toMatchObject({
      code: "P0002",
      message: "appointment not found",
    });
  });

  it("an appointment in ANOTHER studio is indistinguishable from not found", async () => {
    const bId = await mkAppt({ studio: B, when: "past" });
    const before = await snapshot(bId);

    await expect(
      markComplete(bId, A.studioId, A.practitionerId),
    ).rejects.toMatchObject({
      code: "P0002",
      message: "appointment not found",
    });

    expectUnchanged(before, await snapshot(bId), "T6.2 cross-studio appointment");
  });

  it("the unknown-id and wrong-studio failures are byte-identical (no existence oracle)", async () => {
    const bId = await mkAppt({ studio: B, when: "past" });
    const unknown = await markComplete(
      randomUUID(),
      A.studioId,
      A.practitionerId,
    ).catch((e: { code?: string; message?: string }) => e);
    const foreign = await markComplete(bId, A.studioId, A.practitionerId).catch(
      (e: { code?: string; message?: string }) => e,
    );
    const u = unknown as { code?: string; message?: string };
    const f = foreign as { code?: string; message?: string };
    expect(u.code).toBe("P0002");
    expect(f.code).toBe(u.code);
    expect(f.message).toBe(u.message);
  });
});

describe("T6.3 mark_appointment_complete — status and time gates", () => {
  const STATUS_CASES: Array<{ status: ApptStatus; label: string }> = [
    { status: "cancelled", label: "cancelled" },
    { status: "no_show", label: "no_show" },
    { status: "completed", label: "completed" },
  ];

  it("exercises every non-confirmed source status", () => {
    expect(STATUS_CASES).toHaveLength(3);
  });

  it.each(STATUS_CASES)(
    "refuses a $label appointment with P0002 and names the current status",
    async ({ status }) => {
      const id = await mkAppt({ studio: A, when: "past", status });
      const before = await snapshot(id);

      await expect(
        markComplete(id, A.studioId, A.practitionerId),
      ).rejects.toMatchObject({
        code: "P0002",
        message: `appointment is not confirmed (current: ${status})`,
      });

      expectUnchanged(before, await snapshot(id), `T6.3 ${status} source`);
    },
  );

  it("refuses a CONFIRMED appointment that has not STARTED yet", async () => {
    const id = await mkAppt({ studio: A, when: "future" });
    const before = await snapshot(id);

    await expect(
      markComplete(id, A.studioId, A.practitionerId),
    ).rejects.toMatchObject({
      code: "P0002",
      message: "appointment has not started yet",
    });

    expectUnchanged(before, await snapshot(id), "T6.3 not-yet-started appointment");
  });

  it("positive control: a PAST CONFIRMED appointment becomes completed with exactly one marked_complete audit row", async () => {
    const id = await mkAppt({ studio: A, when: "past" });
    const before = await snapshot(id);
    expect(statusOf(before)).toBe("confirmed");
    expect(before.auditCount).toBe(0);

    await markComplete(id, A.studioId, A.practitionerId);

    const after = await snapshot(id);
    expect(statusOf(after)).toBe("completed");

    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("marked_complete");
    expect(rows[0].actor_type).toBe("practitioner");
    expect(rows[0].actor_id).toBe(A.practitionerId);
  });
});

describe("T6.4 practitioner_cancel_appointment — sentinels", () => {
  it("'not_authorized' for a practitioner of another studio", async () => {
    const id = await mkAppt({ studio: A, when: "future" });
    const before = await snapshot(id);

    expect(await cancelAppt(id, A.studioId, B.practitionerId, "nope")).toBe(
      "not_authorized",
    );
    expectUnchanged(before, await snapshot(id), "T6.4 not_authorized (foreign)");
  });

  it("'not_authorized' for an INACTIVE practitioner of the studio", async () => {
    const id = await mkAppt({ studio: A, when: "future" });
    const before = await snapshot(id);

    expect(
      await cancelAppt(id, A.studioId, inactiveA.practitionerId, "nope"),
    ).toBe("not_authorized");
    expectUnchanged(before, await snapshot(id), "T6.4 not_authorized (inactive)");
  });

  it("'not_cancelable' for an appointment id that exists nowhere (0033:269-271)", async () => {
    expect(
      await cancelAppt(randomUUID(), A.studioId, A.practitionerId, "nope"),
    ).toBe("not_cancelable");
  });

  it("'not_cancelable' for a REAL appointment belonging to another studio", async () => {
    const bId = await mkAppt({ studio: B, when: "future" });
    const before = await snapshot(bId);

    expect(await cancelAppt(bId, A.studioId, A.practitionerId, "nope")).toBe(
      "not_cancelable",
    );
    expectUnchanged(before, await snapshot(bId), "T6.4 cross-studio cancel");
  });

  it("'not_cancelable' for a COMPLETED appointment", async () => {
    const id = await mkAppt({ studio: A, when: "future", status: "completed" });
    const before = await snapshot(id);

    expect(await cancelAppt(id, A.studioId, A.practitionerId, "nope")).toBe(
      "not_cancelable",
    );
    expectUnchanged(before, await snapshot(id), "T6.4 not_cancelable (completed)");
  });

  it("'not_cancelable' for a NO_SHOW appointment", async () => {
    const id = await mkAppt({ studio: A, when: "future", status: "no_show" });
    const before = await snapshot(id);

    expect(await cancelAppt(id, A.studioId, A.practitionerId, "nope")).toBe(
      "not_cancelable",
    );
    expectUnchanged(before, await snapshot(id), "T6.4 not_cancelable (no_show)");
  });

  it("'not_cancelable' once the appointment has STARTED (0033:287)", async () => {
    const id = await mkAppt({ studio: A, when: "past" });
    const before = await snapshot(id);
    expect(statusOf(before)).toBe("confirmed");

    expect(await cancelAppt(id, A.studioId, A.practitionerId, "nope")).toBe(
      "not_cancelable",
    );
    expectUnchanged(before, await snapshot(id), "T6.4 not_cancelable (started)");
  });

  it("'cancelled' on a future confirmed appointment, attributing the OWNER role", async () => {
    const id = await mkAppt({ studio: A, when: "future" });
    const result = await cancelAppt(
      id,
      A.studioId,
      A.practitionerId,
      "client asked",
    );
    expect(result).toBe("cancelled");

    const after = await snapshot(id);
    expect(statusOf(after)).toBe("cancelled");
    expect(after.row.cancelled_at).not.toBeNull();
    expect(after.row.cancelled_by).toBe("owner");
    expect(after.row.cancellation_reason).toBe("client asked");

    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("cancelled");
    expect(rows[0].actor_type).toBe("practitioner");
    expect(rows[0].actor_id).toBe(A.practitionerId);
    expect(rows[0].details).toMatchObject({
      reason: "client asked",
      role: "owner",
      source: "practitioner_action",
    });
  });

  it("'cancelled' by a NON-OWNER member attributes the 'practitioner' role", async () => {
    const id = await mkAppt({ studio: A, when: "future" });
    expect(
      await cancelAppt(id, A.studioId, memberA.practitionerId, "member cancel"),
    ).toBe("cancelled");

    const after = await snapshot(id);
    expect(after.row.cancelled_by).toBe("practitioner");

    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor_id).toBe(memberA.practitionerId);
    expect(rows[0].details).toMatchObject({ role: "practitioner" });
  });

  it("'already_cancelled' on a second call, and the second call writes NO second audit row", async () => {
    const id = await mkAppt({ studio: A, when: "future" });
    expect(await cancelAppt(id, A.studioId, A.practitionerId, "first")).toBe(
      "cancelled",
    );

    const afterFirst = await snapshot(id);
    expect(afterFirst.auditCount).toBe(1);

    expect(await cancelAppt(id, A.studioId, A.practitionerId, "second")).toBe(
      "already_cancelled",
    );

    expectUnchanged(
      afterFirst,
      await snapshot(id),
      "T6.4 already_cancelled second call",
    );
    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].details).toMatchObject({ reason: "first" });
  });
});

describe("T6.5 mark_appointment_no_show — sentinels", () => {
  it("'not_authorized' for a practitioner of another studio", async () => {
    const id = await mkAppt({ studio: A, when: "past" });
    const before = await snapshot(id);

    expect(await markNoShow(id, A.studioId, B.practitionerId)).toBe(
      "not_authorized",
    );
    expectUnchanged(before, await snapshot(id), "T6.5 not_authorized (foreign)");
  });

  it("'not_authorized' for an INACTIVE practitioner of the studio", async () => {
    const id = await mkAppt({ studio: A, when: "past" });
    const before = await snapshot(id);

    expect(await markNoShow(id, A.studioId, inactiveA.practitionerId)).toBe(
      "not_authorized",
    );
    expectUnchanged(before, await snapshot(id), "T6.5 not_authorized (inactive)");
  });

  const WRONG_STATUS_CASES: Array<{ status: ApptStatus }> = [
    { status: "cancelled" },
    { status: "completed" },
    { status: "no_show" },
  ];

  it("exercises every non-confirmed source status", () => {
    expect(WRONG_STATUS_CASES).toHaveLength(3);
  });

  it.each(WRONG_STATUS_CASES)(
    "'wrong_status' for a $status appointment",
    async ({ status }) => {
      const id = await mkAppt({ studio: A, when: "past", status });
      const before = await snapshot(id);

      expect(await markNoShow(id, A.studioId, A.practitionerId)).toBe(
        "wrong_status",
      );
      expectUnchanged(before, await snapshot(id), `T6.5 wrong_status (${status})`);
    },
  );

  it("'wrong_status' for an appointment id that exists nowhere (0033:361-363)", async () => {
    expect(await markNoShow(randomUUID(), A.studioId, A.practitionerId)).toBe(
      "wrong_status",
    );
  });

  it("'wrong_status' for a REAL past confirmed appointment belonging to another studio", async () => {
    const bId = await mkAppt({ studio: B, when: "past" });
    const before = await snapshot(bId);
    expect(statusOf(before)).toBe("confirmed");

    expect(await markNoShow(bId, A.studioId, A.practitionerId)).toBe(
      "wrong_status",
    );
    expectUnchanged(before, await snapshot(bId), "T6.5 cross-studio no-show");
  });

  it("'too_early' while ends_at is still in the future", async () => {
    const id = await mkAppt({ studio: A, when: "future" });
    const before = await snapshot(id);
    expect(statusOf(before)).toBe("confirmed");

    expect(await markNoShow(id, A.studioId, A.practitionerId)).toBe("too_early");
    expectUnchanged(before, await snapshot(id), "T6.5 too_early");
  });

  it("'marked' for an eligible past confirmed appointment, with one marked_no_show audit row", async () => {
    const id = await mkAppt({ studio: A, when: "past" });
    expect(await markNoShow(id, A.studioId, memberA.practitionerId)).toBe(
      "marked",
    );

    const after = await snapshot(id);
    expect(statusOf(after)).toBe("no_show");
    expect(after.row.cancelled_at).toBeNull();
    expect(after.row.cancelled_by).toBeNull();
    expect(after.row.cancellation_reason).toBeNull();

    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("marked_no_show");
    expect(rows[0].actor_type).toBe("practitioner");
    expect(rows[0].actor_id).toBe(memberA.practitionerId);
    expect(rows[0].details).toMatchObject({ source: "manual" });

    const actor = await adminQuery(
      `select 1 from public.practitioners p
        join public.appointments a on a.studio_id = p.studio_id
       where p.id = $1 and a.id = $2 and p.active = true`,
      [rows[0].actor_id, id],
    );
    expect(actor.rowCount).toBe(1);
  });
});

describe("T6.6 EXECUTE grants — service_role only", () => {
  const SIGNATURES = [
    "public.mark_appointment_complete(uuid, uuid, uuid)",
    "public.mark_appointment_no_show(uuid, uuid, uuid)",
    "public.practitioner_cancel_appointment(uuid, uuid, uuid, text)",
  ];

  it("all three signatures resolve to an installed function", async () => {
    expect(SIGNATURES).toHaveLength(3);
    for (const sig of SIGNATURES) {
      const r = await adminQuery(`select $1::regprocedure::oid as oid`, [sig]);
      expect(Number(r.rows[0].oid), `${sig} must exist`).toBeGreaterThan(0);
    }
  });

  it("each command name has exactly ONE installed overload", async () => {
    for (const name of [
      "mark_appointment_complete",
      "mark_appointment_no_show",
      "practitioner_cancel_appointment",
    ]) {
      const r = await adminQuery(
        `select count(*)::int as n
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname = $1`,
        [name],
      );
      expect(r.rows[0].n, `public.${name} must have exactly one overload`).toBe(1);
    }
  });

  it.each(SIGNATURES)("%s is denied to public / anon / authenticated", async (sig) => {
    const r = await adminQuery(
      `select has_function_privilege('public',        $1, 'execute') as pub,
              has_function_privilege('anon',          $1, 'execute') as anon,
              has_function_privilege('authenticated', $1, 'execute') as authenticated,
              has_function_privilege('service_role',  $1, 'execute') as service_role,
              (select p.proacl is null from pg_proc p where p.oid = $1::regprocedure)
                as acl_is_null,
              coalesce((select count(*)::int
                          from pg_proc p, aclexplode(p.proacl) a
                         where p.oid = $1::regprocedure and a.grantee = 0), 0) as public_grants
      `,
      [sig],
    );
    const row = r.rows[0];

    expect(row.acl_is_null, `${sig}: proacl must be explicit, not default`).toBe(
      false,
    );
    expect(row.pub, `${sig}: PUBLIC must NOT have EXECUTE`).toBe(false);
    expect(row.public_grants, `${sig}: PUBLIC must hold no explicit grant`).toBe(0);
    expect(row.anon, `${sig}: anon must NOT have EXECUTE`).toBe(false);
    expect(row.authenticated, `${sig}: authenticated must NOT have EXECUTE`).toBe(
      false,
    );
    expect(row.service_role, `${sig}: service_role MUST have EXECUTE`).toBe(true);
  });

  it("a real invocation as `authenticated` is refused at the PRIVILEGE layer, not by the command body", async () => {
    const id = await mkAppt({ studio: A, when: "past" });

    const err = await asUser(A.userId, (q) =>
      q(`select public.mark_appointment_complete($1, $2, $3)`, [
        id,
        A.studioId,
        A.practitionerId,
      ]),
    ).catch((e: { code?: string; message?: string }) => e);

    const e = err as { code?: string; message?: string };
    expect(e.code).toBe("42501");
    expect(e.message).toMatch(/permission denied for function/i);
    expect(e.message).not.toMatch(/active member of this studio/i);

    const after = await snapshot(id);
    expect(statusOf(after)).toBe("confirmed");
    expect(after.auditCount).toBe(0);
  });

  it("a real invocation of each sentinel-returning command as `authenticated` is refused too", async () => {
    for (const sql of [
      `select public.mark_appointment_no_show($1, $2, $3)`,
      `select public.practitioner_cancel_appointment($1, $2, $3, null)`,
    ]) {
      const id = await mkAppt({ studio: A, when: "future" });
      const err = await asUser(A.userId, (q) =>
        q(sql, [id, A.studioId, A.practitionerId]),
      ).catch((e: { code?: string; message?: string }) => e);
      const e = err as { code?: string; message?: string };
      expect(e.code, sql).toBe("42501");
      expect(e.message, sql).toMatch(/permission denied for function/i);

      const after = await snapshot(id);
      expect(statusOf(after), sql).toBe("confirmed");
      expect(after.auditCount, sql).toBe(0);
    }
  });
});

describe("T6.7 refusals are complete no-ops", () => {
  type RefusalCase = {
    name: string;
    run: () => Promise<{ id: string; before: ApptSnapshot }>;
  };

  const CASES: RefusalCase[] = [
    {
      name: "complete / foreign practitioner",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "past" });
        const before = await snapshot(id);
        await markComplete(id, A.studioId, B.practitionerId).catch(() => undefined);
        return { id, before };
      },
    },
    {
      name: "complete / inactive practitioner",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "past" });
        const before = await snapshot(id);
        await markComplete(id, A.studioId, inactiveA.practitionerId).catch(
          () => undefined,
        );
        return { id, before };
      },
    },
    {
      name: "complete / cancelled source",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "past", status: "cancelled" });
        const before = await snapshot(id);
        await markComplete(id, A.studioId, A.practitionerId).catch(() => undefined);
        return { id, before };
      },
    },
    {
      name: "complete / no_show source",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "past", status: "no_show" });
        const before = await snapshot(id);
        await markComplete(id, A.studioId, A.practitionerId).catch(() => undefined);
        return { id, before };
      },
    },
    {
      name: "complete / already completed",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "past", status: "completed" });
        const before = await snapshot(id);
        await markComplete(id, A.studioId, A.practitionerId).catch(() => undefined);
        return { id, before };
      },
    },
    {
      name: "complete / not yet ended",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "future" });
        const before = await snapshot(id);
        await markComplete(id, A.studioId, A.practitionerId).catch(() => undefined);
        return { id, before };
      },
    },
    {
      name: "cancel / not_authorized",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "future" });
        const before = await snapshot(id);
        await cancelAppt(id, A.studioId, B.practitionerId, "x");
        return { id, before };
      },
    },
    {
      name: "cancel / not_cancelable (completed)",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "future", status: "completed" });
        const before = await snapshot(id);
        await cancelAppt(id, A.studioId, A.practitionerId, "x");
        return { id, before };
      },
    },
    {
      name: "cancel / not_cancelable (no_show)",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "future", status: "no_show" });
        const before = await snapshot(id);
        await cancelAppt(id, A.studioId, A.practitionerId, "x");
        return { id, before };
      },
    },
    {
      name: "cancel / not_cancelable (already started)",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "past" });
        const before = await snapshot(id);
        await cancelAppt(id, A.studioId, A.practitionerId, "x");
        return { id, before };
      },
    },
    {
      name: "no_show / not_authorized",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "past" });
        const before = await snapshot(id);
        await markNoShow(id, A.studioId, B.practitionerId);
        return { id, before };
      },
    },
    {
      name: "no_show / wrong_status (cancelled)",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "past", status: "cancelled" });
        const before = await snapshot(id);
        await markNoShow(id, A.studioId, A.practitionerId);
        return { id, before };
      },
    },
    {
      name: "no_show / wrong_status (completed)",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "past", status: "completed" });
        const before = await snapshot(id);
        await markNoShow(id, A.studioId, A.practitionerId);
        return { id, before };
      },
    },
    {
      name: "no_show / wrong_status (no_show source)",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "past", status: "no_show" });
        const before = await snapshot(id);
        await markNoShow(id, A.studioId, A.practitionerId);
        return { id, before };
      },
    },
    {
      name: "no_show / too_early",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "future" });
        const before = await snapshot(id);
        await markNoShow(id, A.studioId, A.practitionerId);
        return { id, before };
      },
    },
    {
      name: "cancel / not_authorized (inactive actor)",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "future" });
        const before = await snapshot(id);
        await cancelAppt(id, A.studioId, inactiveA.practitionerId, "x");
        return { id, before };
      },
    },
    {
      name: "no_show / not_authorized (inactive actor)",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "past" });
        const before = await snapshot(id);
        await markNoShow(id, A.studioId, inactiveA.practitionerId);
        return { id, before };
      },
    },
    {
      name: "cancel / already_cancelled (second call)",
      run: async () => {
        const id = await mkAppt({ studio: A, when: "future" });
        await cancelAppt(id, A.studioId, A.practitionerId, "first");
        const before = await snapshot(id);
        await cancelAppt(id, A.studioId, A.practitionerId, "second");
        return { id, before };
      },
    },
    {
      name: "cancel / not_cancelable (row in another studio)",
      run: async () => {
        const id = await mkAppt({ studio: B, when: "future" });
        const before = await snapshot(id);
        await cancelAppt(id, A.studioId, A.practitionerId, "x");
        return { id, before };
      },
    },
    {
      name: "no_show / wrong_status (row in another studio)",
      run: async () => {
        const id = await mkAppt({ studio: B, when: "past" });
        const before = await snapshot(id);
        await markNoShow(id, A.studioId, A.practitionerId);
        return { id, before };
      },
    },
    {
      name: "complete / row in another studio",
      run: async () => {
        const id = await mkAppt({ studio: B, when: "past" });
        const before = await snapshot(id);
        await markComplete(id, A.studioId, A.practitionerId).catch(() => undefined);
        return { id, before };
      },
    },
  ];

  it("the table covers every refusal branch that HAS a row to leave unchanged", () => {
    expect(CASES).toHaveLength(21);
    expect(new Set(CASES.map((c) => c.name)).size).toBe(CASES.length);
    const byCommand = (prefix: string) =>
      CASES.filter((c) => c.name.startsWith(prefix)).length;
    expect(byCommand("complete /")).toBe(7);
    expect(byCommand("cancel /")).toBe(7);
    expect(byCommand("no_show /")).toBe(7);
  });

  it.each(CASES)(
    "$name leaves status, cancellation fields, timestamps and audit count untouched",
    async ({ name, run }) => {
      const { id, before } = await run();
      expectUnchanged(before, await snapshot(id), `T6.7 ${name}`);
    },
  );
});
