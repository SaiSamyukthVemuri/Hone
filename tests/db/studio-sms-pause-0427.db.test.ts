import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { parseSmsPermissionFacts, smsSendVerdict } from "@/lib/sms/consent-ledger";

// HON-93 / 0427.
//   1. An operator pause (set_studio_sms_pause) takes ONE studio's approved sender away at once, so every send path that resolves it
//      sends nothing; resuming gives it back. The history is append-only and records actor and reason. service_role only.
//   2. A STOP sent to a number that is no studio's own sender (Hone's shared number) blocks every sender, so it still blocks a client
//      after their studio moves to its own number. A STOP to a studio's own number still blocks that number only.
//   3. (0423, extended) a binding that is failed, unrecognized or none resolves no sender.

type Ev = { phone: string; pnSid: string; msgSid: string; claimKey: string };
const ev = (phone: string): Ev => {
  const hex = randomUUID().replace(/-/g, "");
  return { phone, pnSid: `PN${hex}`, msgSid: `MG${hex}`, claimKey: `hone-sms-${hex}` };
};
const EV_A = ev("+15555550401");
const EV_B = ev("+15555550402");
const SHARED = "+15555550499"; // stands in for Hone's shared number: no studio_sms_senders row has it

const senderIds = new Map<string, string>();
const studios: SeededStudio[] = [];

async function seedSender(s: SeededStudio, e: Ev) {
  const r = await adminQuery(
    `insert into public.studio_sms_senders
       (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
        messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
        provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
     values ($1,'twilio','active','US',$2,$2,$3,$4,$5,now(),$6,1, now(), now())
     returning id`,
    [s.studioId, e.phone, e.pnSid, e.msgSid, e.claimKey, s.practitionerId],
  );
  senderIds.set(s.studioId, r.rows[0].id);
}

async function bind(s: SeededStudio, e: Ev, status: string) {
  const campaign = status === "none" ? null : "QE" + "9".repeat(32);
  await adminQuery(
    `insert into public.studio_sms_sender_campaign_bindings
       (studio_id, sender_id, phone_number, messaging_service_sid, campaign_sid, campaign_status, context, checked_at, verified_at)
     values ($1,$2,$3,$4,$5,$6,'evidence', now(), case when $6 = 'verified' then now() end)
     on conflict (sender_id) do update set campaign_sid = excluded.campaign_sid, campaign_status = excluded.campaign_status,
       checked_at = excluded.checked_at, verified_at = excluded.verified_at`,
    [s.studioId, senderIds.get(s.studioId), e.phone, e.msgSid, campaign, status],
  );
}

const resolve = async (s: SeededStudio) =>
  (await asRole("service_role", (q) => q(`select * from public.resolve_approved_studio_sms_sender($1)`, [s.studioId]))).rows;

const setPause = async (s: SeededStudio | { studioId: string }, pause: boolean, actor = "ops-handle", reason = "carrier complaint") =>
  String(
    // A PERSISTING connection: asRole() rolls back at the end of each call, so a pause made through it would never be seen by the next
    // call. service_role's EXECUTE (and nobody else's) is asserted on its own below.
    (await adminQuery(`select public.set_studio_sms_pause($1, $2, $3, $4) as r`, [s.studioId, pause, actor, reason]))
      .rows[0]!.r,
  );

const pauseState = async (s: SeededStudio) =>
  (await adminQuery(`select public.studio_sms_pause_state($1) as s`, [s.studioId])).rows[0]!.s as {
    paused: boolean;
    actor: string | null;
    reason: string | null;
    since: string | null;
  };

let A: SeededStudio, B: SeededStudio;

beforeAll(async () => {
  A = await seedStudio("hon93-pause-a");
  B = await seedStudio("hon93-pause-b");
  studios.push(A, B);
  await seedSender(A, EV_A);
  await bind(A, EV_A, "verified");
  await seedSender(B, EV_B);
  await bind(B, EV_B, "verified");
});

afterAll(async () => {
  await adminQuery(`delete from public.studio_sms_senders where studio_id = any($1::uuid[])`, [studios.map((s) => s.studioId)]).catch(() => {});
  await closePool();
});

describe("studio SMS pause: one studio, immediately", () => {
  it("a paused studio resolves no sender; another studio is untouched; resuming restores it", async () => {
    expect(await resolve(A)).toHaveLength(1);
    expect(await setPause(A, true)).toBe("paused");
    expect(await resolve(A)).toEqual([]);
    expect(await resolve(B)).toHaveLength(1);
    expect(await setPause(A, false, "ops-handle", "complaint resolved")).toBe("resumed");
    expect(await resolve(A)).toHaveLength(1);
  });

  it("repeat and invalid requests write nothing", async () => {
    const count = async () =>
      Number((await adminQuery(`select count(*)::int as n from public.studio_sms_pause_events where studio_id = $1`, [A.studioId])).rows[0]!.n);
    const before = await count();
    expect(await setPause(A, false)).toBe("already_resumed");
    expect(await setPause(A, true)).toBe("paused");
    expect(await setPause(A, true)).toBe("already_paused");
    expect(await setPause({ studioId: randomUUID() }, true)).toBe("studio_not_found");
    expect(await setPause(A, false, "", "reason")).toBe("invalid_input");
    expect(await setPause(A, false, "ops-handle", "  ")).toBe("invalid_input");
    expect(await count()).toBe(before + 1);
    expect(await setPause(A, false, "ops-handle", "test cleanup")).toBe("resumed");
  });

  it("the state reader names the latest actor, reason and time", async () => {
    expect(await setPause(A, true, "ops-two", "spike of 30007")).toBe("paused");
    expect(await pauseState(A)).toMatchObject({ paused: true, actor: "ops-two", reason: "spike of 30007" });
    expect((await pauseState(B)).paused).toBe(false);
    expect(await setPause(A, false, "ops-two", "cleared")).toBe("resumed");
    expect((await pauseState(A)).paused).toBe(false);
  });

  it("the history is append-only", async () => {
    await expect(adminQuery(`update public.studio_sms_pause_events set reason = 'edited' where studio_id = $1`, [A.studioId])).rejects.toMatchObject({
      code: "23514",
    });
    await expect(adminQuery(`delete from public.studio_sms_pause_events where studio_id = $1`, [A.studioId])).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery(`truncate public.studio_sms_pause_events`)).rejects.toMatchObject({ code: "23514" });
  });

  it("deleting a studio removes its history (the cascade is the one permitted delete)", async () => {
    const gone = await seedStudio("hon93-pause-gone");
    expect(await setPause(gone, true)).toBe("paused");
    await adminQuery(`delete from public.studios where id = $1`, [gone.studioId]);
    const n = (await adminQuery(`select count(*)::int as n from public.studio_sms_pause_events where studio_id = $1`, [gone.studioId])).rows[0]!.n;
    expect(n).toBe(0);
  });
});

describe("studio SMS pause: privileges", () => {
  it("the writer and the reader are service_role only", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select public.set_studio_sms_pause($1, true, 'x', 'reason')`, [A.studioId]))).rejects.toMatchObject({
        code: "42501",
      });
      await expect(asRole(role, (q) => q(`select public.studio_sms_pause_state($1)`, [A.studioId]))).rejects.toMatchObject({ code: "42501" });
    }
    // service_role CAN run both (inside asRole's rolled-back transaction, so nothing persists here).
    const ran = await asRole("service_role", async (q) => [
      (await q(`select public.studio_sms_pause_state($1) as s`, [A.studioId])).rows[0]!.s.paused,
      (await q(`select public.set_studio_sms_pause($1, true, 'ops-handle', 'privilege check') as r`, [A.studioId])).rows[0]!.r,
    ]);
    expect(typeof ran[0]).toBe("boolean");
    expect(typeof ran[1]).toBe("string");
  });

  it("no API role reads or writes the table or calls the helper", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await expect(asRole(role, (q) => q(`select * from public.studio_sms_pause_events limit 1`))).rejects.toMatchObject({ code: "42501" });
      await expect(
        asRole(role, (q) => q(`insert into public.studio_sms_pause_events (studio_id, action, reason, actor) values ($1, 'paused', 'abc', 'x')`, [A.studioId])),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role, (q) => q(`select public.studio_sms_paused($1)`, [A.studioId]))).rejects.toMatchObject({ code: "42501" });
    }
  });
});

describe("a STOP on Hone's shared number blocks the studio's own number", () => {
  const facts = async (studio: SeededStudio, phone: string) =>
    (await adminQuery(`select public.sms_send_permission_facts($1, $2) as f`, [studio.studioId, phone])).rows[0]!.f;
  const keyword = (sender: string, phone: string, kind: "stop" | "start") =>
    adminQuery(`select public.record_sms_keyword($1, $2, $3, $4)`, [sender, phone, kind, `SM${randomUUID().replace(/-/g, "")}`]);

  it("a STOP to the shared number reads as an unknown-sender STOP, and the verdict for the studio's own sender is stopped", async () => {
    const phone = "+15555550481";
    await keyword(SHARED, phone, "stop");
    const raw = await facts(A, phone);
    expect(raw.keywords).toEqual([expect.objectContaining({ sender: null, stop_stands: true })]);
    const parsed = parseSmsPermissionFacts({ ...raw, purposes: ["appointment_reminders"] });
    expect(parsed).not.toBeNull();
    expect(smsSendVerdict(parsed!, { purpose: "appointment_reminders", sender: EV_A.phone })).toEqual({ ok: false, reason: "stopped" });
  });

  it("a START to the shared number does not lift it (an unknown-sender STOP is never lifted by a START)", async () => {
    const phone = "+15555550482";
    await keyword(SHARED, phone, "stop");
    await keyword(SHARED, phone, "start");
    const raw = await facts(A, phone);
    expect(raw.keywords).toEqual([expect.objectContaining({ sender: null, stop_stands: true })]);
    const parsed = parseSmsPermissionFacts({ ...raw, purposes: ["appointment_reminders"] });
    expect(smsSendVerdict(parsed!, { purpose: "appointment_reminders", sender: EV_A.phone })).toEqual({ ok: false, reason: "stopped" });
  });

  it("a START to a studio's own number still lifts that number's STOP", async () => {
    const phone = "+15555550484";
    await keyword(EV_B.phone, phone, "stop");
    await keyword(EV_B.phone, phone, "start");
    const raw = await facts(B, phone);
    expect(raw.keywords).toEqual([expect.objectContaining({ sender: EV_B.phone, stop_stands: false })]);
  });

  it("Sam 7 Dec: a STOP to studio B's own number blocks A's number too, until a START to A's number, which lifts A only", async () => {
    const phone = "+15555550483";
    await keyword(EV_B.phone, phone, "stop");
    const raw = await facts(A, phone);
    expect(raw.keywords).toEqual([expect.objectContaining({ sender: EV_B.phone, stop_stands: true })]);
    const parsed = parseSmsPermissionFacts({ ...raw, purposes: ["appointment_reminders"] });
    expect(smsSendVerdict(parsed!, { purpose: "appointment_reminders", sender: EV_A.phone })).toEqual({ ok: false, reason: "stopped" });
    expect(smsSendVerdict(parsed!, { purpose: "appointment_reminders", sender: EV_B.phone })).toEqual({ ok: false, reason: "stopped" });
    const started = await adminQuery(`select public.record_sms_keyword($1, $2, 'start', $3) as r`, [EV_A.phone, phone, `SM${randomUUID().replace(/-/g, "")}`]);
    expect(started.rows[0]!.r).toBe("restored");
    const after = parseSmsPermissionFacts({ ...(await facts(A, phone)), purposes: ["appointment_reminders"] });
    expect(smsSendVerdict(after!, { purpose: "appointment_reminders", sender: EV_A.phone })).toEqual({ ok: true });
    expect(smsSendVerdict(after!, { purpose: "appointment_reminders", sender: EV_B.phone })).toEqual({ ok: false, reason: "stopped" });
  });
});

describe("Hone's own sending identity can never become a studio sender (Privacy D.1 finding 1)", () => {
  // The list is append-only and these calls persist, so every run uses fresh synthetic identities (a re-run must not meet its own rows).
  // A seeded sender here also gets a 0229 campaign binding, which requires an exchange starting 2-9.
  const fresh = () => randomNanpTestNumber("555");
  const PLATFORM = fresh();
  const PLATFORM_MG = "MG" + randomUUID().replace(/-/g, "");
  type Registered = { result: string; added: string[] };
  const registerFull = async (phone: string | null, mg: string | null) =>
    (await adminQuery(`select public.register_sms_platform_number($1, $2, 'ops-handle') as r`, [phone, mg])).rows[0]!.r as Registered;
  const register = async (phone: string | null, mg: string | null) => (await registerFull(phone, mg)).result;
  const freshMg = () => "MG" + randomUUID().replace(/-/g, "");
  const listed = async (phone: string | null, mg: string | null) =>
    (
      await adminQuery(
        `select count(*)::int as n from public.sms_platform_numbers where phone_e164 = $1 or messaging_service_sid = $2`,
        [phone, mg],
      )
    ).rows[0]!.n as number;
  const facts = async (studio: SeededStudio, phone: string) =>
    (await adminQuery(`select public.sms_send_permission_facts($1, $2) as f`, [studio.studioId, phone])).rows[0]!.f;

  it("registers once; a second registration is reported, not duplicated", async () => {
    expect(await registerFull(PLATFORM, PLATFORM_MG)).toEqual({ result: "registered", added: ["phone", "messaging_service"] });
    expect(await registerFull(PLATFORM, null)).toEqual({ result: "already_registered", added: [] });
    expect(await register(null, null)).toBe("invalid_input");
    expect(await register("not-a-number", null)).toBe("invalid_input");
  });

  // Codex P2 4818625813 on #1997: an OR test reported already_registered when EITHER identity was listed, so the other was never
  // recorded and STOPs sent to it stopped counting as shared-sender STOPs. Every supplied identity not yet listed is appended.
  describe("each supplied identity is listed, whatever the other's state", () => {
    it("both new: both listed", async () => {
      const [p, m] = [fresh(), freshMg()];
      expect(await registerFull(p, m)).toEqual({ result: "registered", added: ["phone", "messaging_service"] });
      expect(await listed(p, null)).toBe(1);
      expect(await listed(null, m)).toBe(1);
    });
    it("new phone with a known service: the phone is added", async () => {
      const m = freshMg();
      await registerFull(null, m);
      const p = fresh();
      expect(await registerFull(p, m)).toEqual({ result: "registered", added: ["phone"] });
      expect(await listed(p, null)).toBe(1);
      expect(await listed(null, m)).toBe(1); // still exactly one row for the service: append-only, no duplicate
    });
    it("known phone with a new service: the service is added", async () => {
      const p = fresh();
      await registerFull(p, null);
      const m = freshMg();
      expect(await registerFull(p, m)).toEqual({ result: "registered", added: ["messaging_service"] });
      expect(await listed(null, m)).toBe(1);
      expect(await listed(p, null)).toBe(1);
    });
    it("both known (in separate rows or one): already_registered, nothing added", async () => {
      const [p, m] = [fresh(), freshMg()];
      await registerFull(p, null);
      await registerFull(null, m);
      expect(await registerFull(p, m)).toEqual({ result: "already_registered", added: [] });
      const [p2, m2] = [fresh(), freshMg()];
      await registerFull(p2, m2);
      expect(await registerFull(p2, m2)).toEqual({ result: "already_registered", added: [] });
    });
    it("Privacy I.1: a studio claiming a listed Messaging Service id in the OTHER case is refused; the list holds one spelling", async () => {
      const hex = randomUUID().replace(/-/g, "");
      const upper = "MG" + hex.toUpperCase();
      expect(await registerFull(null, upper)).toEqual({ result: "registered", added: ["messaging_service"] });
      expect(
        (await adminQuery(`select messaging_service_sid from public.sms_platform_numbers where lower(messaging_service_sid) = lower($1)`, [upper])).rows,
      ).toEqual([{ messaging_service_sid: "MG" + hex.toLowerCase() }]);
      expect(await registerFull(null, "MG" + hex.toLowerCase())).toEqual({ result: "already_registered", added: [] });
      const s = await seedStudio("hon93-platform-mg-case");
      studios.push(s);
      await expect(seedSender(s, { ...ev(fresh()), msgSid: upper })).rejects.toMatchObject({ code: "23514" });
      await expect(seedSender(s, { ...ev(fresh()), msgSid: "MG" + hex.toLowerCase() })).rejects.toMatchObject({ code: "23514" });
      await expect(adminQuery(`insert into public.sms_platform_numbers (messaging_service_sid, actor) values ($1, 'x')`, ["MG" + hex.toUpperCase().slice(0, 31) + "A"])).rejects.toMatchObject({ code: "23514" });
    });

    it("a STOP to the newly added phone blocks every sender", async () => {
      const m = freshMg();
      await registerFull(null, m);
      const p = fresh();
      await registerFull(p, m);
      const client = "+15555550487";
      await adminQuery(`select public.record_sms_keyword($1, $2, 'stop', $3)`, [p, client, `SM${randomUUID().replace(/-/g, "")}`]);
      expect((await facts(A, client)).keywords).toEqual([expect.objectContaining({ sender: null, stop_stands: true })]);
    });
  });

  it("a STOP to the platform number keeps blocking every sender even after a studio tries to take the number", async () => {
    const phone = "+15555550485";
    await adminQuery(`select public.record_sms_keyword($1, $2, 'stop', $3)`, [PLATFORM, phone, `SM${randomUUID().replace(/-/g, "")}`]);
    const s = await seedStudio("hon93-platform-taker");
    studios.push(s);
    await expect(seedSender(s, { ...ev(PLATFORM) })).rejects.toMatchObject({ code: "23514" });
    await expect(seedSender(s, { ...ev(fresh()), msgSid: PLATFORM_MG })).rejects.toMatchObject({ code: "23514" });
    const raw = await facts(A, phone);
    expect(raw.keywords).toEqual([expect.objectContaining({ sender: null, stop_stands: true })]);
  });

  it("a number registered while a studio already holds it is treated as non-studio (the STOP only widens)", async () => {
    const phone = "+15555550486";
    const held = ev(fresh());
    const s = await seedStudio("hon93-platform-held");
    studios.push(s);
    await seedSender(s, held);
    await adminQuery(`select public.record_sms_keyword($1, $2, 'stop', $3)`, [held.phone, phone, `SM${randomUUID().replace(/-/g, "")}`]);
    expect((await facts(A, phone)).keywords).toEqual([expect.objectContaining({ sender: held.phone })]);
    expect(await register(held.phone, null)).toBe("registered_held_by_studio");
    expect((await facts(A, phone)).keywords).toEqual([expect.objectContaining({ sender: null, stop_stands: true })]);
  });

  // Codex P2 4819484468 at 3bab8a317: a REPEAT registration returned already_registered without re-checking studio ownership, so a
  // retry while a studio still held the identity reported success and the launch gate (scripts/sms-platform-number.mjs exit 0,
  // runbook §2a) cleared. Every supplied identity is checked on every call; already_registered only when none is held.
  it("a repeat registration still reports registered_held_by_studio while a studio holds the identity; once released it succeeds", async () => {
    const held = ev(fresh());
    const s = await seedStudio("hon93-platform-held-repeat");
    studios.push(s);
    await seedSender(s, held);
    // First call: listed, but a studio holds the number.
    expect(await registerFull(held.phone, null)).toEqual({ result: "registered_held_by_studio", added: ["phone"] });
    // Repeat: nothing new to add, and the studio STILL holds it, so it is still a failure for the launch gate.
    expect(await registerFull(held.phone, null)).toEqual({ result: "registered_held_by_studio", added: [] });
    // The same for the Messaging Service the studio holds, first and repeat.
    expect(await registerFull(null, held.msgSid)).toEqual({ result: "registered_held_by_studio", added: ["messaging_service"] });
    expect(await registerFull(null, held.msgSid)).toEqual({ result: "registered_held_by_studio", added: [] });
    // Both together, with only one held: still held.
    expect(await registerFull(held.phone, freshMg())).toMatchObject({ result: "registered_held_by_studio" });
    // The studio sender is released (0191's own transitions: active -> releasing -> released): the repeat now succeeds.
    const id = senderIds.get(s.studioId)!;
    await adminQuery(`update public.studio_sms_senders set status = 'releasing' where id = $1`, [id]);
    await adminQuery(`update public.studio_sms_senders set status = 'released', released_at = now() where id = $1`, [id]);
    expect(await registerFull(held.phone, null)).toEqual({ result: "already_registered", added: [] });
    expect(await registerFull(null, held.msgSid)).toEqual({ result: "already_registered", added: [] });
  });

  it("the list is append-only, private, and its writer is service_role only", async () => {
    expect(
      (await asRole("service_role", (q) => q(`select public.register_sms_platform_number($1, null, 'ops-handle') as r`, [fresh()]))).rows[0]!.r,
    ).toEqual({ result: "registered", added: ["phone"] });
    await expect(adminQuery(`delete from public.sms_platform_numbers`)).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery(`update public.sms_platform_numbers set actor = 'x'`)).rejects.toMatchObject({ code: "23514" });
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await expect(asRole(role, (q) => q(`select * from public.sms_platform_numbers limit 1`))).rejects.toMatchObject({ code: "42501" });
    }
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select public.register_sms_platform_number($1, null, 'x')`, [fresh()]))).rejects.toMatchObject({
        code: "42501",
      });
    }
  });
});

describe("0423 approval: every non-verified campaign status resolves no sender", () => {
  for (const status of ["failed", "unrecognized", "none", "suspended", "pending", "in_progress"]) {
    it(`${status}: no sender`, async () => {
      const s = await seedStudio(`hon93-campaign-${status}`);
      studios.push(s);
      const e = ev(`+1555555${String(1000 + studios.length).slice(-4)}`);
      await seedSender(s, e);
      await bind(s, e, "verified");
      expect(await resolve(s)).toHaveLength(1);
      await bind(s, e, status);
      expect(await resolve(s)).toEqual([]);
    });
  }
});
