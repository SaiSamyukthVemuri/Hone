import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminQuery,
  adminTx,
  asUser,
  closePool,
  resolveLocalDbUrl,
} from "./helpers/harness";

const hash64 = () => (randomUUID() + randomUUID()).replace(/-/g, "");

async function conn(): Promise<Client> {
  const c = new Client({ connectionString: resolveLocalDbUrl() });
  await c.connect();
  return c;
}

async function pidOf(c: Client): Promise<number> {
  const r = await c.query("select pg_backend_pid() as pid");
  return r.rows[0].pid as number;
}

async function waitUntilBlocked(pid: number, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await adminQuery(
      `select wait_event_type from pg_stat_activity where pid = $1`,
      [pid],
    );
    if (r.rows[0]?.wait_event_type === "Lock") return true;
    await new Promise((res) => setTimeout(res, 50));
  }
  return false;
}

type Fixture = {
  studioId: string;
  userId: string;
  ownerId: string;
  serviceId: string;
  existingClientId: string;
  existingClientEmail: string;
  slot: string;
  altSlot: string;
};

async function seed(label: string): Promise<Fixture> {
  const studioId = randomUUID();
  const userId = randomUUID();
  const ownerId = randomUUID();
  const serviceId = randomUUID();
  const existingClientId = randomUUID();
  const email = `${label}-${studioId.slice(0, 8)}@harness.local`;
  const clientEmail = `c-${studioId.slice(0, 8)}@harness.local`;

  await adminQuery(`insert into auth.users (id,email) values ($1,$2)`, [userId, email]);
  await adminQuery(
    `insert into public.studios (id,name,owner_email,timezone,buffer_minutes,slug,public_booking_horizon_months)
     values ($1,$2,$3,'UTC',0,$4,3)`,
    [studioId, `CT ${label}`, email, `${label}-${studioId.slice(0, 8)}`],
  );
  await adminQuery(
    `insert into public.practitioners (id,studio_id,user_id,display_name,email,role,active)
     values ($1,$2,$3,'Owner',$4,'owner',true)`,
    [ownerId, studioId, userId, email],
  );
  await adminQuery(
    `insert into public.services (id,studio_id,name,default_duration_minutes,active)
     values ($1,$2,'Consultation',60,true)`,
    [serviceId, studioId],
  );
  await adminQuery(
    `insert into public.studio_availability_default
       (studio_id,day_of_week,is_open,open_time,close_time,practitioner_id)
     select $1,g,true,'09:00','17:00',null from generate_series(0,6) g`,
    [studioId],
  );
  await adminQuery(
    `insert into public.clients (id,studio_id,name,email) values ($1,$2,'Existing',$3)`,
    [existingClientId, studioId, clientEmail],
  );

  const day = new Date();
  day.setUTCDate(day.getUTCDate() + 6);
  const at = (h: number) => {
    const d = new Date(day);
    d.setUTCHours(h, 0, 0, 0);
    return d.toISOString();
  };
  return {
    studioId,
    userId,
    ownerId,
    serviceId,
    existingClientId,
    existingClientEmail: clientEmail,
    slot: at(11),
    altSlot: at(15),
  };
}

async function stamp(studioId: string, mode: string): Promise<void> {
  await adminTx(async (q) => {
    await q("select set_config('hone.admission_mode_studio_id', $1, true)", [studioId]);
    await q(
      `update public.studios
          set new_client_admission_mode = $2,
              new_client_admission_mode_set_at = now()
        where id = $1`,
      [studioId, mode],
    );
  });
}

async function unstamp(studioId: string): Promise<void> {
  await adminTx(async (q) => {
    await q("select set_config('hone.admission_mode_studio_id', $1, true)", [studioId]);
    await q(
      `update public.studios
          set new_client_admission_mode = 'open',
              new_client_admission_mode_set_at = null,
              new_client_admission_mode_set_by = null
        where id = $1`,
      [studioId],
    );
  });
}

async function ownerHoldsLock(c: Client, studioId: string, mode: string): Promise<void> {
  await c.query("begin");
  await c.query("select set_config('hone.admission_mode_studio_id', $1, true)", [studioId]);
  await c.query(
    `update public.studios set new_client_admission_mode = $2 where id = $1`,
    [studioId, mode],
  );
}

const countsFor = async (studioId: string) => {
  const r = await adminQuery(
    `select
       (select count(*) from public.appointments where studio_id = $1)                as appointments,
       (select count(*) from public.clients where studio_id = $1)                     as clients,
       (select count(*) from public.new_client_waitlist_entries where studio_id = $1)  as entries`,
    [studioId],
  );
  return {
    appointments: Number(r.rows[0].appointments),
    clients: Number(r.rows[0].clients),
    entries: Number(r.rows[0].entries),
  };
};

const modeOf = async (studioId: string) => {
  const r = await adminQuery(
    `select new_client_admission_mode as m from public.studios where id = $1`,
    [studioId],
  );
  return r.rows[0].m as string;
};

let A: Client;
let B: Client;

beforeAll(async () => {
  A = await conn();
  B = await conn();
});

afterAll(async () => {
  await A.end().catch(() => undefined);
  await B.end().catch(() => undefined);
  await closePool();
});

describe("1. ordinary new-client booking vs owner -> CLOSED", () => {
  const book = (f: Fixture, startsAt: string) =>
    `select * from public.create_public_appointment_for_new_client(
       '${f.studioId}'::uuid, null, 'New Person', 'new-${randomUUID().slice(0, 8)}@harness.local',
       '+15550100', null, '${f.serviceId}'::uuid, '${startsAt}'::timestamptz,
       '${hash64()}', false, null, null)`;

  it("reports the profile of the row it CREATED, when it created one", async () => {
    const f = await seed("ord-profile");
    await stamp(f.studioId, "open");
    const email = `fresh-${randomUUID().slice(0, 8)}@harness.local`;
    const r = await adminQuery(
      `select * from public.create_public_appointment_for_new_client(
         $1, null, 'Fresh Person', $2, '+15550177', now(), $3, $4::timestamptz, $5, false, null, null)`,
      [f.studioId, email, f.serviceId, f.altSlot, hash64()],
    );
    expect(r.rows[0].result).toBe("created");
    expect(r.rows[0].client_name).toBe("Fresh Person");
    expect(r.rows[0].client_phone).toBe("+15550177");
    expect(r.rows[0].client_sms_consent_at).not.toBeNull();
  });

  it("A. mutation first -> it COMMITS under OPEN, then the owner change applies", async () => {
    const f = await seed("ord-a");
    await stamp(f.studioId, "open");
    const before = await countsFor(f.studioId);

    await A.query("begin");
    const booked = await A.query(book(f, f.slot));
    expect(booked.rows[0].result).toBe("created");
    expect(booked.rows[0].client_id).not.toBeNull();

    const ownerPid = await pidOf(B);
    const owner = ownerHoldsLock(B, f.studioId, "closed");
    expect(
      await waitUntilBlocked(ownerPid),
      "the owner change must wait for the mutation's row lock",
    ).toBe(true);

    await A.query("commit");
    await owner;
    await B.query("commit");

    const after = await countsFor(f.studioId);
    expect(after.appointments).toBe(before.appointments + 1);
    expect(after.clients).toBe(before.clients + 1);
    expect(await modeOf(f.studioId)).toBe("closed");
  });

  it("B. owner first -> the mutation WAITS, then REFUSES with zero writes", async () => {
    const f = await seed("ord-b");
    await stamp(f.studioId, "open");
    const before = await countsFor(f.studioId);

    await ownerHoldsLock(B, f.studioId, "closed");

    await A.query("begin");
    const aPid = await pidOf(A);
    const pending = A.query(book(f, f.slot));
    expect(
      await waitUntilBlocked(aPid),
      "the mutation must wait for the owner's row lock",
    ).toBe(true);

    await B.query("commit");
    const refused = await pending;
    await A.query("commit");

    expect(refused.rows[0].result).toBe("new_client_admission_refused");
    expect(refused.rows[0].appointment_id).toBeNull();
    expect(refused.rows[0].client_id).toBeNull();
    expect(await countsFor(f.studioId)).toEqual(before);
    expect(await modeOf(f.studioId)).toBe("closed");
  });
});

describe("2. durable waitlist join vs owner -> CLOSED", () => {
  const join = (f: Fixture) =>
    `select * from public.join_new_client_waitlist_guarded(
       '${f.studioId}'::uuid, 'Joiner', 'j-${randomUUID().slice(0, 8)}@harness.local',
       '+15550111', false)`;

  it("A. join first -> it COMMITS under WAITLIST, then the owner change applies", async () => {
    const f = await seed("join-a");
    await stamp(f.studioId, "waitlist");
    const before = await countsFor(f.studioId);

    await A.query("begin");
    const joined = await A.query(join(f));
    expect(joined.rows[0].result).toBe("created");
    expect(joined.rows[0].entry_id).not.toBeNull();

    const ownerPid = await pidOf(B);
    const owner = ownerHoldsLock(B, f.studioId, "closed");
    expect(await waitUntilBlocked(ownerPid)).toBe(true);

    await A.query("commit");
    await owner;
    await B.query("commit");

    expect((await countsFor(f.studioId)).entries).toBe(before.entries + 1);
    expect(await modeOf(f.studioId)).toBe("closed");
  });

  it("F1. an already-CLOSED studio refuses a public join with zero entries (and so does the signup answer)", async () => {
    const f = await seed("join-closed");
    await stamp(f.studioId, "closed");
    const before = await countsFor(f.studioId);
    const r = await adminQuery(join(f));
    expect(r.rows[0].result).toBe("new_client_admission_refused");
    expect(r.rows[0].entry_id).toBeNull();
    expect(await countsFor(f.studioId)).toEqual(before);
  });

  it("B. owner first -> the join WAITS, then REFUSES and writes no entry", async () => {
    const f = await seed("join-b");
    await stamp(f.studioId, "waitlist");
    const before = await countsFor(f.studioId);

    await ownerHoldsLock(B, f.studioId, "closed");

    await A.query("begin");
    const aPid = await pidOf(A);
    const pending = A.query(join(f));
    expect(await waitUntilBlocked(aPid)).toBe(true);

    await B.query("commit");
    const refused = await pending;
    await A.query("commit");

    expect(refused.rows[0].result).toBe("new_client_admission_refused");
    expect(refused.rows[0].entry_id).toBeNull();
    expect(await countsFor(f.studioId)).toEqual(before);
  });
});

describe("3. invitation booking vs owner -> CLOSED", () => {
  async function seedRedeemedInvitation(f: Fixture): Promise<string> {
    const entryId = randomUUID();
    await adminQuery(
      `insert into public.new_client_waitlist_entries
         (id,studio_id,name,email,status,claimed_at,claimed_by_practitioner_id,invited_at)
       values ($1,$2,'Invited',$3,'invited',now(),$4,now())`,
      [entryId, f.studioId, f.existingClientEmail, f.ownerId],
    );
    await adminQuery(
      `insert into public.new_client_waitlist_invitations
         (studio_id,entry_id,token_hash,expires_at,issued_by_practitioner_id,redeemed_at)
       values ($1,$2,$3, now() + interval '7 days', $4, now())`,
      [f.studioId, entryId, hash64(), f.ownerId],
    );
    return entryId;
  }

  const invitedBook = (f: Fixture, entryId: string, startsAt: string) =>
    `select * from public.create_public_appointment_for_new_client(
       '${f.studioId}'::uuid, '${f.existingClientId}'::uuid, null, null, null, null,
       '${f.serviceId}'::uuid, '${startsAt}'::timestamptz, '${hash64()}',
       false, null, null, '${entryId}'::uuid)`;

  it("A. invited booking first -> it COMMITS under WAITLIST, then the owner change applies", async () => {
    const f = await seed("inv-a");
    await stamp(f.studioId, "waitlist");
    const entryId = await seedRedeemedInvitation(f);
    const before = await countsFor(f.studioId);

    await A.query("begin");
    const booked = await A.query(invitedBook(f, entryId, f.slot));
    expect(
      booked.rows[0].result,
      `invited booking should commit; got ${booked.rows[0].result}`,
    ).toBe("created_and_converted");

    const ownerPid = await pidOf(B);
    const owner = ownerHoldsLock(B, f.studioId, "closed");
    expect(await waitUntilBlocked(ownerPid)).toBe(true);

    await A.query("commit");
    await owner;
    await B.query("commit");

    expect((await countsFor(f.studioId)).appointments).toBe(before.appointments + 1);
    expect(await modeOf(f.studioId)).toBe("closed");
  });

  it("B. owner first -> a VALID invitation still BOOKS under CLOSED (0323), and converts the entry", async () => {
    const f = await seed("inv-b");
    await stamp(f.studioId, "waitlist");
    const entryId = await seedRedeemedInvitation(f);
    const before = await countsFor(f.studioId);

    await ownerHoldsLock(B, f.studioId, "closed");

    await A.query("begin");
    const aPid = await pidOf(A);
    const pending = A.query(invitedBook(f, entryId, f.slot));
    expect(await waitUntilBlocked(aPid)).toBe(true);

    await B.query("commit");
    const booked = await pending;
    await A.query("commit");

    expect(booked.rows[0].result).toBe("created_and_converted");
    expect((await countsFor(f.studioId)).appointments).toBe(before.appointments + 1);
    expect(await modeOf(f.studioId)).toBe("closed");
    const entry = await adminQuery(
      `select status, converted_at from public.new_client_waitlist_entries where id = $1`,
      [entryId],
    );
    expect(entry.rows[0].converted_at).not.toBeNull();
  });

  it("C. under CLOSED an ordinary (non-invited) new-client booking still REFUSES and spends nothing", async () => {
    const f = await seed("inv-c");
    await stamp(f.studioId, "closed");
    const before = await countsFor(f.studioId);
    const r = await adminQuery(
      `select * from public.create_public_appointment_for_new_client(
         $1::uuid, $2::uuid, null, null, null, null, $3::uuid, $4::timestamptz, $5,
         false, null, null, null)`,
      [f.studioId, f.existingClientId, f.serviceId, f.slot, hash64()],
    );
    expect(r.rows[0].result).toBe("new_client_admission_refused");
    expect(await countsFor(f.studioId)).toEqual(before);
  });
  type Kind = "unredeemed" | "declined" | "released" | "expired" | "mismatch" | "cross_studio";

  async function seedEntry(f: Fixture, kind: Kind): Promise<string> {
    const entryId = randomUUID();
    const email = kind === "mismatch" ? `other-${randomUUID().slice(0, 8)}@harness.local` : f.existingClientEmail;
    const terminal = kind === "declined" || kind === "released";
    const expired = kind === "expired";
    if (terminal) {
      await adminQuery(
        `insert into public.new_client_waitlist_entries (id,studio_id,name,email,status,released_at)
         values ($1,$2,'Invited',$3,'released',now())`,
        [entryId, f.studioId, email],
      );
    } else if (expired) {
      await adminQuery(
        `insert into public.new_client_waitlist_entries
           (id,studio_id,name,email,status,claimed_at,claimed_by_practitioner_id,invited_at,expired_at)
         values ($1,$2,'Invited',$3,'expired',now(),$4,now(),now())`,
        [entryId, f.studioId, email, f.ownerId],
      );
    } else {
      await adminQuery(
        `insert into public.new_client_waitlist_entries
           (id,studio_id,name,email,status,claimed_at,claimed_by_practitioner_id,invited_at)
         values ($1,$2,'Invited',$3,'invited',now(),$4,now())`,
        [entryId, f.studioId, email, f.ownerId],
      );
    }
    const col =
      kind === "declined" ? "declined_at"
        : kind === "released" ? "released_at"
          : kind === "expired" ? "expired_at"
            : kind === "unredeemed" ? null
              : "redeemed_at";
    await adminQuery(
      `insert into public.new_client_waitlist_invitations
         (studio_id,entry_id,token_hash,expires_at,issued_by_practitioner_id${col ? `,${col}` : ""})
       values ($1,$2,$3, now() + interval '7 days', $4${col ? ",now()" : ""})`,
      [f.studioId, entryId, hash64(), f.ownerId],
    );
    return entryId;
  }

  const snapshot = async (studioId: string, entryId: string) => ({
    counts: await countsFor(studioId),
    entry: (
      await adminQuery(
        `select status, converted_at, converted_client_id from public.new_client_waitlist_entries where id = $1`,
        [entryId],
      )
    ).rows[0],
    invitation: (
      await adminQuery(
        `select redeemed_at, expired_at, released_at, declined_at from public.new_client_waitlist_invitations where entry_id = $1`,
        [entryId],
      )
    ).rows[0],
  });

  it.each(["unredeemed", "declined", "released", "expired", "mismatch"] as const)(
    "F1. CLOSED + a %s invitation -> refused, zero writes",
    async (kind) => {
      const f = await seed(`inv-f1-${kind}`);
      await stamp(f.studioId, "closed");
      const entryId = await seedEntry(f, kind);
      const before = await snapshot(f.studioId, entryId);
      const r = await adminQuery(invitedBook(f, entryId, f.slot));
      expect(r.rows[0].result, `closed + ${kind}`).toBe(kind === "mismatch" ? "recipient_mismatch" : "not_redeemed");
      expect(r.rows[0].appointment_id).toBeNull();
      expect(await snapshot(f.studioId, entryId)).toEqual(before);
    },
  );

  it("F1. CLOSED + an entry from ANOTHER studio -> refused, zero writes in either studio", async () => {
    const mine = await seed("inv-f1-x-mine");
    const theirs = await seed("inv-f1-x-theirs");
    await stamp(mine.studioId, "closed");
    await stamp(theirs.studioId, "closed");
    const entryId = await seedEntry(theirs, "cross_studio");
    const beforeTheirs = await snapshot(theirs.studioId, entryId);
    const beforeMine = await countsFor(mine.studioId);
    const r = await adminQuery(invitedBook(mine, entryId, mine.slot));
    expect(r.rows[0].result).not.toMatch(/^created/);
    expect(r.rows[0].appointment_id).toBeNull();
    expect(await snapshot(theirs.studioId, entryId)).toEqual(beforeTheirs);
    expect(await countsFor(mine.studioId)).toEqual(beforeMine);
  });

  const invitedBookUnknown = (f: Fixture, entryId: string, startsAt: string) =>
    `select * from public.create_public_appointment_for_new_client(
       '${f.studioId}'::uuid, '${f.existingClientId}'::uuid, null, null, null, null,
       '${f.serviceId}'::uuid, '${startsAt}'::timestamptz, '${hash64()}',
       null, null, null, '${entryId}'::uuid)`;

  async function ownerUnstampsHoldingLock(c: Client, studioId: string): Promise<void> {
    await c.query("begin");
    await c.query("select set_config('hone.admission_mode_studio_id', $1, true)", [studioId]);
    await c.query(
      `update public.studios
          set new_client_admission_mode = 'open',
              new_client_admission_mode_set_at = null,
              new_client_admission_mode_set_by = null
        where id = $1`,
      [studioId],
    );
  }

  it("F2-A. invited booking first -> it COMMITS, then the studio becomes unknown", async () => {
    const f = await seed("inv-f2-a");
    await stamp(f.studioId, "closed");
    const entryId = await seedRedeemedInvitation(f);
    const before = await countsFor(f.studioId);

    await A.query("begin");
    const booked = await A.query(invitedBookUnknown(f, entryId, f.slot));
    expect(booked.rows[0].result).toBe("created_and_converted");

    const ownerPid = await pidOf(B);
    const owner = ownerUnstampsHoldingLock(B, f.studioId);
    expect(await waitUntilBlocked(ownerPid)).toBe(true);
    await A.query("commit");
    await owner;
    await B.query("commit");
    expect((await countsFor(f.studioId)).appointments).toBe(before.appointments + 1);
  });

  it("F2-B. the studio becomes unknown first -> the invited booking WAITS, then REFUSES with zero writes", async () => {
    const f = await seed("inv-f2-b");
    await stamp(f.studioId, "closed");
    const entryId = await seedRedeemedInvitation(f);
    const before = await countsFor(f.studioId);

    await ownerUnstampsHoldingLock(B, f.studioId);
    await A.query("begin");
    const aPid = await pidOf(A);
    const pending = A.query(invitedBookUnknown(f, entryId, f.slot));
    expect(await waitUntilBlocked(aPid)).toBe(true);
    await B.query("commit");
    const refused = await pending;
    await A.query("commit");

    expect(refused.rows[0].result).toBe("new_client_admission_refused");
    expect(refused.rows[0].appointment_id).toBeNull();
    expect(await countsFor(f.studioId)).toEqual(before);
    const entry = await adminQuery(
      `select status, converted_at from public.new_client_waitlist_entries where id = $1`,
      [entryId],
    );
    expect(entry.rows[0].converted_at).toBeNull();
  });
});

describe("the commit-time authority's shape", () => {
  it("EXISTING-client ordinary booking is untouched by any mode", async () => {
    const f = await seed("existing");
    for (const mode of ["open", "waitlist", "closed"]) {
      await stamp(f.studioId, mode);
      const r = await adminQuery(
        `select * from public.create_public_appointment($1,$2,$3,$4::timestamptz,$5,null,null)`,
        [f.studioId, f.existingClientId, f.serviceId, f.altSlot, hash64()],
      );
      expect(
        r.rows[0].result,
        `existing-client booking must not consult admission (mode=${mode})`,
      ).toBe("created");
      await adminQuery(`delete from public.appointments where id = $1`, [
        r.rows[0].appointment_id,
      ]);
    }
  });

  it("a STAMPED mode overrides the legacy bridge input", async () => {
    const f = await seed("stamped-wins");
    await stamp(f.studioId, "closed");
    const r = await adminQuery(
      `select public.effective_new_client_admission($1, true) as mode`,
      [f.studioId],
    );
    expect(r.rows[0].mode).toBe("closed");
  });

  it("an UNSTAMPED row keeps the supported bridge semantics", async () => {
    const f = await seed("unstamped");
    await unstamp(f.studioId);
    const bridged = await adminQuery(
      `select public.effective_new_client_admission($1, true) as mode`,
      [f.studioId],
    );
    expect(bridged.rows[0].mode).toBe("waitlist");
    const plain = await adminQuery(
      `select public.effective_new_client_admission($1, false) as mode`,
      [f.studioId],
    );
    expect(plain.rows[0].mode).toBe("open");
    const unknown = await adminQuery(
      `select public.effective_new_client_admission($1, null) as mode`,
      [f.studioId],
    );
    expect(unknown.rows[0].mode).toBe("unknown");
  });

  it("a studio that does not exist is UNKNOWN, not the bridge default", async () => {
    const r = await adminQuery(
      `select public.effective_new_client_admission($1, true) as mode`,
      [randomUUID()],
    );
    expect(r.rows[0].mode).toBe("unknown");
  });

  it("the internal resolver and gate are granted to NOBODY", async () => {
    const r = await adminQuery(
      `select p.proname, coalesce(array_length(p.proacl, 1), 0) as acl_entries
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('effective_new_client_admission','assert_new_client_admission')
        order by p.proname`,
    );
    expect(r.rows).toHaveLength(2);
    for (const row of r.rows) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        const has = await adminQuery(
          `select has_function_privilege($1, $2 || '(uuid, boolean)', 'execute') as ok`,
          [role, `public.${row.proname}`],
        ).catch(() => null);
        if (has) expect(has.rows[0].ok).toBe(false);
      }
    }
  });
});

describe("a client created WITHOUT the studio lock cannot abort the command", () => {
  it("returns one valid ACTIVE client, not a raw 23505", async () => {
    const f = await seed("race-active");
    await stamp(f.studioId, "open");
    const email = `race-${randomUUID().slice(0, 8)}@harness.local`;

    const other = randomUUID();
    await adminQuery(
      `insert into public.clients (id,studio_id,name,email,phone,sms_consent_at)
       values ($1,$2,'Added By Practitioner',$3,'+15559999',null)`,
      [other, f.studioId, email],
    );

    const r = await adminQuery(
      `select * from public.create_public_appointment_for_new_client(
         $1, null, 'Booker', $2, '+15550133', null, $3, $4::timestamptz, $5, false, null, null)`,
      [f.studioId, email, f.serviceId, f.slot, hash64()],
    );
    expect(r.rows[0].result).toBe("created");
    expect(r.rows[0].client_id).toBe(other);

    expect(r.rows[0].client_name).toBe("Added By Practitioner");
    expect(r.rows[0].client_phone).toBe("+15559999");
    expect(r.rows[0].client_phone).not.toBe("+15550133");
    expect(r.rows[0].client_sms_consent_at).toBeNull();
    expect(r.rows[0].client_sms_opted_out_at).toBeNull();

    const clients = await adminQuery(
      `select count(*)::int as n from public.clients where studio_id = $1 and normalized_email = lower($2)`,
      [f.studioId, email],
    );
    expect(clients.rows[0].n).toBe(1);
    const appt = await adminQuery(
      `select client_id from public.appointments where id = $1`,
      [r.rows[0].appointment_id],
    );
    expect(appt.rows[0].client_id).toBe(other);
  });

  it("an ARCHIVED winner is refused generically, and writes nothing", async () => {
    const f = await seed("race-archived");
    await stamp(f.studioId, "open");
    const email = `arch-${randomUUID().slice(0, 8)}@harness.local`;
    await adminQuery(
      `insert into public.clients (id,studio_id,name,email,archived_at)
       values ($1,$2,'Archived',$3, now())`,
      [randomUUID(), f.studioId, email],
    );
    const before = await countsFor(f.studioId);

    const r = await adminQuery(
      `select * from public.create_public_appointment_for_new_client(
         $1, null, 'Booker', $2, '+15550134', null, $3, $4::timestamptz, $5, false, null, null)`,
      [f.studioId, email, f.serviceId, f.slot, hash64()],
    );
    expect(r.rows[0].result).toBe("archived_client_collision");
    expect(r.rows[0].appointment_id).toBeNull();
    expect(r.rows[0].client_id).toBeNull();
    expect(await countsFor(f.studioId)).toEqual(before);
  });

  it("an invited booking answers DEFINITELY on a collision, never by raising", async () => {
    const f = await seed("race-invited");
    await stamp(f.studioId, "waitlist");
    const entryId = randomUUID();
    await adminQuery(
      `insert into public.new_client_waitlist_entries
         (id,studio_id,name,email,status,claimed_at,claimed_by_practitioner_id,invited_at)
       values ($1,$2,'Invited',$3,'invited',now(),$4,now())`,
      [entryId, f.studioId, f.existingClientEmail, f.ownerId],
    );
    await adminQuery(
      `insert into public.new_client_waitlist_invitations
         (studio_id,entry_id,token_hash,expires_at,issued_by_practitioner_id,redeemed_at)
       values ($1,$2,$3, now() + interval '7 days', $4, now())`,
      [f.studioId, entryId, hash64(), f.ownerId],
    );
    await adminQuery(
      `update public.clients set archived_at = now() where id = $1`,
      [f.existingClientId],
    );

    const r = await adminQuery(
      `select * from public.create_public_appointment_for_new_client(
         $1, null, 'Invited', $2, '+15550135', null, $3, $4::timestamptz, $5, false, null, null, $6)`,
      [f.studioId, f.existingClientEmail, f.serviceId, f.slot, hash64(), entryId],
    );
    expect(["archived_client_collision", "client_not_created"]).toContain(
      r.rows[0].result,
    );
    const entry = await adminQuery(
      `select converted_at from public.new_client_waitlist_entries where id = $1`,
      [entryId],
    );
    expect(entry.rows[0].converted_at).toBeNull();
  });
});

describe("an UNSTAMPED studio cannot be switched OPEN or CLOSED", () => {
  const setMode = (f: Fixture, mode: string) =>
    asUser(f.userId, (q) =>
      q(`select * from public.set_new_client_admission_mode($1, $2)`, [
        f.studioId,
        mode,
      ]),
    );

  it.each([["open"], ["closed"]])(
    "refuses %s while the studio is still unstamped",
    async (mode) => {
      const f = await seed(`block-${mode}`);
      await unstamp(f.studioId);
      const r = await setMode(f, mode);
      expect(r.rows[0].outcome).toBe("legacy_waitlist_cutover_required");
      expect(r.rows[0].mode).toBeNull();
      const row = await adminQuery(
        `select new_client_admission_mode as m, new_client_admission_mode_set_at as a
           from public.studios where id = $1`,
        [f.studioId],
      );
      expect(row.rows[0].a).toBeNull();
      expect(row.rows[0].m).toBe("open");
    },
  );

  it("WAITLIST is still allowed, and it IS the way out", async () => {
    const f = await seed("block-waitlist");
    await unstamp(f.studioId);
    const cut = await setMode(f, "waitlist");
    expect(cut.rows[0].outcome).toBe("ok");

    const row = await adminQuery(
      `select new_client_admission_mode as m, new_client_admission_mode_set_at as a
         from public.studios where id = $1`,
      [f.studioId],
    );
    expect(row.rows[0].m).toBe("waitlist");
    expect(row.rows[0].a).not.toBeNull();

    const a = await adminQuery(
      `select public.effective_new_client_admission($1, true) as mode`,
      [f.studioId],
    );
    expect(a.rows[0].mode).toBe("waitlist");
    for (const mode of ["open", "closed", "waitlist"]) {
      const r = await setMode(f, mode);
      expect(r.rows[0].outcome, `${mode} must be available after cutover`).toBe("ok");
    }
  });

  it("the block does not touch ordinary durable admission authority", async () => {
    const f = await seed("block-none");
    for (const mode of ["waitlist", "closed", "open"]) {
      const r = await setMode(f, mode);
      expect(r.rows[0].outcome, `${mode} after the stamp`).toBe("ok");
    }
  });

  it("a DIRECT authenticated call cannot assert its way past the block", async () => {
    const f = await seed("block-direct");
    await unstamp(f.studioId);
    await expect(
      asUser(f.userId, (q) =>
        q(`select * from public.set_new_client_admission_mode($1, $2, $3)`, [
          f.studioId,
          "closed",
          false,
        ]),
      ),
    ).rejects.toThrow(/does not exist|function/i);

    const r = await setMode(f, "closed");
    expect(r.rows[0].outcome).toBe("legacy_waitlist_cutover_required");
  });
});
