import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, asRole, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { parseSmsPermissionFacts, smsSendVerdict } from "@/lib/sms/consent-ledger";
type Ev = { phone: string; pnSid: string; msgSid: string; claimKey: string };
const ev = (phone: string): Ev => {
  const hex = randomUUID().replace(/-/g, "");
  return { phone, pnSid: `PN${hex}`, msgSid: `MG${hex}`, claimKey: `hone-sms-${hex}` };
};
const EV_A = ev("+15555550401");
const EV_B = ev("+15555550402");
const SHARED = "+15555550499";
const senderIds = new Map<string, string>();
const studios: SeededStudio[] = [];
async function seedSender(s: SeededStudio, e: Ev, q: UserQuery = adminQuery) {
  const r = await q(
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
describe("owner decision, 11 Dec 2026: STOP and START are per sending number (shared number, studio numbers, cross-studio)", () => {
  const facts = async (studio: SeededStudio, phone: string, rowStopAt: string | null = null) =>
    (await adminQuery(`select public.sms_send_permission_facts($1, $2, $3) as f`, [studio.studioId, phone, rowStopAt])).rows[0]!.f;
  const keyword = async (sender: string, phone: string, kind: "stop" | "start") =>
    String((await adminQuery(`select public.record_sms_keyword($1, $2, $3, $4) as r`, [sender, phone, kind, `SM${randomUUID().replace(/-/g, "")}`])).rows[0]!.r);
  const verdictFor = async (studio: SeededStudio, phone: string, sender: string, rowStopAt: string | null = null) => {
    const parsed = parseSmsPermissionFacts({ ...(await facts(studio, phone, rowStopAt)), purposes: ["appointment_reminders"] });
    expect(parsed).not.toBeNull();
    return smsSendVerdict(parsed!, { purpose: "appointment_reminders", sender, rowStopAt });
  };
  const OK = { ok: true };
  const STOPPED = { ok: false, reason: "stopped" };
  it("a STOP to the shared number blocks the shared number only, never a studio's own number", async () => {
    const phone = "+15555550481";
    expect(await keyword(SHARED, phone, "stop")).toBe("recorded");
    expect((await facts(A, phone)).keywords).toEqual([expect.objectContaining({ sender: SHARED, stop_stands: true })]);
    expect(await verdictFor(A, phone, SHARED)).toEqual(STOPPED);
    expect(await verdictFor(A, phone, EV_A.phone)).toEqual(OK);
    expect(await verdictFor(B, phone, EV_B.phone)).toEqual(OK);
  });
  it("a START to the shared number restores the shared number's texts", async () => {
    const phone = "+15555550482";
    await keyword(SHARED, phone, "stop");
    expect(await keyword(SHARED, phone, "start")).toBe("restored");
    expect((await facts(A, phone)).keywords).toEqual([expect.objectContaining({ sender: SHARED, stop_stands: false })]);
    expect(await verdictFor(A, phone, SHARED)).toEqual(OK);
  });
  it("a STOP to a studio's own number blocks that number only: not the shared number, not another studio's number", async () => {
    const phone = "+15555550483";
    expect(await keyword(EV_B.phone, phone, "stop")).toBe("recorded");
    expect(await verdictFor(B, phone, EV_B.phone)).toEqual(STOPPED);
    expect(await verdictFor(A, phone, EV_A.phone)).toEqual(OK);
    expect(await verdictFor(A, phone, SHARED)).toEqual(OK);
  });
  it("a START to a studio's own number lifts that number's STOP", async () => {
    const phone = "+15555550484";
    await keyword(EV_B.phone, phone, "stop");
    expect(await keyword(EV_B.phone, phone, "start")).toBe("restored");
    expect((await facts(B, phone)).keywords).toEqual([expect.objectContaining({ sender: EV_B.phone, stop_stands: false })]);
    expect(await verdictFor(B, phone, EV_B.phone)).toEqual(OK);
  });
  it("a START to another number (studio A's, or the shared one) lifts nothing: it is a noop and B's STOP stands", async () => {
    const phone = "+15555550488";
    await keyword(EV_B.phone, phone, "stop");
    expect(await keyword(EV_A.phone, phone, "start")).toBe("noop");
    expect(await keyword(SHARED, phone, "start")).toBe("noop");
    expect(await verdictFor(B, phone, EV_B.phone)).toEqual(STOPPED);
    expect(await verdictFor(A, phone, EV_A.phone)).toEqual(OK);
  });
  it("a START to the shared number never lifts a STOP sent to a studio's own number, and the reverse", async () => {
    const phone = "+15555550489";
    await keyword(EV_A.phone, phone, "stop");
    await keyword(SHARED, phone, "stop");
    expect(await keyword(SHARED, phone, "start")).toBe("restored");
    expect(await verdictFor(A, phone, SHARED)).toEqual(OK);
    expect(await verdictFor(A, phone, EV_A.phone)).toEqual(STOPPED);
    await keyword(SHARED, phone, "stop");
    expect(await keyword(EV_A.phone, phone, "start")).toBe("restored");
    expect(await verdictFor(A, phone, EV_A.phone)).toEqual(OK);
    expect(await verdictFor(A, phone, SHARED)).toEqual(STOPPED);
  });
  it("cross-studio isolation with the row stamp: a STOP to A's number stamps B's client row, and B still texts (the ledger explains the stamp)", async () => {
    const phone = "+15555550490";
    await keyword(EV_A.phone, phone, "stop");
    const occurred = (
      await adminQuery(
        `select occurred_at from public.sms_keyword_events where phone_e164 = $1 and kind = 'stop' order by seq desc limit 1`,
        [phone],
      )
    ).rows[0]!.occurred_at as Date;
    const stamp = occurred.toISOString();
    expect((await facts(B, phone, stamp)).stamp_explained).toBe(true);
    expect(await verdictFor(B, phone, EV_B.phone, stamp)).toEqual(OK);
    expect(await verdictFor(A, phone, EV_A.phone, stamp)).toEqual(STOPPED);
    const unexplained = new Date(occurred.getTime() + 5).toISOString();
    expect(await verdictFor(B, phone, EV_B.phone, unexplained)).toEqual(STOPPED);
  });
  it("an unknown-sender STOP (a legacy row-only STOP) still blocks every number, and no START lifts it", async () => {
    // Constraint: rolled back, because an unattributed legacy STOP refuses every later studio-number approval on this stack.
    const ROLLBACK = new Error("rollback");
    const phone = "+15555550491";
    await expect(
      adminTx(async (q) => {
        await q(`insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source) values (null, $1, 'stop', 'legacy_row_opt_out')`, [phone]);
        for (const sender of [SHARED, EV_A.phone, EV_B.phone]) {
          expect(String((await q(`select public.record_sms_keyword($1, $2, 'start', $3) as r`, [sender, phone, `SM${randomUUID().replace(/-/g, "")}`])).rows[0]!.r)).toBe("noop");
        }
        for (const [studio, sender] of [[A, EV_A.phone], [A, SHARED], [B, EV_B.phone]] as const) {
          const f = (await q(`select public.sms_send_permission_facts($1, $2, null) as f`, [studio.studioId, phone])).rows[0]!.f;
          const parsed = parseSmsPermissionFacts({ ...f, purposes: ["appointment_reminders"] });
          expect(smsSendVerdict(parsed!, { purpose: "appointment_reminders", sender, rowStopAt: null })).toEqual(STOPPED);
        }
        throw ROLLBACK;
      }),
    ).rejects.toBe(ROLLBACK);
  });
  it("START never grants consent: after STOP and START the studio's purposes are only the ones the client agreed to (none here)", async () => {
    const phone = "+15555550492";
    await keyword(EV_A.phone, phone, "stop");
    expect(await keyword(EV_A.phone, phone, "start")).toBe("restored");
    const raw = await facts(A, phone);
    expect(raw.purposes).toEqual([]);
    const parsed = parseSmsPermissionFacts(raw)!;
    expect(smsSendVerdict(parsed, { purpose: "appointment_reminders", sender: EV_A.phone })).toEqual({ ok: false, reason: "no_consent_for_purpose" });
  });
});
describe("Hone's own sending identity can never become a studio sender (Privacy D.1 finding 1)", () => {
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
  it("serializes platform registration with a concurrent studio sender write", async () => {
    const studio = await seedStudio("hon93-platform-concurrent-studio");
    studios.push(studio);
    const candidate = ev(fresh());
    await adminTx(async (q) => {
      await seedSender(studio, candidate, q);
      await expect(adminTx(async (other) => {
        await other("set local lock_timeout = '250ms'");
        return other("select public.register_sms_platform_number($1, $2, 'ops-handle')", [candidate.phone, candidate.msgSid]);
      })).rejects.toMatchObject({ code: "55P03" });
    });
    expect(await register(candidate.phone, candidate.msgSid)).toBe("registered_held_by_studio");

    const nextStudio = await seedStudio("hon93-platform-concurrent-register");
    studios.push(nextStudio);
    const next = ev(fresh());
    await adminTx(async (q) => {
      const row = (await q("select public.register_sms_platform_number($1, $2, 'ops-handle') as r", [next.phone, next.msgSid])).rows[0];
      expect(row.r.result).toBe("registered");
      await expect(adminTx(async (other) => {
        await other("set local lock_timeout = '250ms'");
        await seedSender(nextStudio, next, other);
      })).rejects.toMatchObject({ code: "55P03" });
    });
    await expect(seedSender(nextStudio, next)).rejects.toMatchObject({ code: "23514" });
  });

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
      expect(await listed(null, m)).toBe(1);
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
    it("a STOP to the newly added phone is keyed to that phone (owner decision, 11 Dec 2026: per number)", async () => {
      const m = freshMg();
      await registerFull(null, m);
      const p = fresh();
      await registerFull(p, m);
      const client = fresh();
      await adminQuery(`select public.record_sms_keyword($1, $2, 'stop', $3)`, [p, client, `SM${randomUUID().replace(/-/g, "")}`]);
      expect((await facts(A, client)).keywords).toEqual([expect.objectContaining({ sender: p, stop_stands: true })]);
    });
  });
  it("a STOP to the platform number stays keyed to it, and no studio can take the number or its service", async () => {
    const phone = fresh();
    await adminQuery(`select public.record_sms_keyword($1, $2, 'stop', $3)`, [PLATFORM, phone, `SM${randomUUID().replace(/-/g, "")}`]);
    const s = await seedStudio("hon93-platform-taker");
    studios.push(s);
    await expect(seedSender(s, { ...ev(PLATFORM) })).rejects.toMatchObject({ code: "23514" });
    await expect(seedSender(s, { ...ev(fresh()), msgSid: PLATFORM_MG })).rejects.toMatchObject({ code: "23514" });
    const raw = await facts(A, phone);
    expect(raw.keywords).toEqual([expect.objectContaining({ sender: PLATFORM, stop_stands: true })]);
  });
  it("a number registered while a studio already holds it is reported held; its STOPs stay keyed to the number", async () => {
    const phone = fresh();
    const held = ev(fresh());
    const s = await seedStudio("hon93-platform-held");
    studios.push(s);
    await seedSender(s, held);
    await adminQuery(`select public.record_sms_keyword($1, $2, 'stop', $3)`, [held.phone, phone, `SM${randomUUID().replace(/-/g, "")}`]);
    expect((await facts(A, phone)).keywords).toEqual([expect.objectContaining({ sender: held.phone })]);
    expect(await register(held.phone, null)).toBe("registered_held_by_studio");
    expect((await facts(A, phone)).keywords).toEqual([expect.objectContaining({ sender: held.phone, stop_stands: true })]);
  });
  it("a repeat registration still reports registered_held_by_studio while a studio holds the identity; once released it succeeds", async () => {
    const held = ev(fresh());
    const s = await seedStudio("hon93-platform-held-repeat");
    studios.push(s);
    await seedSender(s, held);
    expect(await registerFull(held.phone, null)).toEqual({ result: "registered_held_by_studio", added: ["phone"] });
    expect(await registerFull(held.phone, null)).toEqual({ result: "registered_held_by_studio", added: [] });
    expect(await registerFull(null, held.msgSid)).toEqual({ result: "registered_held_by_studio", added: ["messaging_service"] });
    expect(await registerFull(null, held.msgSid)).toEqual({ result: "registered_held_by_studio", added: [] });
    expect(await registerFull(held.phone, freshMg())).toMatchObject({ result: "registered_held_by_studio" });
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
describe("owner decision, 11 Dec 2026 (decision 2b): pre-stack STOPs belong to the shared number once the operator names it", () => {
  const ROLLBACK = new Error("rollback");
  // Each case runs in one transaction that is rolled back: naming the shared number is a one-time, stack-wide act.
  const inTx = async (fn: (q: UserQuery) => Promise<void>) => {
    await expect(
      adminTx(async (q) => {
        await fn(q);
        throw ROLLBACK;
      }),
    ).rejects.toBe(ROLLBACK);
  };
  const SID = () => `SM${randomUUID().replace(/-/g, "")}`;
  const setUp = async (q: UserQuery) => {
    const shared = randomNanpTestNumber("555");
    const client = randomNanpTestNumber("555");
    const stamp = "2026-11-02T09:00:00.123Z";
    await q(`select public.register_sms_platform_number($1, null, 'ops-handle')`, [shared]);
    await q(`insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source, occurred_at) values (null, $1, 'stop', 'legacy_row_opt_out', $2)`, [client, stamp]);
    return { shared, client, stamp };
  };
  const attribute = async (q: UserQuery, phone: string) =>
    (await q(`select public.attribute_legacy_sms_stops($1, 'ops-handle') as r`, [phone])).rows[0]!.r as { result: string; rows: number };
  const keywordsOf = async (q: UserQuery, phone: string, rowStopAt: string | null = null) =>
    (await q(`select public.sms_send_permission_facts($1, $2, $3) as f`, [A.studioId, phone, rowStopAt])).rows[0]!.f as {
      keywords: Array<{ sender: string | null; stop_stands: boolean }>;
      stamp_explained: boolean;
    };
  const blocks = (f: { keywords: Array<{ sender: string | null; stop_stands: boolean }> }, sender: string) =>
    f.keywords.some((k) => (k.sender === null || k.sender === sender) && k.stop_stands);
  it("a backfilled STOP becomes a STOP on the shared number, and a START to the shared number lifts it, row stamp included", async () => {
    await inTx(async (q) => {
      const { shared, client, stamp } = await setUp(q);
      expect(blocks(await keywordsOf(q, client), shared)).toBe(true);
      expect(String((await q(`select public.record_sms_keyword($1, $2, 'start', $3) as r`, [shared, client, SID()])).rows[0]!.r)).toBe("noop");
      expect(await attribute(q, shared)).toEqual({ result: "attributed", rows: expect.any(Number) });
      expect((await keywordsOf(q, client)).keywords).toEqual([expect.objectContaining({ sender: shared, stop_stands: true })]);
      expect(String((await q(`select public.record_sms_keyword($1, $2, 'start', $3) as r`, [shared, client, SID()])).rows[0]!.r)).toBe("restored");
      const after = await keywordsOf(q, client, stamp);
      expect(blocks(after, shared)).toBe(false);
      expect(after.stamp_explained).toBe(true);
    });
  });
  it("an attributed STOP does not block a studio's own number", async () => {
    await inTx(async (q) => {
      const { shared, client } = await setUp(q);
      expect(blocks(await keywordsOf(q, client), EV_A.phone)).toBe(true);
      await attribute(q, shared);
      const f = await keywordsOf(q, client);
      expect(blocks(f, shared)).toBe(true);
      expect(blocks(f, EV_A.phone)).toBe(false);
    });
  });
  it("a STOP the backfill cannot attribute (an inbound STOP whose To was unusable) still blocks every number, and no START lifts it", async () => {
    await inTx(async (q) => {
      const { shared } = await setUp(q);
      const other = randomNanpTestNumber("555");
      expect(String((await q(`select public.record_sms_keyword(null, $1, 'stop', $2) as r`, [other, SID()])).rows[0]!.r)).toBe("recorded");
      await attribute(q, shared);
      expect((await keywordsOf(q, other)).keywords).toEqual([expect.objectContaining({ sender: null, stop_stands: true })]);
      expect(String((await q(`select public.record_sms_keyword($1, $2, 'start', $3) as r`, [shared, other, SID()])).rows[0]!.r)).toBe("noop");
      expect(blocks(await keywordsOf(q, other), EV_A.phone)).toBe(true);
    });
  });
  it("only a listed platform number no studio holds; once named, another number is refused; a repeat is idempotent", async () => {
    await inTx(async (q) => {
      const { shared } = await setUp(q);
      expect((await attribute(q, randomNanpTestNumber("555"))).result).toBe("not_a_platform_number");
      await q(`select public.register_sms_platform_number($1, null, 'ops-handle')`, [EV_A.phone]);
      expect((await attribute(q, EV_A.phone)).result).toBe("held_by_studio");
      expect((await attribute(q, "not-a-number")).result).toBe("invalid_input");
      expect((await attribute(q, shared)).result).toBe("attributed");
      expect(await attribute(q, shared)).toEqual({ result: "already_attributed", rows: 0 });
      const second = randomNanpTestNumber("555");
      await q(`select public.register_sms_platform_number($1, null, 'ops-handle')`, [second]);
      expect((await attribute(q, second)).result).toBe("attributed_to_another_number");
      expect((await q(`select public.sms_legacy_stop_sender() as s`)).rows[0]!.s).toEqual({ sender: shared });
    });
  });
  it("the ledger stays append-only: with the attribution flag on, no other column and no other kind of row can change", async () => {
    await inTx(async (q) => {
      const { client } = await setUp(q);
      const other = randomNanpTestNumber("555");
      await q(`select public.record_sms_keyword(null, $1, 'stop', $2)`, [other, SID()]);
      await q(`select set_config('hone.sms_legacy_attribution', 'on', true)`);
      await q(`savepoint s`);
      await expect(q(`update public.sms_keyword_events set occurred_at = now() where phone_e164 = $1`, [client])).rejects.toMatchObject({ code: "23514" });
      await q(`rollback to savepoint s`);
      await expect(
        q(`update public.sms_keyword_events set sender_e164 = '+15555550100', occurred_at = now() where phone_e164 = $1 and source = 'legacy_row_opt_out'`, [client]),
      ).rejects.toMatchObject({ code: "23514" });
      await q(`rollback to savepoint s`);
      await expect(q(`update public.sms_keyword_events set sender_e164 = '+15555550100' where phone_e164 = $1`, [other])).rejects.toMatchObject({ code: "23514" });
    });
  });
  it("the attribution commands are service_role only", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select public.attribute_legacy_sms_stops('+15555550100', 'x')`))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role, (q) => q(`select public.sms_legacy_stop_sender()`))).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("a practitioner withdrawal's stamp is never explained by a STOP and START to the studio's number, so it stands", async () => {
    await inTx(async (q) => {
      const client = randomNanpTestNumber("555");
      const withdrawnAt = "2026-11-03T09:00:00.456Z";
      await q(`select public.record_sms_keyword($1, $2, 'stop', $3)`, [EV_A.phone, client, SID()]);
      await q(`select public.record_sms_keyword($1, $2, 'start', $3)`, [EV_A.phone, client, SID()]);
      expect((await keywordsOf(q, client, withdrawnAt)).stamp_explained).toBe(false);
    });
  });
});
describe("owner decision, 11 Dec 2026: a STOP carries over when a studio moves from the shared number to its own", () => {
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
  let C: SeededStudio, D: SeededStudio, N: SeededStudio;
  beforeAll(async () => {
    C = await seedStudio("hon93-carry-c");
    D = await seedStudio("hon93-carry-d");
    N = await seedStudio("hon93-carry-never");
    studios.push(C, D, N);
  });
  // A text the studio sent before its own number was approved (so from the shared number); the subject row is not needed here.
  const textedBefore = async (q: UserQuery, s: SeededStudio) => {
    await q(`set local session_replication_role = replica`);
    await q(
      `insert into public.sms_outbound_messages (studio_id, purpose, waitlist_entry_id, status, provider_message_sid)
       values ($1, 'waitlist_join_acknowledgement', gen_random_uuid(), 'delivered', $2)`,
      [s.studioId, SID()],
    );
    await q(`set local session_replication_role = origin`);
  };
  const approve = async (q: UserQuery, s: SeededStudio, status = "verified") => {
    const e = ev(randomNanpTestNumber("555"));
    const id = (
      await q(
        `insert into public.studio_sms_senders
           (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
            messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
            provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
         values ($1,'twilio','active','US',$2,$2,$3,$4,$5,now(),$6,1, now(), now()) returning id`,
        [s.studioId, e.phone, e.pnSid, e.msgSid, e.claimKey, s.practitionerId],
      )
    ).rows[0]!.id as string;
    await q(
      `insert into public.studio_sms_sender_campaign_bindings
         (studio_id, sender_id, phone_number, messaging_service_sid, campaign_sid, campaign_status, context, checked_at, verified_at)
       values ($1,$2,$3,$4,$5,$6,'evidence', now(), case when $6 = 'verified' then now() end)`,
      [s.studioId, id, e.phone, e.msgSid, "QE" + "9".repeat(32), status],
    );
    return { id, phone: e.phone };
  };
  const setStatus = (q: UserQuery, senderId: string, status: string) =>
    q(
      `update public.studio_sms_sender_campaign_bindings set campaign_status = $2, verified_at = case when $2 = 'verified' then now() end where sender_id = $1`,
      [senderId, status],
    );
  const keyword = async (q: UserQuery, sender: string, phone: string, kind: "stop" | "start") =>
    String((await q(`select public.record_sms_keyword($1, $2, $3, $4) as r`, [sender, phone, kind, SID()])).rows[0]!.r);
  const blocked = async (q: UserQuery, s: SeededStudio, phone: string, sender: string) => {
    const f = (await q(`select public.sms_send_permission_facts($1, $2) as f`, [s.studioId, phone])).rows[0]!.f as {
      keywords: Array<{ sender: string | null; stop_stands: boolean }>;
    };
    return f.keywords.some((k) => (k.sender === null || k.sender === sender) && k.stop_stands);
  };
  const shared = async (q: UserQuery) => {
    const n = randomNanpTestNumber("555");
    await q(`select public.register_sms_platform_number($1, null, 'ops-handle')`, [n]);
    return n;
  };
  it("the shared fallback is refused only once the studio's own number has a keyword row; service_role only", async () => {
    await inTx(async (q) => {
      const refused = async (st: SeededStudio) =>
        (await q(`select public.studio_sms_shared_fallback_refused($1) as r`, [st.studioId])).rows[0]!.r as boolean;
      expect(await refused(D)).toBe(false);
      const own = await approve(q, D, "pending");
      expect(await refused(D)).toBe(false);
      expect(await keyword(q, own.phone, randomNanpTestNumber("555"), "stop")).toBe("recorded");
      expect(await refused(D)).toBe(true);
      expect(await refused(C)).toBe(false);
    });
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q(`select public.studio_sms_shared_fallback_refused($1)`, [C.studioId]))).rejects.toMatchObject({ code: "42501" });
    }
    expect((await asRole("service_role", (q) => q(`select public.studio_sms_shared_fallback_refused($1) as r`, [C.studioId]))).rows[0]!.r).toBe(false);
  });
  it.each([
    ["never texted before the move", false],
    ["texted before the move, with no STOP standing on the shared number", true],
  ])("once moved with nothing to carry (%s), a lapsed own number never falls back to the shared number", async (_label, texted) => {
    await inTx(async (q) => {
      const s = texted ? C : N;
      const refused = async () => (await q(`select public.studio_sms_shared_fallback_refused($1) as r`, [s.studioId])).rows[0]!.r as boolean;
      const sh = await shared(q);
      if (texted) {
        // Only this test's shared number is listed for the move, so no STOP stands on any platform number (rolled back below).
        await q(`set local session_replication_role = replica`);
        await q(`delete from public.sms_platform_numbers where phone_e164 is distinct from $1`, [sh]);
        await q(`set local session_replication_role = origin`);
        await textedBefore(q, s);
      }
      expect(await refused()).toBe(false);
      const own = await approve(q, s);
      expect((await q(`select count(*)::int as n from public.sms_keyword_events where sender_e164 = $1`, [own.phone])).rows[0]!.n).toBe(0);
      expect((await q(`select count(*)::int as n from public.sms_shared_stop_carries where sender_id = $1`, [own.id])).rows[0]!.n).toBe(1);
      await setStatus(q, own.id, "pending");
      expect((await q(`select * from public.resolve_approved_studio_sms_sender($1)`, [s.studioId])).rows).toHaveLength(0);
      expect(await refused()).toBe(true);
      const client = randomNanpTestNumber("555");
      expect(await keyword(q, sh, client, "stop")).toBe("recorded");
      expect(await refused()).toBe(true);
      await setStatus(q, own.id, "verified");
      expect((await q(`select * from public.resolve_approved_studio_sms_sender($1)`, [s.studioId])).rows).toHaveLength(1);
      expect(await blocked(q, s, client, sh)).toBe(true);
    });
  });
  it("while a pre-stack STOP has no sender, approving a studio's own number refuses and leaves no sender", async () => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const client = randomNanpTestNumber("555");
      await q(`insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source) values (null, $1, 'stop', 'legacy_row_opt_out')`, [client]);
      await q(`savepoint before_approval`);
      await expect(approve(q, C)).rejects.toMatchObject({ code: "55000", hint: "legacy_stops_unattributed" });
      await q(`rollback to savepoint before_approval`);
      expect((await q(`select count(*)::int as n from public.studio_sms_senders where studio_id = $1`, [C.studioId])).rows[0]!.n).toBe(0);
      expect((await q(`select public.attribute_legacy_sms_stops($1, 'ops-handle') as r`, [sh])).rows[0]!.r).toMatchObject({ result: "attributed", rows: 1 });
      const own = await approve(q, C);
      expect((await q(`select * from public.resolve_approved_studio_sms_sender($1)`, [C.studioId])).rows).toHaveLength(1);
      expect(await blocked(q, C, client, own.phone)).toBe(false);
      expect(await blocked(q, C, client, sh)).toBe(true);
    });
  });
  // An approval written before 0427's triggers existed (deploy-first, 0423 then 0427): the triggers are bypassed to stand in for it.
  const approvedBefore0427 = async (q: UserQuery, s: SeededStudio) => {
    await q(`set local session_replication_role = replica`);
    const own = await approve(q, s);
    await q(`set local session_replication_role = origin`);
    return own;
  };
  it("a number approved before 0427 gets the shared STOPs carried when the operator names the shared number", async () => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const client = randomNanpTestNumber("555");
      await textedBefore(q, C);
      await q(`insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source) values (null, $1, 'stop', 'legacy_row_opt_out')`, [client]);
      const own = await approvedBefore0427(q, C);
      expect((await q(`select public.attribute_legacy_sms_stops($1, 'ops-handle') as r`, [sh])).rows[0]!.r).toMatchObject({ result: "attributed", rows: 1 });
      expect(await blocked(q, C, client, sh)).toBe(true);
      expect(await blocked(q, C, client, own.phone)).toBe(true);
      expect((await q(`select count(*)::int as n from public.sms_shared_stop_carries where sender_id = $1`, [own.id])).rows[0]!.n).toBe(1);
    });
  });
  it("with no pre-stack STOP to name, a number approved before 0427 gets the shared STOPs carried when the shared number is listed", async () => {
    await inTx(async (q) => {
      const sh = randomNanpTestNumber("555");
      const client = randomNanpTestNumber("555");
      await textedBefore(q, C);
      expect(await keyword(q, sh, client, "stop")).toBe("recorded");
      const own = await approvedBefore0427(q, C);
      expect(await blocked(q, C, client, own.phone)).toBe(false);
      await q(`select public.register_sms_platform_number($1, null, 'ops-handle')`, [sh]);
      expect(await blocked(q, C, client, own.phone)).toBe(true);
    });
  });
  it("listing the shared number while a pre-stack STOP has no sender carries nothing yet and still succeeds", async () => {
    await inTx(async (q) => {
      const client = randomNanpTestNumber("555");
      await textedBefore(q, C);
      await q(`insert into public.sms_keyword_events (sender_e164, phone_e164, kind, source) values (null, $1, 'stop', 'legacy_row_opt_out')`, [client]);
      const own = await approvedBefore0427(q, C);
      const sh = await shared(q);
      expect((await q(`select count(*)::int as n from public.sms_shared_stop_carries where sender_id = $1`, [own.id])).rows[0]!.n).toBe(0);
      expect(await blocked(q, C, client, own.phone)).toBe(true);
      expect(sh).toMatch(/^\+1/);
    });
  });
  it("a STOP standing on the shared number blocks the studio's new number from the moment it is approved", async () => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const client = randomNanpTestNumber("555");
      await textedBefore(q, C);
      expect(await keyword(q, sh, client, "stop")).toBe("recorded");
      const own = await approve(q, C);
      expect(await blocked(q, C, client, own.phone)).toBe(true);
      expect(await blocked(q, C, client, sh)).toBe(true);
    });
  });
  it("a START to the new number lifts the carried STOP for that number only; a re-approval never re-blocks", async () => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const client = randomNanpTestNumber("555");
      await textedBefore(q, C);
      await keyword(q, sh, client, "stop");
      const own = await approve(q, C);
      expect(await keyword(q, own.phone, client, "start")).toBe("restored");
      expect(await blocked(q, C, client, own.phone)).toBe(false);
      expect(await blocked(q, C, client, sh)).toBe(true);
      await setStatus(q, own.id, "pending");
      await setStatus(q, own.id, "verified");
      expect(await blocked(q, C, client, own.phone)).toBe(false);
    });
  });
  const freshAppointment = async (q: UserQuery) => {
    const appointment = await q(
      `insert into public.appointments
         (studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
       values ($1,$2,$3,now()+interval '1 day',now()+interval '1 day 1 hour',60,'confirmed',$4) returning id`,
      [C.studioId, C.practitionerId, C.clientId, randomUUID().replace(/-/g, "").repeat(2)],
    );
    return appointment.rows[0]!.id as string;
  };
  it.each([
    { purpose: "appointment_reschedule", status: "claimed", carries: true },
    { purpose: "appointment_cancellation", status: "claimed", carries: true },
    { purpose: "appointment_reschedule", status: "skipped", carries: false },
    { purpose: "appointment_cancellation", status: "refused", carries: false },
  ])("0737 shared STOP after a sole $purpose with status $status and no SID", async ({ purpose, status, carries }) => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const phone = randomNanpTestNumber("555");
      const appointment = await freshAppointment(q);
      const { rows } = await q(
        `insert into public.sms_outbound_messages (studio_id, purpose, appointment_id, status, skip_reason)
         values ($1,$2,$3,$4,case when $4 = 'skipped' then 'quiet_hours' end) returning id, provider_message_sid`,
        [C.studioId, purpose, appointment, status],
      );
      expect(rows[0]!.provider_message_sid).toBeNull();
      expect((await q("select public.note_sms_send_destination($1,$2,$3) as ok", [rows[0]!.id, sh, phone])).rows[0]!.ok).toBe(true);
      expect(await keyword(q, sh, phone, "stop")).toBe("recorded");
      const own = await approve(q, C);
      expect(await blocked(q, C, phone, own.phone)).toBe(carries);
      const other = await approve(q, D);
      expect(await blocked(q, D, phone, other.phone)).toBe(false);
      if (carries) {
        const { rows: origin } = await q(
          `select k->>'standing_stops_copied_from' = $4 as original
             from jsonb_array_elements(public.sms_send_permission_facts($1,$2)->'keywords') k where k->>'sender' = $3`,
          [C.studioId, phone, own.phone, sh],
        );
        expect(origin).toEqual([{ original: true }]);
        expect(await keyword(q, own.phone, phone, "start")).toBe("restored");
        await setStatus(q, own.id, "pending");
        await setStatus(q, own.id, "verified");
        expect(await blocked(q, C, phone, own.phone)).toBe(false);
      }
      expect(await blocked(q, C, phone, sh)).toBe(true);
    });
  });
  it.each([
    { channel: "sms", kind: "reminder_24h", outcome: "pending", carries: true },
    { channel: "sms", kind: "reminder_2h", outcome: "unknown", carries: true },
    { channel: "sms", kind: "reminder_24h", outcome: "accepted", carries: true },
    { channel: "sms", kind: "reminder_2h", outcome: "released", carries: false },
    { channel: "sms", kind: "reminder_24h", outcome: "prepared", carries: false },
    { channel: "email", kind: "reminder_24h", outcome: "accepted", carries: false },
  ])("0737 after a move with only a $channel $kind $outcome on the prior start", async ({ channel, kind, outcome, carries }) => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const phone = randomNanpTestNumber("555");
      const email = "prior-start@harness.invalid";
      await q(`update public.studios set timezone='UTC', practitioner_capacity_enabled=false,
               send_24h_sms_reminders=true, send_2h_sms_reminders=true, send_24h_reminders=true where id=$1`, [C.studioId]);
      await q("update public.clients set phone=$1,email=$2 where id=$3", [phone, email, C.clientId]);
      await q("update public.clients set sms_consent_at=now(),sms_consent_source='public_booking' where id=$1", [C.clientId]);
      if (channel === "sms") {
        expect((await q(`select public.record_sms_consent($1,$2,$3,array['appointment_reminders']::public.sms_consent_purpose[],
          'Synthetic booking permission for reminders','appointment_sms_consent_v2') as n`,
        [C.studioId,C.clientId,phone])).rows).toEqual([{ n: 1 }]);
      }
      const appointment = await freshAppointment(q);
      const claim = (await q(
        `select result, generation, claim_token::text, starts_at::text from public.claim_appointment_reminder_v2(
           $1,$2,$3,now()+interval '23 hours',now()+interval '25 hours')`,
        [appointment, channel, kind],
      )).rows[0]!;
      expect(claim.result).toBe("claimed");
      const key = [appointment, channel, kind, claim.generation, claim.claim_token, claim.starts_at];
      if (outcome !== "prepared") {
        const senderDigest = "encode(sha256(convert_to($1::uuid::text||chr(10)||$10::text,'UTF8')),'hex')";
        const dispatch = async (prefix: "" | "listed:") => {
          const sms = channel === "sms" ? `,'${prefix}' || ${senderDigest},${senderDigest},null,null` : "";
          const dispatched = await q(
            `select public.begin_appointment_reminder_handoff($1,$2,$3,$4,$5,$6,$7,$8,
               encode(sha256(convert_to($1::uuid::text||chr(10)||$9::text,'UTF8')),'hex'),'UTC',false${sms}) as ok`,
            [...key, C.studioId, C.clientId, ...(channel === "sms" ? [phone, sh] : [email])],
          );
          return dispatched.rows[0]!.ok;
        };
        // A shared sender is not an approved dedicated sender, even with an identical number.
        if (channel === "sms") expect(await dispatch("")).toBe(false);
        expect(await dispatch(channel === "sms" ? "listed:" : "")).toBe(true);
        if (outcome !== "pending") {
          const saved = await q("select public.record_appointment_reminder_v2($1,$2,$3,$4,$5,$6,$7,$8,true) as result",
            [...key, outcome === "accepted", outcome === "unknown"]);
          expect(saved.rows[0]!.result).toBe("recorded");
        }
      }
      const moved = await q(
        `select result from public.move_or_reassign_appointment($1,$2,$3,null,now()+interval '1 day',
           now()+interval '1 day 1 hour',now()+interval '2 days',true)`,
        [appointment, C.studioId, C.practitionerId],
      );
      expect(moved.rows[0]!.result).toBe("moved");
      const history = await q(
        `select d.state, d.starts_at <> a.starts_at as prior,
                greatest(a.sms_confirmation_send_attempts,a.sms_reminder_2h_send_attempts,a.sms_reminder_24h_send_attempts) as attempts,
                exists (select 1 from public.sms_outbound_messages m where m.studio_id=a.studio_id) as ledger
           from public.appointments a join public.appointment_reminder_deliveries d on d.appointment_id=a.id where a.id=$1`,
        [appointment],
      );
      expect(history.rows).toEqual([{ state: outcome, prior: true, attempts: 0, ledger: false }]);
      expect(await keyword(q, sh, phone, "stop")).toBe("recorded");
      const number = ev("+18445550196");
      await seedSender(C, number, q);
      const register = (status: string) => q(
        `insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status)
           values ($1,$2,$3,'toll_free_verification',$4)
           on conflict (sender_id, phone_number, kind) do update set status=excluded.status`,
        [C.studioId, senderIds.get(C.studioId), number.phone, status],
      );
      await register("pending");
      expect(await blocked(q, C, phone, number.phone)).toBe(false);
      await register("approved");
      expect(await blocked(q, C, phone, number.phone)).toBe(carries);
      expect(await blocked(q, C, phone, sh)).toBe(true);
      const other = await approve(q, D);
      expect(await blocked(q, D, phone, other.phone)).toBe(false);
    });
  });
  it.each([
    { state: "legacy_pending", attempts: 1, carries: true },
    { state: "legacy_hold", attempts: 1, carries: true },
    { state: "legacy_unbounded", attempts: 1, carries: true },
    { state: "legacy_hold", attempts: 0, carries: false },
  ])("0737 a prior $state with $attempts SMS attempts", async ({ state, attempts, carries }) => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const phone = randomNanpTestNumber("555");
      const appointment = await freshAppointment(q);
      await q(
        `insert into public.appointment_reminder_deliveries
           (appointment_id,studio_id,channel,kind,starts_at,generation,attempts,state)
         values ($1,$2,'sms','reminder_2h',now()+interval '2 hours',0,$3,$4)`,
        [appointment, C.studioId, attempts, state],
      );
      expect(await keyword(q, sh, phone, "stop")).toBe("recorded");
      const own = await approve(q, C);
      expect(await blocked(q, C, phone, own.phone)).toBe(carries);
    });
  });
  it("0737 leaves existing 0458 markers intact through adoption, rollback and reapproval", async () => {
    const inner = (path: string) => readFileSync(path, "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
    const up = inner("supabase/migrations/0737_shared_stop_history.sql");
    const down = inner("supabase/rollbacks/0737_shared_stop_history.down.sql");
    await inTx(async (q) => {
      await q(down);
      const sh = await shared(q);
      const phone = randomNanpTestNumber("555");
      const appointment = await freshAppointment(q);
      await q(`insert into public.sms_outbound_messages (studio_id,purpose,appointment_id)
               values ($1,'appointment_cancellation',$2)`, [C.studioId, appointment]);
      expect(await keyword(q, sh, phone, "stop")).toBe("recorded");
      const own = await approve(q, C);
      const marker = async () => (await q(
        "select created_at::text from public.sms_shared_stop_carries where sender_id=$1 and sender_e164=$2",
        [own.id, own.phone],
      )).rows;
      const before = await marker();
      expect(before).toHaveLength(1);
      expect(await blocked(q, C, phone, own.phone)).toBe(false);
      for (const migration of [up, down, up]) {
        await q(migration);
        await setStatus(q, own.id, "pending");
        await setStatus(q, own.id, "verified");
        expect(await marker()).toEqual(before);
        expect(await blocked(q, C, phone, own.phone)).toBe(false);
        expect(await blocked(q, C, phone, sh)).toBe(true);
      }
    });
  });
  it("carries the STOP when appointment SMS was claimed but no delivery row was saved", async () => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const client = randomNanpTestNumber("555");
      const apptId = (await q(
        `insert into public.appointments
           (studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
         values ($1,$2,$3,now() + interval '1 day',now() + interval '1 day 1 hour',60,'confirmed',$4) returning id`,
        [C.studioId, C.practitionerId, C.clientId, randomUUID().replace(/-/g, "").repeat(2)],
      )).rows[0]!.id;
      expect((await q(`select public.claim_sms_send($1, 'confirmation') as claimed`, [apptId])).rows[0]!.claimed).toBe(true);
      expect((await q(`select count(*)::int as n from public.sms_outbound_messages where studio_id = $1`, [C.studioId])).rows[0]!.n).toBe(0);
      await keyword(q, sh, client, "stop");
      const own = await approve(q, C);
      expect(await blocked(q, C, client, own.phone)).toBe(true);
    });
  });
  it.each([
    ["waitlist_join_acknowledgement", "unknown", true],
    ["waitlist_invitation", "unknown", true],
    ["waitlist_invitation", "refused", false],
  ])("carries a shared STOP after %s with delivery status %s only if the message might have reached Twilio", async (purpose, status, carries) => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const client = randomNanpTestNumber("555");
      await q(`set local session_replication_role = replica`);
      await q(
        `insert into public.sms_outbound_messages (studio_id, purpose, waitlist_entry_id, waitlist_invitation_id, status)
         values ($1, $2, case when $2 = 'waitlist_join_acknowledgement' then gen_random_uuid() end,
                        case when $2 = 'waitlist_invitation' then gen_random_uuid() end, $3)`,
        [C.studioId, purpose, status],
      );
      await q(`set local session_replication_role = origin`);
      expect(await keyword(q, sh, client, "stop")).toBe("recorded");
      const own = await approve(q, C);
      expect(await blocked(q, C, client, own.phone)).toBe(carries);
      expect(await blocked(q, C, client, sh)).toBe(true);
    });
  });
  it("preserves a shared STOP when the studio switches numbers before a waitlist claim settles", async () => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const client = randomNanpTestNumber("555");
      await q(`select set_config('hone.admission_mode_studio_id', $1, true)`, [C.studioId]);
      await q(
        `update public.studios set new_client_admission_mode = 'waitlist',
           new_client_admission_mode_set_at = now(), send_waitlist_invitation_sms = true where id = $1`,
        [C.studioId],
      );
      const signup = (await q(
        `select * from public.join_new_client_waitlist_with_phone_and_sms_answer($1, 'Waitlist client', $2, $3, false, true)`,
        [C.studioId, `switch-${randomUUID()}@example.com`, client],
      )).rows[0]!;
      expect(signup.entry_id).toBeTruthy();
      const claim = (await q(`select * from public.claim_waitlist_join_ack_sms($1, $2)`, [C.studioId, signup.entry_id])).rows[0]!;
      expect(claim.result).toBe("claimed");
      expect((await q(`select status, provider_message_sid from public.sms_outbound_messages where id = $1`, [claim.message_id])).rows[0]).toEqual({
        status: "claimed", provider_message_sid: null,
      });

      expect(await keyword(q, sh, client, "stop")).toBe("recorded");
      const own = await approve(q, C);
      expect(await blocked(q, C, client, own.phone)).toBe(true);
      expect(await blocked(q, C, client, sh)).toBe(true);
    });
  });
  it("the carry runs once, at the move; a shared-number STOP after the move is not copied on the next binding refresh", async () => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const before = randomNanpTestNumber("555");
      const after = randomNanpTestNumber("555");
      await textedBefore(q, C);
      await keyword(q, sh, before, "stop");
      const own = await approve(q, C);
      expect(await blocked(q, C, before, own.phone)).toBe(true);
      expect(await keyword(q, sh, after, "stop")).toBe("recorded");
      await q(`update public.studio_sms_sender_campaign_bindings set campaign_status = 'verified' where sender_id = $1`, [own.id]);
      await setStatus(q, own.id, "pending");
      await setStatus(q, own.id, "verified");
      expect(await blocked(q, C, after, own.phone)).toBe(false);
      expect(await blocked(q, C, after, sh)).toBe(true);
      expect(await blocked(q, C, before, own.phone)).toBe(true);
      expect((await q(`select count(*)::int as n from public.sms_shared_stop_carries where sender_id = $1`, [own.id])).rows[0]!.n).toBe(1);
    });
  });
  it("a STOP the client lifted on the shared number before the move does not carry", async () => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const client = randomNanpTestNumber("555");
      await textedBefore(q, C);
      await keyword(q, sh, client, "stop");
      expect(await keyword(q, sh, client, "start")).toBe("restored");
      const own = await approve(q, C);
      expect(await blocked(q, C, client, own.phone)).toBe(false);
    });
  });
  it("cross-studio: studio C's move never touches studio D's number, and a studio that never texted carries nothing", async () => {
    await inTx(async (q) => {
      const sh = await shared(q);
      const client = randomNanpTestNumber("555");
      await textedBefore(q, C);
      await textedBefore(q, D);
      const ownD = await approve(q, D);
      await keyword(q, sh, client, "stop");
      const ownC = await approve(q, C);
      expect(await blocked(q, C, client, ownC.phone)).toBe(true);
      expect(await blocked(q, D, client, ownD.phone)).toBe(false);
      const ownN = await approve(q, N);
      expect(await blocked(q, N, client, ownN.phone)).toBe(false);
    });
  });
  it("an approval whose carry cannot be written fails, so the studio has no sender and sends nothing (fail closed)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const held = new Promise<void>((r) => (locked = r));
    const holder = adminTx(async (q) => {
      await q(`lock table public.sms_keyword_events in share mode`);
      locked();
      await gate;
    });
    await held;
    try {
      await inTx(async (q) => {
        await textedBefore(q, C);
        await q(`set local lock_timeout = '200ms'`);
        await expect(approve(q, C)).rejects.toMatchObject({ code: "55P03" });
      });
    } finally {
      release();
      await holder;
    }
    expect(await resolve(C)).toEqual([]);
  });
});
