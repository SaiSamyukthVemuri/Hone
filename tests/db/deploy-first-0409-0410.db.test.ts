import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkAppointmentSmsPermission, readSmsPermissionFacts, recordSmsConsent, recordSmsKeyword } from "@/lib/sms/consent-ledger-store";
import { adminQuery, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { baseAppMaySend, baseAppStop, functionSql, inRolledBackTx, newAppStop, rpcOver, seedPhoneClient, sid } from "./helpers/deploy-first";

// #2421 requires all 25 migrations before the application. Exercise the original #1941 mixed
// states to cover interruptions and application rollback, with the old row-based app as control.
// These compatibility cases never authorize deploying ahead of the migrations.

const A = "+16045550100";
const B = "+16045550199";
const WORDING = "Text me appointment confirmations and reminders from Hone on behalf of the studio.";
const VERSION = "appointment_sms_consent_v2";
const BOTH = ["appointment_confirmations", "appointment_reminders"] as const;

// Every state is built inside a rolled-back transaction from the full chain; on a chain without 0410 (main's, before the apply) the real
// PostgREST answers are proven by tests/db/sms-stack-not-applied.db.test.ts instead.
const chainHas0410 = Boolean((await adminQuery("select to_regclass('public.sms_keyword_events') is not null as a")).rows[0]?.a);

let S: SeededStudio;
beforeAll(async () => {
  S = await seedStudio("deploy-first-0409-0410");
});
afterAll(async () => {
  await closePool();
});

const newAppVerdict = (q: UserQuery, c: { id: string; e164: string; consentAt: string | null }, sender: string, rowStopAt: string | null) =>
  checkAppointmentSmsPermission(rpcOver(q) as never, { studioId: S.studioId, clientId: c.id, phone: c.e164, smsType: "reminder_24h", sender, rowConsentAt: c.consentAt, rowStopAt });
const rowStop = async (q: UserQuery, id: string) =>
  ((await q(`select sms_opted_out_at from public.clients where id = $1`, [id])).rows[0]!.sms_opted_out_at as Date | null)?.toISOString() ?? null;
// The booking form's write. The source is spread in because #1997's writer takes it; #1941's ignores it.
const BOOKING = { source: "public_booking" as const };
const newAppBooks = (q: UserQuery, c: { id: string; e164: string }) =>
  recordSmsConsent(rpcOver(q) as never, { studioId: S.studioId, clientId: c.id, agreedPhone: c.e164, purposes: BOTH, wordingText: WORDING, wordingVersion: VERSION, ...BOOKING });

// The objects 0409 and 0410 create that the application calls. Dropping them inside the test transaction is the chain before the apply.
async function dropFunctions(q: UserQuery, names: string[]) {
  await q(
    `do $$ declare f regprocedure; begin
       for f in select p.oid::regprocedure from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = any($1::text[]) loop
         execute 'drop function ' || f;
       end loop; end $$`.replace("$1::text[]", `array[${names.map((n) => `'${n}'`).join(", ")}]`),
  );
}
const drop0410 = (q: UserQuery) => dropFunctions(q, ["sms_send_permission_facts", "record_sms_keyword", "sms_stop_event_state", "record_sms_provider_stop", "record_sms_stop_holds"]);
const drop0409 = (q: UserQuery) => dropFunctions(q, ["record_sms_consent"]);

describe.runIf(chainHas0410)("old_app_new_schema: main's application on a chain with 0409 and 0410 applied", () => {
  it("claim_waitlist_invitation_sms keeps 0207's arguments and result columns, and main's call shape gets a refusal main knows", async () => {
    await inRolledBackTx(async (q) => {
      const shape = async () =>
        (await q(`select pg_get_function_identity_arguments(p.oid) as args, pg_get_function_result(p.oid) as result
                    from pg_proc p where p.oid = 'public.claim_waitlist_invitation_sms'::regproc`)).rows[0];
      const live = await shape();
      await q(functionSql("0207_sms_invitation_claim_serialized.sql", "claim_waitlist_invitation_sms"));
      expect(live).toEqual(await shape());
      await q(functionSql("0410_sms_stop_start_ledger.sql", "claim_waitlist_invitation_sms"));
      const rows = (await q(`select * from public.claim_waitlist_invitation_sms(p_studio_id => $1, p_invitation_id => $2)`, [S.studioId, S.studioId])).rows;
      expect(rows).toHaveLength(1);
      // main's lib/sms/delivery-ledger.ts CLAIM_REFUSALS
      expect(["already_claimed", "not_found", "not_live", "studio_disabled", "invalid_input"]).toContain(rows[0].result);
    });
  });

  it("no trigger on clients or waitlist entries touches the new ledgers, so main's row writes behave as before", async () => {
    const { rows } = await inRolledBackTxRows(async (q) =>
      (await q(`select c.relname, t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
                 where c.relname in ('clients', 'new_client_waitlist_entries') and not t.tgisinternal
                   and (p.prosrc ilike '%sms_consent_events%' or p.prosrc ilike '%sms_keyword_events%')`)).rows,
    );
    expect(rows).toEqual([]);
  });

  it("main's STOP stamps the row and main then refuses; main's booking consent row lets main send, as today", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId);
      expect(await baseAppMaySend(q, c.id)).toBe(true);
      await baseAppStop(q, c.e164, new Date().toISOString());
      expect(await baseAppMaySend(q, c.id)).toBe(false);
      const none = await seedPhoneClient(q, S.studioId, { consentAt: null });
      expect(await baseAppMaySend(q, none.id)).toBe(false);
    });
  });
});

describe.runIf(chainHas0410)("new_app_old_schema: this branch deployed before 0409 and 0410 are applied", () => {
  it("neither applied: the reads report not applied, the row never grants consent, and a row STOP still refuses", async () => {
    await inRolledBackTx(async (q) => {
      await drop0410(q);
      await drop0409(q);
      const c = await seedPhoneClient(q, S.studioId);
      expect(await readSmsPermissionFacts(rpcOver(q) as never, S.studioId, c.e164)).toEqual({ ok: false, notApplied: true });
      expect(await newAppVerdict(q, c, A, null)).toEqual({ ok: false, reason: "permission_read_failed" });
      expect(await recordSmsKeyword(rpcOver(q) as never, { sender: A, phone: c.e164, kind: "stop", messageSid: sid() })).toBe("not_applied");
      await baseAppStop(q, c.e164, new Date().toISOString());
      expect(await newAppVerdict(q, c, A, await rowStop(q, c.id))).toEqual({ ok: false, reason: "stopped" });
      const booked = await seedPhoneClient(q, S.studioId);
      expect(await newAppBooks(q, booked)).toMatchObject({ ok: false, notApplied: true });
    });
  });
});

describe.runIf(chainHas0410)("partial_rollout: 0409 applied and 0410 not, and both applications live at once on the applied chain", () => {
  it("0409 alone: the booking consent is recorded; the send read still reports not applied and the row rule decides", async () => {
    await inRolledBackTx(async (q) => {
      await drop0410(q);
      const c = await seedPhoneClient(q, S.studioId);
      expect(await newAppBooks(q, c)).toEqual({ ok: true, rows: 2 });
      expect(await newAppVerdict(q, c, A, null)).toEqual({ ok: false, reason: "permission_read_failed" });
      await baseAppStop(q, c.e164, new Date().toISOString());
      expect(await newAppVerdict(q, c, A, await rowStop(q, c.id))).toEqual({ ok: false, reason: "stopped" });
    });
  });

  it("a STOP taken by main (row only, no ledger row) blocks the new app from every sender", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId);
      expect(await newAppBooks(q, c)).toEqual({ ok: true, rows: 2 });
      expect(await newAppVerdict(q, c, A, null)).toEqual({ ok: true });
      await baseAppStop(q, c.e164, new Date().toISOString());
      for (const sender of [A, B]) expect(await newAppVerdict(q, c, sender, await rowStop(q, c.id)), sender).toEqual({ ok: false, reason: "stopped" });
    });
  });

  it("a STOP taken by the new app stamps the row too, so main refuses as well", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId);
      expect(await newAppBooks(q, c)).toEqual({ ok: true, rows: 2 });
      expect(await newAppStop(q, A, c.e164, sid())).toBe("recorded");
      expect(await baseAppMaySend(q, c.id)).toBe(false);
      expect(await newAppVerdict(q, c, A, await rowStop(q, c.id))).toEqual({ ok: false, reason: "stopped" });
    });
  });

  it("consent: a booking taken by main after the apply (row only) is not sendable by the new app; one taken by the new app is by both", async () => {
    await inRolledBackTx(async (q) => {
      const byBase = await seedPhoneClient(q, S.studioId);
      expect(await baseAppMaySend(q, byBase.id)).toBe(true);
      expect(await newAppVerdict(q, byBase, A, null)).toEqual({ ok: false, reason: "needs_fresh_consent" });
      const byNew = await seedPhoneClient(q, S.studioId);
      expect(await newAppBooks(q, byNew)).toEqual({ ok: true, rows: 2 });
      expect(await baseAppMaySend(q, byNew.id)).toBe(true);
      expect(await newAppVerdict(q, byNew, A, null)).toEqual({ ok: true });
      const none = await seedPhoneClient(q, S.studioId, { consentAt: null });
      expect(await baseAppMaySend(q, none.id)).toBe(false);
      expect((await newAppVerdict(q, none, A, null)).ok).toBe(false);
    });
  });
});

describe.runIf(chainHas0410)("app_rollback_after_apply: main redeployed over the applied chain, then this branch again", () => {
  it("what the new app wrote keeps main safe: its STOP is on the row, and a later START leaves the row stopped (main stays refused)", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId);
      expect(await newAppBooks(q, c)).toEqual({ ok: true, rows: 2 });
      expect(await newAppStop(q, A, c.e164, sid())).toBe("recorded");
      expect(await recordSmsKeyword(rpcOver(q) as never, { sender: A, phone: c.e164, kind: "start", messageSid: sid() })).toBe("restored");
      expect(await newAppVerdict(q, c, A, await rowStop(q, c.id))).toEqual({ ok: true });
      expect(await baseAppMaySend(q, c.id)).toBe(false);
    });
  });

  it("a STOP main takes during the rollback blocks every sender once the new app is back; its bookings need a fresh opt-in", async () => {
    await inRolledBackTx(async (q) => {
      const c = await seedPhoneClient(q, S.studioId);
      expect(await newAppBooks(q, c)).toEqual({ ok: true, rows: 2 });
      await baseAppStop(q, c.e164, new Date().toISOString());
      expect(await recordSmsKeyword(rpcOver(q) as never, { sender: A, phone: c.e164, kind: "start", messageSid: sid() })).not.toBe("restored");
      for (const sender of [A, B]) expect(await newAppVerdict(q, c, sender, await rowStop(q, c.id)), sender).toEqual({ ok: false, reason: "stopped" });
      const bookedInWindow = await seedPhoneClient(q, S.studioId);
      expect(await newAppVerdict(q, bookedInWindow, A, null)).toEqual({ ok: false, reason: "needs_fresh_consent" });
    });
  });
});

async function inRolledBackTxRows<T>(fn: (q: UserQuery) => Promise<T>): Promise<{ rows: T }> {
  let out: T | undefined;
  await inRolledBackTx(async (q) => {
    out = await fn(q);
  });
  return { rows: out as T };
}
