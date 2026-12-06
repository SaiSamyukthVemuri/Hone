import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool } from "./helpers/harness";

const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

function at(days: number, hh: number, mm = 0): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hh, mm, 0, 0);
  return d.toISOString();
}

type Fixture = {
  studioId: string;
  ownerUserId: string;
  ownerId: string;
  memberUserId: string;
  memberId: string;
  clientId: string;
  serviceId: string;
};

async function seedFixture(label: string): Promise<Fixture> {
  const studioId = randomUUID();
  const ownerUserId = randomUUID();
  const ownerId = randomUUID();
  const memberUserId = randomUUID();
  const memberId = randomUUID();
  const clientId = randomUUID();
  const serviceId = randomUUID();
  const tag = `${label}-${studioId.slice(0, 8)}`;
  const ownerEmail = `${tag}-owner@harness.local`;
  const memberEmail = `${tag}-member@harness.local`;

  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [
    ownerUserId,
    ownerEmail,
  ]);
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [
    memberUserId,
    memberEmail,
  ]);

  await adminQuery(
    `insert into public.studios
       (id, name, owner_email, timezone, buffer_minutes, slug,
        public_booking_horizon_months)
     values ($1, $2, $3, 'UTC', 0, $4, 3)`,
    [studioId, `Harness ${label}`, ownerEmail, tag],
  );

  await adminQuery(
    `insert into public.practitioners
       (id, studio_id, user_id, display_name, email, role, active)
     values ($1, $2, $3, $4, $5, 'owner', true)`,
    [ownerId, studioId, ownerUserId, `Owner ${label}`, ownerEmail],
  );
  await adminQuery(
    `insert into public.practitioners
       (id, studio_id, user_id, display_name, email, role, active)
     values ($1, $2, $3, $4, $5, 'practitioner', true)`,
    [memberId, studioId, memberUserId, `Member ${label}`, memberEmail],
  );

  await adminQuery(
    `insert into public.clients (id, studio_id, name, email) values ($1,$2,$3,$4)`,
    [clientId, studioId, `Client ${label}`, `${tag}-client@harness.local`],
  );

  await adminQuery(
    `insert into public.services
       (id, studio_id, name, default_duration_minutes, price_cents, active)
     values ($1, $2, 'Consultation', 60, 0, true)`,
    [serviceId, studioId],
  );

  await adminQuery(
    `insert into public.studio_availability_default
       (studio_id, day_of_week, is_open, open_time, close_time, practitioner_id)
     select $1, g, true, '00:00', '23:59', null from generate_series(0,6) g`,
    [studioId],
  );

  return {
    studioId,
    ownerUserId,
    ownerId,
    memberUserId,
    memberId,
    clientId,
    serviceId,
  };
}

async function mkAppt(
  f: Fixture,
  opts: {
    startsAt: string;
    status?: "confirmed" | "cancelled" | "completed" | "no_show";
    practitionerId?: string | null;
    tokenHash?: string;
  },
): Promise<{ id: string; tokenHash: string }> {
  const tokenHash = opts.tokenHash ?? hash64();
  const r = await adminQuery(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at,
        duration_minutes, status, cancellation_token_hash)
     values (gen_random_uuid(), $1, $2, $3, $4, $5::timestamptz,
             $5::timestamptz + interval '60 minutes', 60, $6, $7)
     returning id`,
    [
      f.studioId,
      opts.practitionerId === undefined ? f.ownerId : opts.practitionerId,
      f.clientId,
      f.serviceId,
      opts.startsAt,
      opts.status ?? "confirmed",
      tokenHash,
    ],
  );
  return { id: r.rows[0].id as string, tokenHash };
}

type AuditRow = {
  appointment_id: string;
  actor_type: string;
  actor_id: string | null;
  action: string;
  details: Record<string, unknown> | null;
  created_at: Date;
};

async function auditRows(apptId: string): Promise<AuditRow[]> {
  const r = await adminQuery(
    `select appointment_id, actor_type, actor_id, action, details, created_at
       from public.appointment_audit
      where appointment_id = $1
      order by created_at, action`,
    [apptId],
  );
  return r.rows as AuditRow[];
}

async function auditCount(apptId: string): Promise<number> {
  const r = await adminQuery(
    `select count(*)::int as n from public.appointment_audit where appointment_id = $1`,
    [apptId],
  );
  return r.rows[0].n as number;
}

async function statusOf(apptId: string): Promise<string> {
  const r = await adminQuery(
    `select status from public.appointments where id = $1`,
    [apptId],
  );
  expect(r.rowCount, `appointment ${apptId} must exist`).toBe(1);
  return r.rows[0].status as string;
}

async function exactTimes(
  apptId: string,
): Promise<{ startsAt: string; endsAt: string }> {
  const r = await adminQuery(
    `select starts_at::text as s, ends_at::text as e
       from public.appointments where id = $1`,
    [apptId],
  );
  return { startsAt: r.rows[0].s as string, endsAt: r.rows[0].e as string };
}

afterAll(async () => {
  await closePool();
});

describe("the set of installed appointment_audit writers is pinned", () => {
  const CORE_OF: Record<string, string> = {
    create_appointment_core: "create_internal_appointment_v2",
    move_appointment_core: "move_or_reassign_appointment",
    cancel_appointment_core: "practitioner_cancel_appointment",
    reschedule_appointment_v3: "reschedule_appointment_v2",
  };
  const EXPECTED_WRITERS = [
    "cancel_appointment_core",
    "create_appointment_core",
    "create_public_appointment",
    "mark_appointment_complete",
    "mark_appointment_no_show",
    "move_appointment_core",
    "public_cancel_appointment_with_token",
    "reschedule_appointment_v3",
    "write_appointment_audit",
  ];

  it("exactly these functions insert into public.appointment_audit", async () => {
    const r = await adminQuery(
      `select p.proname
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.prosrc ~* 'insert into public.appointment_audit'
        order by p.proname`,
    );
    expect(r.rows.map((x) => x.proname as string)).toEqual(EXPECTED_WRITERS);
  });

  it("no TRIGGER writes appointment_audit — every ROW is still written explicitly by a command", async () => {
    const t = await adminQuery(
      `select g.tgname, p.prosrc
         from pg_trigger g join pg_proc p on p.oid = g.tgfoid
        where g.tgrelid = 'public.appointment_audit'::regclass and not g.tgisinternal
        order by g.tgname`,
    );
    expect(t.rows.map((r) => r.tgname)).toEqual([
      "appointment_audit_append_only",
      "appointment_audit_derive_trusted_fields_trg",
    ]);
    for (const row of t.rows) {
      expect(
        /insert\s+into\s+(public\.)?appointment_audit/i.test(row.prosrc as string),
        `${row.tgname} must not INSERT an audit event`,
      ).toBe(false);
    }

    const onAppointments = await adminQuery(
      `select t.tgname
         from pg_trigger t join pg_proc p on p.oid = t.tgfoid
        where t.tgrelid = 'public.appointments'::regclass
          and not t.tgisinternal
          and p.prosrc ~* 'appointment_audit'`,
    );
    expect(onAppointments.rowCount).toBe(0);
  });

  it("the eight commands B2 drives are a strict subset of the installed writers", () => {
    const DRIVEN = EXPECTED_WRITERS.map((n) => CORE_OF[n] ?? n).filter(
      (n) =>
        n !== "reschedule_appointment" &&
        n !== "write_appointment_audit",
    );
    expect(DRIVEN).toHaveLength(8);
    for (const d of DRIVEN) {
      const core = Object.keys(CORE_OF).find((c) => CORE_OF[c] === d);
      expect(EXPECTED_WRITERS).toContain(core ?? d);
    }
  });
});

describe("T5.1a create_internal_appointment_v2 — one appointment, one 'created' row", () => {
  it("creates the appointment and exactly one audit row naming the ACTOR practitioner", async () => {
    const f = await seedFixture("t51-internal");
    const before = await adminQuery(
      `select count(*)::int as n from public.appointments where studio_id = $1`,
      [f.studioId],
    );
    expect(before.rows[0].n).toBe(0);

    const r = await adminQuery(
      `select * from public.create_internal_appointment_v2(
         $1, $2, $3, $4, $5, $6::timestamptz, $7, null, null, false)`,
      [
        f.studioId,
        f.ownerId, // p_actor_practitioner_id
        f.memberId, // p_target_practitioner_id
        f.clientId,
        f.serviceId,
        at(7, 10),
        hash64(),
      ],
    );
    expect(r.rows[0].result).toBe("created");
    const id = r.rows[0].appointment_id as string;

    expect(await statusOf(id)).toBe("confirmed");
    const after = await adminQuery(
      `select count(*)::int as n from public.appointments where studio_id = $1`,
      [f.studioId],
    );
    expect(after.rows[0].n).toBe(1);

    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("created");
    expect(rows[0].actor_type).toBe("practitioner");
    expect(rows[0].actor_id).toBe(f.ownerId);
    expect(rows[0].details).toMatchObject({
      source: "internal_booking_command_v2",
      target_practitioner_id: f.memberId,
    });
  });
});

describe("T5.1a create_public_appointment — one appointment, one 'created' row", () => {
  it("creates the appointment and exactly one audit row with a CLIENT actor", async () => {
    const f = await seedFixture("t51-public");
    const r = await adminQuery(
      `select * from public.create_public_appointment($1,$2,$3,$4::timestamptz,$5,$6,null)`,
      [f.studioId, f.clientId, f.serviceId, at(7, 11), hash64(), "hello"],
    );
    expect(r.rows[0].result).toBe("created");
    const id = r.rows[0].appointment_id as string;

    expect(await statusOf(id)).toBe("confirmed");

    const rows = await auditRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("created");
    expect(rows[0].actor_type).toBe("client");
    expect(rows[0].actor_id).toBeNull();
    expect(rows[0].details).toMatchObject({ source: "public_booking" });
  });
});

describe("T5.1a reschedule_appointment_v2 — cancel the original, create the successor", () => {
  it("writes 'cancelled' on the original and 'created' on the successor — two rows total", async () => {
    const f = await seedFixture("t51-resched");
    const original = await mkAppt(f, { startsAt: at(10, 14) });
    expect(await auditCount(original.id)).toBe(0);

    const r = await adminQuery(
      `select * from public.reschedule_appointment_v2($1,$2,$3::timestamptz,$4,$5,$6)`,
      [original.id, original.tokenHash, at(11, 10), hash64(), true, null],
    );
    expect(r.rows[0].result).toBe("success");
    const successorId = r.rows[0].new_appointment_id as string;
    expect(successorId).toBeTruthy();
    expect(successorId).not.toBe(original.id);

    expect(await statusOf(original.id)).toBe("cancelled");
    expect(await statusOf(successorId)).toBe("confirmed");

    const originalRows = await auditRows(original.id);
    expect(originalRows).toHaveLength(1);
    expect(originalRows[0].action).toBe("cancelled");
    expect(originalRows[0].details).toMatchObject({
      reason: "rescheduled",
      source: "reschedule_link",
      new_appointment_id: successorId,
    });

    const successorRows = await auditRows(successorId);
    expect(successorRows).toHaveLength(1);
    expect(successorRows[0].action).toBe("created");
    expect(successorRows[0].details).toMatchObject({
      source: "reschedule_link",
      original_appointment_id: original.id,
    });
  });
});

describe("T5.1a move_or_reassign_appointment — audited, but NOT a status change", () => {
  it("move-only: the appointment stays confirmed, the time changes, one 'moved' row", async () => {
    const f = await seedFixture("t51-move");
    const appt = await mkAppt(f, { startsAt: at(12, 9) });
    const t = await exactTimes(appt.id);
    const newStart = at(13, 9);

    const r = await adminQuery(
      `select * from public.move_or_reassign_appointment(
         $1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz,false)`,
      [appt.id, f.studioId, f.ownerId, null, t.startsAt, t.endsAt, newStart],
    );
    expect(r.rows[0].result).toBe("moved");

    expect(await statusOf(appt.id)).toBe("confirmed");
    const moved = await exactTimes(appt.id);
    expect(new Date(moved.startsAt).toISOString()).toBe(newStart);

    const rows = await auditRows(appt.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("moved");
    expect(rows[0].actor_type).toBe("practitioner");
    expect(rows[0].actor_id).toBe(f.ownerId);
    expect(rows[0].details).toMatchObject({
      source: "internal_move_reassign_command",
    });
  });

  it("reassign-only: the practitioner changes, the time does not, one 'reassigned' row", async () => {
    const f = await seedFixture("t51-reassign");
    const appt = await mkAppt(f, { startsAt: at(12, 15) });
    const t = await exactTimes(appt.id);

    const r = await adminQuery(
      `select * from public.move_or_reassign_appointment(
         $1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz,false)`,
      [appt.id, f.studioId, f.ownerId, f.memberId, t.startsAt, t.endsAt, t.startsAt],
    );
    expect(r.rows[0].result).toBe("reassigned");

    const row = await adminQuery(
      `select practitioner_id, starts_at::text as s, status
         from public.appointments where id = $1`,
      [appt.id],
    );
    expect(row.rows[0].practitioner_id).toBe(f.memberId);
    expect(row.rows[0].s).toBe(t.startsAt);
    expect(row.rows[0].status).toBe("confirmed");

    const rows = await auditRows(appt.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("reassigned");
  });

  it("move AND reassign: one 'moved_and_reassigned' row", async () => {
    const f = await seedFixture("t51-move-reassign");
    const appt = await mkAppt(f, { startsAt: at(12, 20) });
    const t = await exactTimes(appt.id);
    const newStart = at(14, 8);

    const r = await adminQuery(
      `select * from public.move_or_reassign_appointment(
         $1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz,false)`,
      [appt.id, f.studioId, f.ownerId, f.memberId, t.startsAt, t.endsAt, newStart],
    );
    expect(r.rows[0].result).toBe("moved_and_reassigned");

    const row = await adminQuery(
      `select practitioner_id, starts_at::text as s, status
         from public.appointments where id = $1`,
      [appt.id],
    );
    expect(row.rows[0].practitioner_id).toBe(f.memberId);
    expect(new Date(row.rows[0].s).toISOString()).toBe(newStart);
    expect(row.rows[0].status).toBe("confirmed");

    const rows = await auditRows(appt.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("moved_and_reassigned");
  });
});

describe("T5.1a public_cancel_appointment_with_token — one 'cancelled' row", () => {
  it("cancels the appointment and writes exactly one client-actor audit row", async () => {
    const f = await seedFixture("t51-tokencancel");
    const appt = await mkAppt(f, { startsAt: at(9, 13) });
    expect(await auditCount(appt.id)).toBe(0);

    const r = await adminQuery(
      `select * from public.public_cancel_appointment_with_token($1,$2,$3,$4,$5)`,
      [appt.tokenHash, "schedule_conflict", "Schedule conflict", "sorry", true],
    );
    expect(r.rows[0].result).toBe("cancelled");

    expect(await statusOf(appt.id)).toBe("cancelled");

    const rows = await auditRows(appt.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("cancelled");
    expect(rows[0].actor_type).toBe("client");
    expect(rows[0].actor_id).toBeNull();
    expect(rows[0].details).toMatchObject({ source: "public_token" });
  });
});

describe("T5.1a practitioner_cancel_appointment / mark_appointment_complete / mark_appointment_no_show", () => {
  it("practitioner cancel writes exactly one 'cancelled' row", async () => {
    const f = await seedFixture("t51-praccancel");
    const appt = await mkAppt(f, { startsAt: at(8, 9) });

    const r = await adminQuery(
      `select public.practitioner_cancel_appointment($1,$2,$3,$4) as result`,
      [appt.id, f.studioId, f.ownerId, "clinic closed"],
    );
    expect(r.rows[0].result).toBe("cancelled");
    expect(await statusOf(appt.id)).toBe("cancelled");

    const rows = await auditRows(appt.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("cancelled");
    expect(rows[0].details).toMatchObject({ source: "practitioner_action" });
  });

  it("mark complete writes exactly one 'marked_complete' row", async () => {
    const f = await seedFixture("t51-complete");
    const appt = await mkAppt(f, { startsAt: at(-3, 9) });

    await adminQuery(`select public.mark_appointment_complete($1,$2,$3)`, [
      appt.id,
      f.studioId,
      f.ownerId,
    ]);
    expect(await statusOf(appt.id)).toBe("completed");

    const rows = await auditRows(appt.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("marked_complete");
  });

  it("mark no-show writes exactly one 'marked_no_show' row", async () => {
    const f = await seedFixture("t51-noshow");
    const appt = await mkAppt(f, { startsAt: at(-4, 9) });

    const r = await adminQuery(
      `select public.mark_appointment_no_show($1,$2,$3) as result`,
      [appt.id, f.studioId, f.ownerId],
    );
    expect(r.rows[0].result).toBe("marked");
    expect(await statusOf(appt.id)).toBe("no_show");

    const rows = await auditRows(appt.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("marked_no_show");
  });
});

describe("T5.1b status transition implies a strictly greater audit count", () => {
  type Transition = {
    name: string;
    run: () => Promise<{
      id: string;
      statusBefore: string;
      auditBefore: number;
      statusAfter: string;
      auditAfter: number;
    }>;
  };

  async function measure(
    id: string,
    act: () => Promise<unknown>,
  ): Promise<{
    id: string;
    statusBefore: string;
    auditBefore: number;
    statusAfter: string;
    auditAfter: number;
  }> {
    const statusBefore = await statusOf(id);
    const auditBefore = await auditCount(id);
    await act();
    return {
      id,
      statusBefore,
      auditBefore,
      statusAfter: await statusOf(id),
      auditAfter: await auditCount(id),
    };
  }

  const TRANSITIONS: Transition[] = [
    {
      name: "confirmed -> cancelled (practitioner_cancel_appointment)",
      run: async () => {
        const f = await seedFixture("t51b-praccancel");
        const a = await mkAppt(f, { startsAt: at(15, 9) });
        return measure(a.id, () =>
          adminQuery(
            `select public.practitioner_cancel_appointment($1,$2,$3,$4)`,
            [a.id, f.studioId, f.ownerId, "x"],
          ),
        );
      },
    },
    {
      name: "confirmed -> cancelled (public_cancel_appointment_with_token)",
      run: async () => {
        const f = await seedFixture("t51b-tokencancel");
        const a = await mkAppt(f, { startsAt: at(15, 11) });
        return measure(a.id, () =>
          adminQuery(
            `select * from public.public_cancel_appointment_with_token($1,$2,$3,$4,$5)`,
            [a.tokenHash, "r", "R", "n", false],
          ),
        );
      },
    },
    {
      name: "confirmed -> cancelled (reschedule_appointment_v2, original)",
      run: async () => {
        const f = await seedFixture("t51b-resched");
        const a = await mkAppt(f, { startsAt: at(16, 9) });
        return measure(a.id, () =>
          adminQuery(
            `select * from public.reschedule_appointment_v2($1,$2,$3::timestamptz,$4,$5,$6)`,
            [a.id, a.tokenHash, at(17, 9), hash64(), true, null],
          ),
        );
      },
    },
    {
      name: "confirmed -> completed (mark_appointment_complete)",
      run: async () => {
        const f = await seedFixture("t51b-complete");
        const a = await mkAppt(f, { startsAt: at(-5, 9) });
        return measure(a.id, () =>
          adminQuery(`select public.mark_appointment_complete($1,$2,$3)`, [
            a.id,
            f.studioId,
            f.ownerId,
          ]),
        );
      },
    },
    {
      name: "confirmed -> no_show (mark_appointment_no_show)",
      run: async () => {
        const f = await seedFixture("t51b-noshow");
        const a = await mkAppt(f, { startsAt: at(-6, 9) });
        return measure(a.id, () =>
          adminQuery(`select public.mark_appointment_no_show($1,$2,$3)`, [
            a.id,
            f.studioId,
            f.ownerId,
          ]),
        );
      },
    },
  ];

  it("covers every status-changing command among the eight B2 drives", () => {
    expect(TRANSITIONS).toHaveLength(5);
    expect(new Set(TRANSITIONS.map((t) => t.name)).size).toBe(TRANSITIONS.length);
  });

  it.each(TRANSITIONS)("$name", async ({ run }) => {
    const m = await run();
    expect(m.statusAfter).not.toBe(m.statusBefore);
    expect(m.auditAfter).toBeGreaterThan(m.auditBefore);
  });
});

describe("T5.2 the action vocabulary is pinned to exact literals", () => {
  const EXPECTED = [
    "cancelled",
    "created",
    "marked_complete",
    "marked_no_show",
    "moved",
    "moved_and_reassigned",
    "reassigned",
  ];

  it("the eight commands emit exactly this action set, and nothing else", async () => {
    const f = await seedFixture("t52-vocab");
    const observed = new Set<string>();
    const record = async (id: string) => {
      for (const row of await auditRows(id)) observed.add(row.action);
    };

    const internal = await adminQuery(
      `select * from public.create_internal_appointment_v2(
         $1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`,
      [f.studioId, f.ownerId, f.ownerId, f.clientId, f.serviceId, at(20, 8), hash64()],
    );
    expect(internal.rows[0].result).toBe("created");
    await record(internal.rows[0].appointment_id as string);

    const pub = await adminQuery(
      `select * from public.create_public_appointment($1,$2,$3,$4::timestamptz,$5,null,null)`,
      [f.studioId, f.clientId, f.serviceId, at(20, 10), hash64()],
    );
    expect(pub.rows[0].result).toBe("created");
    await record(pub.rows[0].appointment_id as string);

    const mv = await mkAppt(f, { startsAt: at(21, 8) });
    let t = await exactTimes(mv.id);
    const moved = await adminQuery(
      `select * from public.move_or_reassign_appointment(
         $1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz,false)`,
      [mv.id, f.studioId, f.ownerId, null, t.startsAt, t.endsAt, at(21, 12)],
    );
    expect(moved.rows[0].result).toBe("moved");

    t = await exactTimes(mv.id);
    const reassigned = await adminQuery(
      `select * from public.move_or_reassign_appointment(
         $1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz,false)`,
      [mv.id, f.studioId, f.ownerId, f.memberId, t.startsAt, t.endsAt, t.startsAt],
    );
    expect(reassigned.rows[0].result).toBe("reassigned");

    t = await exactTimes(mv.id);
    const both = await adminQuery(
      `select * from public.move_or_reassign_appointment(
         $1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz,false)`,
      [mv.id, f.studioId, f.ownerId, f.ownerId, t.startsAt, t.endsAt, at(22, 8)],
    );
    expect(both.rows[0].result).toBe("moved_and_reassigned");
    await record(mv.id);

    const pc = await mkAppt(f, { startsAt: at(23, 8) });
    await adminQuery(
      `select public.practitioner_cancel_appointment($1,$2,$3,$4)`,
      [pc.id, f.studioId, f.ownerId, "x"],
    );
    await record(pc.id);

    const tc = await mkAppt(f, { startsAt: at(23, 10) });
    await adminQuery(
      `select * from public.public_cancel_appointment_with_token($1,$2,$3,$4,$5)`,
      [tc.tokenHash, "r", "R", "n", false],
    );
    await record(tc.id);

    const rs = await mkAppt(f, { startsAt: at(24, 8) });
    const resched = await adminQuery(
      `select * from public.reschedule_appointment_v2($1,$2,$3::timestamptz,$4,$5,$6)`,
      [rs.id, rs.tokenHash, at(25, 8), hash64(), true, null],
    );
    expect(resched.rows[0].result).toBe("success");
    await record(rs.id);
    await record(resched.rows[0].new_appointment_id as string);

    const mc = await mkAppt(f, { startsAt: at(-7, 8) });
    await adminQuery(`select public.mark_appointment_complete($1,$2,$3)`, [
      mc.id,
      f.studioId,
      f.ownerId,
    ]);
    await record(mc.id);

    const ns = await mkAppt(f, { startsAt: at(-8, 8) });
    await adminQuery(`select public.mark_appointment_no_show($1,$2,$3)`, [
      ns.id,
      f.studioId,
      f.ownerId,
    ]);
    await record(ns.id);

    expect([...observed].sort()).toEqual(EXPECTED);
  });

  it("the literal the appointment page filters on is exactly 'cancelled'", async () => {
    const f = await seedFixture("t52-cancelled-literal");
    const appt = await mkAppt(f, { startsAt: at(26, 9) });
    await adminQuery(
      `select public.practitioner_cancel_appointment($1,$2,$3,$4)`,
      [appt.id, f.studioId, f.ownerId, "x"],
    );

    const exact = await adminQuery(
      `select count(*)::int as n from public.appointment_audit
        where appointment_id = $1 and action = 'cancelled'`,
      [appt.id],
    );
    expect(exact.rows[0].n).toBe(1);
  });
});

describe("T5.3 actor model — internal practitioner commands", () => {
  type InternalCase = {
    name: string;
    run: (f: Fixture) => Promise<{ apptId: string; expectedActor: string }>;
  };

  const CASES: InternalCase[] = [
    {
      name: "create_internal_appointment_v2",
      run: async (f) => {
        const r = await adminQuery(
          `select * from public.create_internal_appointment_v2(
             $1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`,
          [f.studioId, f.ownerId, f.memberId, f.clientId, f.serviceId, at(30, 9), hash64()],
        );
        expect(r.rows[0].result).toBe("created");
        return {
          apptId: r.rows[0].appointment_id as string,
          expectedActor: f.ownerId,
        };
      },
    },
    {
      name: "move_or_reassign_appointment",
      run: async (f) => {
        const a = await mkAppt(f, { startsAt: at(31, 9) });
        const t = await exactTimes(a.id);
        const r = await adminQuery(
          `select * from public.move_or_reassign_appointment(
             $1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz,false)`,
          [a.id, f.studioId, f.ownerId, null, t.startsAt, t.endsAt, at(32, 9)],
        );
        expect(r.rows[0].result).toBe("moved");
        return { apptId: a.id, expectedActor: f.ownerId };
      },
    },
    {
      name: "practitioner_cancel_appointment",
      run: async (f) => {
        const a = await mkAppt(f, { startsAt: at(33, 9) });
        const r = await adminQuery(
          `select public.practitioner_cancel_appointment($1,$2,$3,$4) as result`,
          [a.id, f.studioId, f.memberId, "x"],
        );
        expect(r.rows[0].result).toBe("cancelled");
        return { apptId: a.id, expectedActor: f.memberId };
      },
    },
    {
      name: "mark_appointment_complete",
      run: async (f) => {
        const a = await mkAppt(f, { startsAt: at(-9, 9) });
        await adminQuery(`select public.mark_appointment_complete($1,$2,$3)`, [
          a.id,
          f.studioId,
          f.memberId,
        ]);
        return { apptId: a.id, expectedActor: f.memberId };
      },
    },
    {
      name: "mark_appointment_no_show",
      run: async (f) => {
        const a = await mkAppt(f, { startsAt: at(-10, 9) });
        const r = await adminQuery(
          `select public.mark_appointment_no_show($1,$2,$3) as result`,
          [a.id, f.studioId, f.memberId],
        );
        expect(r.rows[0].result).toBe("marked");
        return { apptId: a.id, expectedActor: f.memberId };
      },
    },
  ];

  it("covers every internal command that writes an audit row", () => {
    expect(CASES).toHaveLength(5);
    expect(new Set(CASES.map((c) => c.name)).size).toBe(CASES.length);
  });

  it.each(CASES)(
    "$name: actor_type='practitioner' and actor_id is the supplied active same-studio practitioner",
    async ({ name, run }) => {
      const f = await seedFixture(`t53-${name.slice(0, 12)}`);
      const { apptId, expectedActor } = await run(f);

      const rows = await auditRows(apptId);
      expect(rows.length, name).toBeGreaterThanOrEqual(1);
      const row = rows[rows.length - 1];

      expect(row.actor_type, name).toBe("practitioner");
      expect(row.actor_id, name).not.toBeNull();
      expect(row.actor_id, name).toBe(expectedActor);

      const resolved = await adminQuery(
        `select p.active, p.studio_id
           from public.practitioners p
          where p.id = $1`,
        [row.actor_id],
      );
      expect(resolved.rowCount, `${name}: actor_id must resolve`).toBe(1);
      expect(resolved.rows[0].active, name).toBe(true);
      expect(resolved.rows[0].studio_id, name).toBe(f.studioId);

      const appt = await adminQuery(
        `select studio_id from public.appointments where id = $1`,
        [apptId],
      );
      expect(appt.rows[0].studio_id, name).toBe(resolved.rows[0].studio_id);
    },
  );
});

describe("T5.3 actor model — public / token commands (current schema truth)", () => {
  it("create_public_appointment writes actor_type='client' with a NULL actor_id", async () => {
    const f = await seedFixture("t53-pubcreate");
    const r = await adminQuery(
      `select * from public.create_public_appointment($1,$2,$3,$4::timestamptz,$5,null,null)`,
      [f.studioId, f.clientId, f.serviceId, at(35, 9), hash64()],
    );
    expect(r.rows[0].result).toBe("created");
    const rows = await auditRows(r.rows[0].appointment_id as string);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor_type).toBe("client");
    expect(rows[0].actor_id).toBeNull();
  });

  it("public_cancel_appointment_with_token writes actor_type='client' with a NULL actor_id", async () => {
    const f = await seedFixture("t53-tokencancel");
    const a = await mkAppt(f, { startsAt: at(36, 9) });
    await adminQuery(
      `select * from public.public_cancel_appointment_with_token($1,$2,$3,$4,$5)`,
      [a.tokenHash, "r", "R", "n", false],
    );
    const rows = await auditRows(a.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].actor_type).toBe("client");
    expect(rows[0].actor_id).toBeNull();
  });

  it("reschedule_appointment_v2 writes actor_type='client' with NULL actor_id on BOTH rows", async () => {
    const f = await seedFixture("t53-resched");
    const a = await mkAppt(f, { startsAt: at(37, 9) });
    const r = await adminQuery(
      `select * from public.reschedule_appointment_v2($1,$2,$3::timestamptz,$4,$5,$6)`,
      [a.id, a.tokenHash, at(38, 9), hash64(), true, null],
    );
    expect(r.rows[0].result).toBe("success");

    for (const id of [a.id, r.rows[0].new_appointment_id as string]) {
      const rows = await auditRows(id);
      expect(rows).toHaveLength(1);
      expect(rows[0].actor_type).toBe("client");
      expect(rows[0].actor_id).toBeNull();
    }
  });

  it("the practitioner and client actor models are genuinely different", async () => {
    const f = await seedFixture("t53-split");
    const internal = await adminQuery(
      `select * from public.create_internal_appointment_v2(
         $1,$2,$3,$4,$5,$6::timestamptz,$7,null,null,false)`,
      [f.studioId, f.ownerId, f.ownerId, f.clientId, f.serviceId, at(40, 9), hash64()],
    );
    const pub = await adminQuery(
      `select * from public.create_public_appointment($1,$2,$3,$4::timestamptz,$5,null,null)`,
      [f.studioId, f.clientId, f.serviceId, at(40, 11), hash64()],
    );
    const iRow = (await auditRows(internal.rows[0].appointment_id as string))[0];
    const pRow = (await auditRows(pub.rows[0].appointment_id as string))[0];

    expect(iRow.action).toBe(pRow.action);
    expect(iRow.actor_type).not.toBe(pRow.actor_type);
    expect(iRow.actor_id).not.toBeNull();
    expect(pRow.actor_id).toBeNull();
  });
});

describe("T5.4 audit created_at is a server transaction timestamp", () => {
  async function dbClock(): Promise<Date> {
    const r = await adminQuery(`select clock_timestamp() as t`);
    return r.rows[0].t as Date;
  }

  type Case = {
    name: string;
    run: (f: Fixture) => Promise<string>;
  };

  const CASES: Case[] = [
    {
      name: "practitioner_cancel_appointment",
      run: async (f) => {
        const a = await mkAppt(f, { startsAt: at(45, 9) });
        await adminQuery(
          `select public.practitioner_cancel_appointment($1,$2,$3,$4)`,
          [a.id, f.studioId, f.ownerId, "x"],
        );
        return a.id;
      },
    },
    {
      name: "mark_appointment_complete",
      run: async (f) => {
        const a = await mkAppt(f, { startsAt: at(-11, 9) });
        await adminQuery(`select public.mark_appointment_complete($1,$2,$3)`, [
          a.id,
          f.studioId,
          f.ownerId,
        ]);
        return a.id;
      },
    },
    {
      name: "public_cancel_appointment_with_token",
      run: async (f) => {
        const a = await mkAppt(f, { startsAt: at(46, 9) });
        await adminQuery(
          `select * from public.public_cancel_appointment_with_token($1,$2,$3,$4,$5)`,
          [a.tokenHash, "r", "R", "n", false],
        );
        return a.id;
      },
    },
  ];

  it("covers one command per actor family plus a raising command", () => {
    expect(CASES).toHaveLength(3);
  });

  it.each(CASES)(
    "$name: created_at lies inside the clock_timestamp() bracket around the call",
    async ({ name, run }) => {
      const f = await seedFixture(`t54-${name.slice(0, 10)}`);
      const before = await dbClock();
      const apptId = await run(f);
      const after = await dbClock();

      const rows = await auditRows(apptId);
      expect(rows.length, name).toBeGreaterThanOrEqual(1);
      for (const row of rows) {
        expect(
          row.created_at.getTime(),
          `${name}: created_at ${row.created_at.toISOString()} must be >= ${before.toISOString()}`,
        ).toBeGreaterThanOrEqual(before.getTime());
        expect(
          row.created_at.getTime(),
          `${name}: created_at ${row.created_at.toISOString()} must be <= ${after.toISOString()}`,
        ).toBeLessThanOrEqual(after.getTime());
      }
    },
  );

  it("B5/0174: a back-dated INSERT is SILENTLY OVERWRITTEN — both rows land inside the bracket", async () => {
    const f = await seedFixture("t54-backdate");
    const a = await mkAppt(f, { startsAt: at(47, 9) });

    const before = await dbClock();
    await adminQuery(
      `select public.practitioner_cancel_appointment($1,$2,$3,$4)`,
      [a.id, f.studioId, f.ownerId, "x"],
    );
    await adminQuery(
      `insert into public.appointment_audit
         (appointment_id, actor_type, actor_id, action, details, created_at)
       values ($1, 'practitioner', $2, 'marked_complete', '{"forged":true}'::jsonb,
               now() - interval '60 seconds')`,
      [a.id, f.ownerId],
    );
    const after = await dbClock();

    const rows = await auditRows(a.id);
    expect(rows).toHaveLength(2);
    const real = rows.find((r) => r.action === "cancelled")!;
    const forged = rows.find((r) => r.action === "marked_complete")!;

    expect(real.created_at.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(real.created_at.getTime()).toBeLessThanOrEqual(after.getTime());
    expect(
      forged.created_at.getTime(),
      "a back-dated INSERT must be dragged forward to the database clock",
    ).toBeGreaterThanOrEqual(before.getTime());
    expect(forged.created_at.getTime()).toBeLessThanOrEqual(after.getTime());
  });
});

describe("T5.5 raw service_role lifecycle DML is DENIED, and the governed command audits once", () => {

  it("1-4: the raw write is REFUSED by privilege, and neither the row nor the audit trail moves", async () => {
    const f = await seedFixture("t55-denied");
    const a = await mkAppt(f, { startsAt: at(-12, 9) });
    expect(await auditCount(a.id)).toBe(0);

    const rowBefore = await adminQuery(
      `select to_jsonb(x.*) j from public.appointments x where x.id = $1`,
      [a.id],
    );

    const failure = await asRole("service_role", async (q) => {
      try {
        await q(
          `update public.appointments set status = 'completed', updated_at = now()
            where id = $1`,
          [a.id],
        );
        return null;
      } catch (e) {
        return e as { code?: string; message?: string };
      }
    });

    expect(failure, "the raw service_role status UPDATE must be refused").not.toBeNull();
    expect(failure!.code).toBe("42501");
    expect(failure!.message).toMatch(/permission denied for table appointments/i);
    expect(failure!.message).not.toMatch(/row-level security/i);

    const rowAfter = await adminQuery(
      `select to_jsonb(x.*) j from public.appointments x where x.id = $1`,
      [a.id],
    );
    expect(JSON.stringify(rowAfter.rows[0].j)).toBe(
      JSON.stringify(rowBefore.rows[0].j),
    );
    expect(await auditCount(a.id)).toBe(0);
  });

  it("5-6: the GOVERNED equivalent succeeds and emits EXACTLY ONE semantic audit row", async () => {
    const f = await seedFixture("t55-governed");
    const a = await mkAppt(f, { startsAt: at(-14, 9) });
    expect(await auditCount(a.id)).toBe(0);

    await adminQuery(`select public.mark_appointment_complete($1,$2,$3)`, [
      a.id,
      f.studioId,
      f.ownerId,
    ]);

    const status = await adminQuery(
      `select status from public.appointments where id = $1`,
      [a.id],
    );
    expect(status.rows[0].status).toBe("completed");

    const rows = await auditRows(a.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe("marked_complete");
    expect(rows[0].actor_type).toBe("practitioner");
    expect(rows[0].actor_id).toBe(f.ownerId);
  });

  it("7: the temporary B8 postcare exception is now CLOSED — no column is writable", async () => {
    const f = await seedFixture("t55-postcare");
    const a = await mkAppt(f, { startsAt: at(-15, 9) });

    for (const [col, value] of [
      ["postcare_email_claimed_at", "now()"],
      ["postcare_email_last_attempt_at", "now()"],
      ["postcare_email_send_attempts", "1"],
      ["postcare_email_sent_at", "now()"],
      ["postcare_email_failed_at", "now()"],
      ["postcare_email_last_error", "'x'"],
    ] as const) {
      const err = await asRole("service_role", async (q) => {
        try {
          await q(`update public.appointments set ${col} = ${value} where id = $1`, [a.id]);
          return null;
        } catch (e) {
          return e as { code?: string };
        }
      });
      expect(err, `${col} must no longer be writable by service_role`).not.toBeNull();
      expect(err!.code, `${col} must be denied on privilege`).toBe("42501");
    }

    const grants = await adminQuery(
      `select count(*)::int as n from information_schema.column_privileges
        where table_schema='public' and table_name='appointments'
          and grantee='service_role' and privilege_type='UPDATE'`,
    );
    expect(Number(grants.rows[0].n), "the B5 exception must be fully closed").toBe(0);
  });

  it("8: B3's browser posture is untouched by any of the above", async () => {
    const r = await adminQuery(
      `select has_table_privilege('authenticated','public.appointments','SELECT') s,
              has_table_privilege('authenticated','public.appointments','UPDATE') u,
              has_table_privilege('anon','public.appointments','SELECT') s2,
              has_table_privilege('anon','public.appointments','UPDATE') u2`,
    );
    expect(r.rows[0].s, "authenticated keeps SELECT").toBe(true);
    expect(r.rows[0].u, "authenticated still has no UPDATE").toBe(false);
    expect(r.rows[0].s2, "anon keeps SELECT").toBe(true);
    expect(r.rows[0].u2, "anon still has no UPDATE").toBe(false);
  });
});

describe("T5.6 appointment_audit rows cannot be UPDATEd or DELETEd by a member", () => {
  it("a member can READ the row (positive control) but neither UPDATE nor DELETE it", async () => {
    const f = await seedFixture("t56-immutable");
    const a = await mkAppt(f, { startsAt: at(50, 9) });
    await adminQuery(
      `select public.practitioner_cancel_appointment($1,$2,$3,$4)`,
      [a.id, f.studioId, f.ownerId, "original reason"],
    );

    const seeded = await auditRows(a.id);
    expect(seeded).toHaveLength(1);
    const auditId = await adminQuery(
      `select id from public.appointment_audit where appointment_id = $1`,
      [a.id],
    );
    const rowId = auditId.rows[0].id as string;

    const read = await asUser(f.ownerUserId, (q) =>
      q(`select id, action from public.appointment_audit where id = $1`, [rowId]),
    );
    expect(read.rowCount).toBe(1);
    expect(read.rows[0].action).toBe("cancelled");

    const attempt = async (sql: string): Promise<{ code?: string; message?: string } | null> => {
      try {
        await asUser(f.ownerUserId, (q) => q(sql, [rowId]));
        return null;
      } catch (e) {
        return e as { code?: string; message?: string };
      }
    };

    for (const [label, sql] of [
      ["UPDATE", `update public.appointment_audit set action = 'tampered' where id = $1`],
      ["DELETE", `delete from public.appointment_audit where id = $1`],
    ] as const) {
      const failure = await attempt(sql);
      expect(failure, `${label} must be refused, not silently affect zero rows`).not.toBeNull();
      expect(failure!.code, `${label} SQLSTATE`).toBe("42501");
      expect(failure!.message, `${label} must be a PRIVILEGE denial`).toMatch(
        /permission denied/i,
      );
      expect(failure!.message, `${label} must not be an RLS refusal`).not.toMatch(
        /row-level security/i,
      );
    }

    const surviving = await auditRows(a.id);
    expect(surviving).toHaveLength(1);
    expect(surviving[0].action).toBe("cancelled");
    expect(surviving[0].details).toMatchObject({ reason: "original reason" });
  });

  it("a member of ANOTHER studio cannot even read the row", async () => {
    const f = await seedFixture("t56-own");
    const other = await seedFixture("t56-other");
    const a = await mkAppt(f, { startsAt: at(51, 9) });
    await adminQuery(
      `select public.practitioner_cancel_appointment($1,$2,$3,$4)`,
      [a.id, f.studioId, f.ownerId, "x"],
    );

    const own = await asUser(f.ownerUserId, (q) =>
      q(`select id from public.appointment_audit where appointment_id = $1`, [a.id]),
    );
    expect(own.rowCount).toBe(1);

    const foreign = await asUser(other.ownerUserId, (q) =>
      q(`select id from public.appointment_audit where appointment_id = $1`, [a.id]),
    );
    expect(foreign.rowCount).toBe(0);
  });
});
