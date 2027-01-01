import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { adminQuery, adminTx, asRole, asUser, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";

type Ev = { phone: string; pnSid: string; msgSid: string; claimKey: string };
const digits = () => String(parseInt(randomUUID().replace(/-/g, "").slice(0, 8), 16) % 10000).padStart(4, "0");
const ev = (areaAndExchange: string): Ev => {
  const hex = randomUUID().replace(/-/g, "");
  return { phone: `+1${areaAndExchange}${digits()}`, pnSid: `PN${hex}`, msgSid: `MG${hex}`, claimKey: `hone-sms-${hex}` };
};
const studios: SeededStudio[] = [];
const senderIds = new Map<string, string>();

async function seedSender(s: SeededStudio, e: Ev, status = "active") {
  const r = await adminQuery(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
        messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
        provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
     values ($1,'twilio',$2,'US',$3,$3,$4,$5,$6,now(),$7,1, now(), now())
     returning id`,
    [s.studioId, status, e.phone, e.pnSid, e.msgSid, e.claimKey, s.practitionerId],
  );
  senderIds.set(s.studioId, r.rows[0].id);
}
async function register(s: SeededStudio, phone: string, status: string, missing: string | null = null) {
  const kind = /^\+1(800|833|844|855|866|877|888)/.test(phone) ? "toll_free_verification" : "us_10dlc";
  await adminQuery(
    `insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status, missing_information)
     values ($1,$2,$3,$4,$5,$6)
     on conflict (sender_id, phone_number, kind) do update set status = excluded.status, missing_information = excluded.missing_information`,
    [s.studioId, senderIds.get(s.studioId), phone, kind, status, missing],
  );
}
async function bindVerified(s: SeededStudio, e: Ev) {
  await adminQuery(
    `insert into public.studio_sms_sender_campaign_bindings
       (studio_id, sender_id, phone_number, messaging_service_sid, campaign_sid, campaign_status, context, checked_at, verified_at)
     values ($1,$2,$3,$4,$5,'verified','evidence', now(), now())`,
    [s.studioId, senderIds.get(s.studioId), e.phone, e.msgSid, "QE" + "9".repeat(32)],
  );
}
const resolve = async (s: SeededStudio) =>
  (await asRole("service_role", (q) => q(`select * from public.resolve_approved_studio_sms_sender($1)`, [s.studioId]))).rows;
const record = async (s: SeededStudio, phone: string, status: string, missing: string | null) => {
  const prev = (
    await adminQuery(
      `select updated_at::text as updated_at from public.studio_sms_sender_registrations where sender_id = $1 and phone_number = $2`,
      [senderIds.get(s.studioId), phone],
    )
  ).rows[0]?.updated_at ?? null;
  return (
    await adminQuery(`select result from public.record_studio_sms_sender_registration($1, $2, $3, $4, $5, null, $6)`, [
      s.studioId,
      senderIds.get(s.studioId),
      phone,
      status,
      missing,
      prev,
    ])
  ).rows[0]!.result as string;
};

const TF_OK = ev("844555");
const TF_PENDING = ev("855555");
const TF_OTHER_NUMBER = ev("866555");
const TF_NOT_ACTIVE = ev("877555");
const TF_PAUSED = ev("888555");
const TF_BOTH = ev("833555");
const LOCAL = ev("212555");
const TF_WRITER = ev("800555");
let OK: SeededStudio, PENDING: SeededStudio, OTHER: SeededStudio, NOT_ACTIVE: SeededStudio, PAUSED: SeededStudio;
let BOTH: SeededStudio, LOCAL_S: SeededStudio, WRITER: SeededStudio;

beforeAll(async () => {
  [OK, PENDING, OTHER, NOT_ACTIVE, PAUSED, BOTH, LOCAL_S, WRITER] = await Promise.all(
    ["tf-ok", "tf-pending", "tf-other", "tf-inactive", "tf-paused", "tf-both", "tf-local", "tf-writer"].map((n) => seedStudio(`hon219-${n}`)),
  );
  studios.push(OK, PENDING, OTHER, NOT_ACTIVE, PAUSED, BOTH, LOCAL_S, WRITER);
  await seedSender(OK, TF_OK);
  await register(OK, TF_OK.phone, "approved");
  await seedSender(PENDING, TF_PENDING);
  await register(PENDING, TF_PENDING.phone, "pending");
  await seedSender(OTHER, TF_OTHER_NUMBER);
  await register(OTHER, ev("866555").phone, "approved");
  await seedSender(NOT_ACTIVE, TF_NOT_ACTIVE, "suspended");
  await register(NOT_ACTIVE, TF_NOT_ACTIVE.phone, "approved");
  await seedSender(PAUSED, TF_PAUSED);
  await register(PAUSED, TF_PAUSED.phone, "approved");
  await adminQuery(`select public.set_studio_sms_pause($1, true, 'ops-handle', 'carrier complaint')`, [PAUSED.studioId]);
  await seedSender(BOTH, TF_BOTH);
  await register(BOTH, TF_BOTH.phone, "approved");
  await bindVerified(BOTH, TF_BOTH);
  await seedSender(LOCAL_S, LOCAL);
  await register(LOCAL_S, LOCAL.phone, "approved");
  await seedSender(WRITER, TF_WRITER);
});
afterAll(async () => {
  await adminQuery(`select public.set_studio_sms_pause($1, false, 'ops-handle', 'test cleanup')`, [PAUSED.studioId]).catch(() => {});
  await adminQuery(`delete from public.studio_sms_senders where studio_id = any($1::uuid[])`, [studios.map((s) => s.studioId)]).catch(() => {});
  await closePool();
});

describe("0458: an approved toll-free verification approves that sender", () => {
  it("an active toll-free sender whose own number is verified resolves to its Messaging Service and number", async () => {
    expect(await resolve(OK)).toEqual([{ messaging_service_sid: TF_OK.msgSid, phone_number: TF_OK.phone }]);
  });
  it("a verification still in review resolves to nothing, so the studio has no approved sender", async () => {
    expect(await resolve(PENDING)).toEqual([]);
  });
  it("a verification recorded for another number proves nothing about the number the sender holds", async () => {
    expect(await resolve(OTHER)).toEqual([]);
  });
  it("a sender that is not active resolves to nothing even with an approved verification", async () => {
    expect(await resolve(NOT_ACTIVE)).toEqual([]);
  });
  it("an operator pause still takes an approved toll-free sender away", async () => {
    expect(await resolve(PAUSED)).toEqual([]);
  });
  it("a toll-free sender that also has a verified campaign binding resolves exactly once", async () => {
    expect(await resolve(BOTH)).toEqual([{ messaging_service_sid: TF_BOTH.msgSid, phone_number: TF_BOTH.phone }]);
  });
  it("a local number is still approved only by its campaign: an approved 10DLC registration alone resolves to nothing", async () => {
    expect(await resolve(LOCAL_S)).toEqual([]);
  });
  it("never returns another studio's sender", async () => {
    expect(JSON.stringify(await resolve(OK))).not.toContain(TF_BOTH.phone);
  });
  it("a verification that is later rejected takes the sender away at once", async () => {
    await register(OK, TF_OK.phone, "rejected");
    expect(await resolve(OK)).toEqual([]);
    await register(OK, TF_OK.phone, "approved");
    expect(await resolve(OK)).toHaveLength(1);
  });
});

describe("0458: a rejected registration may carry its reason", () => {
  it("the writer records a rejection with its reason, and the studio owner reads it", async () => {
    expect(await record(WRITER, TF_WRITER.phone, "rejected", "codes 30485")).toBe("recorded");
    const row = (
      await asUser(WRITER.userId, (q) =>
        q(`select status, missing_information from public.studio_sms_sender_registrations where studio_id = $1`, [WRITER.studioId]),
      )
    ).rows;
    expect(row).toEqual([{ status: "rejected", missing_information: "codes 30485" }]);
  });
  it("a rejection without a reason is still accepted, and clears the earlier reason", async () => {
    expect(await record(WRITER, TF_WRITER.phone, "rejected", null)).toBe("recorded");
    const row = (
      await adminQuery(`select status, missing_information from public.studio_sms_sender_registrations where sender_id = $1`, [
        senderIds.get(WRITER.studioId),
      ])
    ).rows;
    expect(row).toEqual([{ status: "rejected", missing_information: null }]);
  });
  it("requires_information must still say what is missing", async () => {
    expect(await record(WRITER, TF_WRITER.phone, "requires_information", null)).toBe("invalid_input");
  });
  it.each(["approved", "pending", "suspended"])("%s may not carry text", async (status) => {
    expect(await record(WRITER, TF_WRITER.phone, status, "codes 30485")).toBe("invalid_input");
  });
  it("the table refuses text on an approved row written around the writer", async () => {
    await expect(register(WRITER, TF_WRITER.phone, "approved", "codes 30485")).rejects.toMatchObject({ code: "23514" });
  });
});

describe("0458: grants", () => {
  it.each([
    [`select * from public.resolve_approved_studio_sms_sender($1)`, () => [OK.studioId]],
    [
      `select * from public.record_studio_sms_sender_registration($1, $2, $3, 'pending', null, null, null)`,
      () => [WRITER.studioId, senderIds.get(WRITER.studioId), TF_WRITER.phone],
    ],
  ])("%s is executable by service_role only", async (sql, args) => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(sql, args()))).rejects.toMatchObject({ code: "42501" });
    }
  });
});

describe("a STOP on the shared number carries over to a toll-free number in its approval transaction", () => {
  const ROLLBACK = new Error("rollback");
  const inTx = async (fn: (q: UserQuery) => Promise<void>) => {
    await expect(
      adminTx(async (q) => {
        await fn(q);
        throw ROLLBACK;
      }),
    ).rejects.toBe(ROLLBACK);
  };
  const SID = () => `SM${randomUUID().replace(/-/g, "")}`;
  let T: SeededStudio;
  beforeAll(async () => {
    T = await seedStudio("hon219-tf-carry");
    studios.push(T);
  });
  const setUp = async (q: UserQuery, delivery: "delivered" | "unknown" = "delivered") => {
    const shared = randomNanpTestNumber("555");
    const client = randomNanpTestNumber("555");
    await q(`select public.register_sms_platform_number($1, null, 'ops-handle')`, [shared]);
    expect(String((await q(`select public.record_sms_keyword($1, $2, 'stop', $3) as r`, [shared, client, SID()])).rows[0]!.r)).toBe("recorded");
    await q(`set local session_replication_role = replica`);
    await q(
      `insert into public.sms_outbound_messages (studio_id, purpose, waitlist_entry_id, status, provider_message_sid)
       values ($1, 'waitlist_join_acknowledgement', gen_random_uuid(), $2, $3)`,
      [T.studioId, delivery, delivery === "delivered" ? SID() : null],
    );
    await q(`set local session_replication_role = origin`);
    const e = ev("844555");
    const sender = (
      await q(
        `insert into public.studio_sms_senders
           (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
            messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
            provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
         values ($1,'twilio','active','US',$2,$2,$3,$4,$5,now(),$6,1, now(), now()) returning id`,
        [T.studioId, e.phone, e.pnSid, e.msgSid, e.claimKey, T.practitionerId],
      )
    ).rows[0]!.id as string;
    const registerAs = (status: string) =>
      q(
        `insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status)
         values ($1,$2,$3,'toll_free_verification',$4)
         on conflict (sender_id, phone_number, kind) do update set status = excluded.status`,
        [T.studioId, sender, e.phone, status],
      );
    const carried = async () =>
      (await q(`select count(*)::int as n from public.sms_keyword_events where sender_e164 = $1 and phone_e164 = $2 and source = 'carried_from_shared'`, [e.phone, client])).rows[0]!.n as number;
    const blocked = async () => {
      const f = (await q(`select public.sms_send_permission_facts($1, $2) as f`, [T.studioId, client])).rows[0]!.f as {
        keywords: Array<{ sender: string | null; stop_stands: boolean }>;
      };
      return f.keywords.some((k) => (k.sender === null || k.sender === e.phone) && k.stop_stands);
    };
    return { e, client, shared, registerAs, carried, blocked };
  };
  it.each(["delivered", "unknown"] as const)("after %s delivery, approval carries the standing STOP and pending approval does not", async (delivery) => {
    await inTx(async (q) => {
      const t = await setUp(q, delivery);
      await t.registerAs("pending");
      expect(await t.carried()).toBe(0);
      await t.registerAs("approved");
      expect(await t.carried()).toBe(1);
      expect(await t.blocked()).toBe(true);
      await t.registerAs("approved");
      expect(await t.carried()).toBe(1);
    });
  });
  it.each(["before", "after", "none"])("distinguishes an independent STOP %s the carry from a copy alone", async (order) => {
    await inTx(async (q) => {
      const t = await setUp(q);
      const independent = async () => {
        await q("select public.record_sms_keyword($1, $2, 'stop', $3)", [t.e.phone, t.client, SID()]);
      };
      if (order === "before") await independent();
      await t.registerAs("approved");
      expect(await t.carried()).toBe(1);
      if (order === "after") await independent();
      await q("select public.record_sms_keyword($1, $2, 'start', $3)", [t.shared, t.client, SID()]);
      const result = await q("select public.sms_send_permission_facts($1, $2) as f", [T.studioId, t.client]);
      const rows = result.rows[0]!.f.keywords as Array<{sender: string; stop_stands: boolean; standing_stops_copied_from: string | null}>;
      expect(rows.find((k) => k.sender === t.shared)?.stop_stands).toBe(false);
      expect(rows.find((k) => k.sender === t.e.phone)).toMatchObject({
        stop_stands: true,
        standing_stops_copied_from: order === "none" ? t.shared : null,
      });
    });
  });
  it.each(["shared", "dedicated"])("keeps the other stop when %s restarts first, then honours a second independent restart", async (order) => {
    await inTx(async (q) => {
      const t = await setUp(q);
      await t.registerAs("approved");
      const [first, second] = order === "shared" ? [t.shared, t.e.phone] : [t.e.phone, t.shared];
      const keyword = async (sender: string, word: string, message: string) =>
        (await q("select public.record_sms_keyword($1, $2, $3, $4) as outcome", [sender, t.client, word, message])).rows[0]!.outcome;
      const keywords = async () => (await q("select public.sms_send_permission_facts(null, $1) as f", [t.client]))
        .rows[0]!.f.keywords as Array<{ sender: string; stop_stands: boolean; standing_stops_copied_from: string | null }>;
      expect(await keyword(t.e.phone, "stop", SID())).toBe("recorded");
      const restart = SID();
      expect(await keyword(first, "start", restart)).toBe("restored");
      expect(await keyword(first, "start", restart)).toBe("duplicate");
      expect((await keywords()).find((k) => k.sender === second)).toMatchObject({ stop_stands: true, standing_stops_copied_from: null });
      expect((await keywords()).find((k) => k.sender === first)?.stop_stands).toBe(false);
      expect(await keyword(second, "start", SID())).toBe("restored");
      expect((await keywords()).filter((k) => k.stop_stands)).toEqual([]);
      expect((await q("select public.sms_send_permission_facts($1, $2) as f", [T.studioId, t.client])).rows[0]!.f.purposes).toEqual([]);
    });
  });
  it("does not attribute an untraceable copy to a platform number", async () => {
    await inTx(async (q) => {
      const t = await setUp(q);
      const phone = randomNanpTestNumber("555");
      await q("insert into public.sms_keyword_events(sender_e164, phone_e164, kind, source) values ($1,$2,'stop','carried_from_shared')", [t.e.phone, phone]);
      const rows = (await q("select public.sms_send_permission_facts(null, $1) as f", [phone])).rows[0]!.f.keywords;
      expect(rows).toEqual([expect.objectContaining({ sender: t.e.phone, stop_stands: true, standing_stops_copied_from: null })]);
    });
  });
  it("a STOP to the shared number after the approval is not copied when the registration is refreshed", async () => {
    await inTx(async (q) => {
      const t = await setUp(q);
      await t.registerAs("approved");
      const later = randomNanpTestNumber("555");
      expect(String((await q(`select public.record_sms_keyword($1, $2, 'stop', $3) as r`, [t.shared, later, SID()])).rows[0]!.r)).toBe("recorded");
      await t.registerAs("approved");
      await t.registerAs("pending");
      await t.registerAs("approved");
      const laterCarried = (await q(
        `select count(*)::int as n from public.sms_keyword_events where sender_e164 = $1 and phone_e164 = $2 and source = 'carried_from_shared'`,
        [t.e.phone, later],
      )).rows[0]!.n as number;
      expect(laterCarried).toBe(0);
      expect(await t.carried()).toBe(1);
    });
  });
  it("a toll-free number already approved before 0458 is carried by 0458's own apply-time block, once", async () => {
    const migration = readFileSync("supabase/migrations/0458_studio_sms_toll_free_approval.sql", "utf8");
    const start = migration.indexOf("do $$\ndeclare\n  v_sender uuid;");
    const block = migration.slice(start, migration.indexOf("end $$;", start) + "end $$;".length);
    expect(start).toBeGreaterThan(-1);
    await inTx(async (q) => {
      const t = await setUp(q);
      await q(`alter table public.studio_sms_sender_registrations disable trigger studio_sms_sender_registrations_carry_shared_stops`);
      await t.registerAs("approved");
      await q(`alter table public.studio_sms_sender_registrations enable trigger studio_sms_sender_registrations_carry_shared_stops`);
      expect(await t.carried()).toBe(0);
      await q(block);
      expect(await t.carried()).toBe(1);
      await q(block);
      expect(await t.carried()).toBe(1);
      expect(await t.blocked()).toBe(true);
    });
  });
  it("a toll-free number approved before the shared number is registered takes its STOPs over at the registration, once", async () => {
    await inTx(async (q) => {
      const t = await setUp(q);
      await q(`set local session_replication_role = replica`);
      await q(`delete from public.sms_platform_numbers`);
      await q(`set local session_replication_role = origin`);
      await t.registerAs("approved");
      expect(await t.carried()).toBe(0);
      const registered = (await q(`select public.register_sms_platform_number($1, null, 'ops-handle') as r`, [t.shared])).rows[0]!.r;
      expect(registered).toMatchObject({ result: "registered", added: ["phone"] });
      expect(await t.carried()).toBe(1);
      expect(await t.blocked()).toBe(true);
      await t.registerAs("approved");
      expect(await t.carried()).toBe(1);
    });
  });
  it("while a pre-stack STOP has no sender, a toll-free approval refuses (the order #1997 enforces), and nothing is approved", async () => {
    await inTx(async (q) => {
      const t = await setUp(q);
      await q(`insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source) values (null, $1, 'stop', 'legacy_row_opt_out')`, [randomNanpTestNumber("555")]);
      await q(`savepoint before_approval`);
      await expect(t.registerAs("approved")).rejects.toMatchObject({ code: "55000", hint: "legacy_stops_unattributed" });
      await q(`rollback to savepoint before_approval`);
      expect(await t.carried()).toBe(0);
    });
  });
});
