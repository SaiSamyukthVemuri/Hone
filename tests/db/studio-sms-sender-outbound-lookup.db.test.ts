import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminQuery,
  asRole,
  closePool,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";

let studioA: SeededStudio;
let studioB: SeededStudio;

const A_SID = "MG" + "a2".repeat(16);
const B_SID = "MG" + "b2".repeat(16);

async function seedSender(
  s: SeededStudio,
  status: string,
  ev: { phone: string; pnSid: string; msgSid: string; claimKey: string },
  complete = true,
): Promise<void> {
  await adminQuery(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country,
        claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
        provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id,
        provisioning_lease_generation, provisioned_at, last_test_ok_at)
     values ($1, 'twilio', $2, 'CA',
             $3,
             case when $7 then $3 end,
             case when $7 then $4 end,
             $5,
             $6, now(), $8,
             1,
             case when $7 then now() end,
             case when $7 then now() end)`,
    [s.studioId, status, ev.phone, ev.pnSid, ev.msgSid, ev.claimKey, complete, s.practitionerId],
  );
}

const EV_A = {
  phone: "+15555550101",
  pnSid: "PN" + "a1".repeat(16),
  msgSid: "MG" + "a2".repeat(16),
  claimKey: "hone-sms-" + "a3".repeat(16),
};
const EV_B = {
  phone: "+15555550202",
  pnSid: "PN" + "b1".repeat(16),
  msgSid: "MG" + "b2".repeat(16),
  claimKey: "hone-sms-" + "b3".repeat(16),
};

beforeAll(async () => {
  studioA = await seedStudio("sms-out-a");
  studioB = await seedStudio("sms-out-b");
  await seedSender(studioA, "active", EV_A);
  await seedSender(studioB, "active", EV_B);
});

afterAll(async () => {
  await adminQuery(
    `delete from public.studio_sms_senders where studio_id = any($1::uuid[])`,
    [[studioA.studioId, studioB.studioId]],
  ).catch(() => {});
  await closePool();
});

describe("the lookup resolves each studio to its own sender", () => {
  it("Studio A resolves A's messaging service", async () => {
    const r = await asRole("service_role", (q) =>
      q(`select messaging_service_sid from public.resolve_active_studio_sms_sender($1)`, [
        studioA.studioId,
      ]),
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].messaging_service_sid).toBe(A_SID);
  });

  it("Studio B resolves B's, and A's lookup never returns it", async () => {
    const b = await asRole("service_role", (q) =>
      q(`select messaging_service_sid from public.resolve_active_studio_sms_sender($1)`, [
        studioB.studioId,
      ]),
    );
    expect(b.rows[0].messaging_service_sid).toBe(B_SID);

    const a = await asRole("service_role", (q) =>
      q(`select messaging_service_sid from public.resolve_active_studio_sms_sender($1)`, [
        studioA.studioId,
      ]),
    );
    expect(a.rows.map((x: { messaging_service_sid: string }) => x.messaging_service_sid))
      .not.toContain(B_SID);
  });

  it("a studio with no sender row resolves to zero rows, not an error", async () => {
    const bare = await seedStudio("sms-out-bare");
    const r = await asRole("service_role", (q) =>
      q(`select messaging_service_sid from public.resolve_active_studio_sms_sender($1)`, [
        bare.studioId,
      ]),
    );
    expect(r.rows).toHaveLength(0);
  });

  it("a NON-ACTIVE sender resolves to nothing", async () => {
    const pending = await seedStudio("sms-out-pending");
    await seedSender(
      pending,
      "provisioning",
      { phone: "+15555550303", pnSid: "PN" + "c1".repeat(16),
        msgSid: "MG" + "c2".repeat(16), claimKey: "hone-sms-" + "c3".repeat(16) },
      false,
    );
    const r = await asRole("service_role", (q) =>
      q(`select messaging_service_sid from public.resolve_active_studio_sms_sender($1)`, [
        pending.studioId,
      ]),
    );
    expect(r.rows).toHaveLength(0);
    await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [
      pending.studioId,
    ]);
  });
});

describe("the routing-alert dedupe is enforced by PostgreSQL, under concurrency", () => {
  const EVENTS = [
    "sms_sender_not_active_for_studio",
    "sms_sender_ambiguous",
    "sms_sender_read_failed",
  ] as const;

  async function insertAlert(studioId: string, event: string) {
    return adminQuery(
      `insert into public.ops_alerts (severity, event, message, studio_id, safe_details)
       values ('warning', $2, 'routing failure', $1, '{}'::jsonb)`,
      [studioId, event],
    );
  }

  afterAll(async () => {
    await adminQuery(
      `delete from public.ops_alerts where studio_id = any($1::uuid[])`,
      [[studioA.studioId, studioB.studioId]],
    ).catch(() => {});
  });

  it("TWO SIMULTANEOUS inserts produce exactly ONE unresolved alert", async () => {
    const both = await Promise.allSettled([
      insertAlert(studioA.studioId, EVENTS[0]),
      insertAlert(studioA.studioId, EVENTS[0]),
    ]);
    const ok = both.filter((r) => r.status === "fulfilled").length;
    const conflicted = both.filter(
      (r) => r.status === "rejected" && (r.reason as { code?: string })?.code === "23505",
    ).length;

    expect(ok).toBe(1);
    expect(conflicted).toBe(1);

    const rows = await adminQuery(
      `select count(*)::int n from public.ops_alerts
        where studio_id = $1 and event = $2 and resolved_at is null`,
      [studioA.studioId, EVENTS[0]],
    );
    expect(rows.rows[0].n).toBe(1);
  });

  it("a THIRD later attempt is still refused while the alert is open", async () => {
    await expect(insertAlert(studioA.studioId, EVENTS[0])).rejects.toMatchObject({
      code: "23505",
    });
  });

  it("a DIFFERENT routing reason is independent", async () => {
    await expect(insertAlert(studioA.studioId, EVENTS[1])).resolves.toBeDefined();
    await expect(insertAlert(studioA.studioId, EVENTS[2])).resolves.toBeDefined();
  });

  it("a DIFFERENT studio is independent", async () => {
    await expect(insertAlert(studioB.studioId, EVENTS[0])).resolves.toBeDefined();
  });

  it("RESOLVING the alert re-arms it — nothing is suppressed forever", async () => {
    await adminQuery(
      `update public.ops_alerts set resolved_at = now()
        where studio_id = $1 and event = $2 and resolved_at is null`,
      [studioA.studioId, EVENTS[0]],
    );
    await expect(insertAlert(studioA.studioId, EVENTS[0])).resolves.toBeDefined();
    const rows = await adminQuery(
      `select count(*)::int n from public.ops_alerts
        where studio_id = $1 and event = $2 and resolved_at is null`,
      [studioA.studioId, EVENTS[0]],
    );
    expect(rows.rows[0].n).toBe(1);
  });

  it("UNRELATED ops_alert events keep their existing many-open-rows semantics", async () => {
    await expect(insertAlert(studioA.studioId, "cron_route_failed")).resolves.toBeDefined();
    await expect(insertAlert(studioA.studioId, "cron_route_failed")).resolves.toBeDefined();
    const rows = await adminQuery(
      `select count(*)::int n from public.ops_alerts
        where studio_id = $1 and event = 'cron_route_failed' and resolved_at is null`,
      [studioA.studioId],
    );
    expect(rows.rows[0].n).toBe(2);
  });
});

describe("ambiguity is unrepresentable, so the lookup can never pick a winner", () => {
  it("a SECOND live sender for one studio is refused by the database", async () => {
    const dup = {
      phone: "+15555550404",
      pnSid: "PN" + "d1".repeat(16),
      msgSid: "MG" + "d2".repeat(16),
      claimKey: "hone-sms-" + "d3".repeat(16),
    };
    await expect(seedSender(studioA, "active", dup)).rejects.toMatchObject({
      code: "23505",
    });
  });

  it("the studio still resolves to exactly ONE sender afterwards", async () => {
    const r = await asRole("service_role", (q) =>
      q(`select messaging_service_sid from public.resolve_active_studio_sms_sender($1)`, [
        studioA.studioId,
      ]),
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].messaging_service_sid).toBe(A_SID);
  });
});

describe("only the narrow function crosses 0191's boundary", () => {
  it("anon is DENIED execute", async () => {
    await expect(
      asRole("anon", (q) =>
        q(`select * from public.resolve_active_studio_sms_sender($1)`, [studioA.studioId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("authenticated is DENIED execute", async () => {
    await expect(
      asRole("authenticated", (q) =>
        q(`select * from public.resolve_active_studio_sms_sender($1)`, [studioA.studioId]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("service_role STILL cannot read studio_sms_senders directly", async () => {
    await expect(
      asRole("service_role", (q) =>
        q(`select messaging_service_sid from public.studio_sms_senders limit 1`),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("authenticated still cannot read the provider identifiers", async () => {
    await expect(
      asRole("authenticated", (q) =>
        q(`select messaging_service_sid from public.studio_sms_senders limit 1`),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
});
