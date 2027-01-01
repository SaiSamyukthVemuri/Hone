import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { restAs } from "./helpers/rest-as";
import { adminQuery, adminTx, closePool, seedHistoricalAppointmentAudit, seedStudio, type SeededStudio } from "./helpers/harness";

const m = vi.hoisted(() => ({ session: vi.fn(), admin: null as unknown, user: () => null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.session }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => m.admin }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => m.user() }));
if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
m.admin = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const { loadAppointmentRepairStateAction, revertAppointmentOutcomeAction } = await import("@/app/(app)/calendar/appointment-repair-actions");
const { loadManualFeeExecuteHold } = await import("@/lib/billing/manual-fee-studio-setting");

const REASON = "Marked by mistake, the client is coming";
const OUTCOMES = [
  { status: "cancelled", fee: "late_cancellation_fee", audit: "cancelled" },
  { status: "no_show", fee: "no_show_fee", audit: "marked_no_show" },
] as const;
type Outcome = (typeof OUTCOMES)[number];

let s: SeededStudio;
let day = 0;
beforeAll(async () => {
  s = await seedStudio("undo-after-fee");
  await adminQuery(
    `update public.studios set no_show_fee_enabled = true, no_show_fee_mode = 'fixed', no_show_fee_cents = 5000 where id = $1`,
    [s.studioId],
  );
});
beforeEach(() => {
  m.user = () => restAs(s.userId);
  m.session.mockResolvedValue({
    practitioner: { id: s.practitionerId, user_id: s.userId, role: "owner", studio_id: s.studioId },
    studio: { id: s.studioId },
  });
});
afterAll(closePool);

async function visit(o: Outcome): Promise<string> {
  const id = randomUUID();
  const start = new Date(Date.UTC(2031, 0, 1 + day++, 15)).toISOString();
  await adminQuery(
    `insert into public.appointments (id, studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status)
     values ($1,$2,$3,$4,$5::timestamptz,$5::timestamptz + interval '1 hour',60,$6)`,
    [id, s.studioId, s.practitionerId, s.clientId, start, o.status],
  );
  await seedHistoricalAppointmentAudit({
    appointmentId: id, actorType: "practitioner", actorId: s.practitionerId, action: o.audit, createdAtSql: "now() - interval '1 hour'",
  });
  return id;
}

const FEE_SQL = `insert into public.payment_charge_attempts
  (id, studio_id, client_id, appointment_id, charge_reason, created_by_practitioner_id, amount_cents, calc_mode, status, stripe_livemode,
   stripe_payment_intent_id, stripe_charge_id, charged_at, created_at)
  values ($1,$2,$3,$4,$5,$6,5000,'fixed',$7,false,$8,$9,$10,now() - make_interval(hours => $11))`;
const feeArgs = (id: string, appt: string, o: Outcome, status: string, ageHours = 0) => {
  const sent = status === "pending_stripe" || status === "succeeded" || status === "failed";
  const paid = status === "succeeded";
  return [id, s.studioId, s.clientId, appt, o.fee, s.practitionerId, status,
    sent ? `pi_synthetic_${id}` : null, paid ? `ch_synthetic_${id}` : null, paid ? new Date().toISOString() : null, ageHours];
};
async function fee(appt: string, o: Outcome, status: string, ageHours = 0): Promise<string> {
  const id = randomUUID();
  await adminQuery(FEE_SQL, feeArgs(id, appt, o, status, ageHours));
  return id;
}
const refund = (id: string, status: string, cents: number) =>
  adminQuery(
    `update public.payment_charge_attempts set refund_status = $2, refund_amount_cents = $3, stripe_refund_id = 're_synthetic_' || $4::text where id = $1`,
    [id, status, cents, id.replace(/-/g, "")],
  );
const UNDO = `select public.revert_appointment_outcome($1,$2,$3,$4,$5) code`;
const undoArgs = (appt: string, o: Outcome) => [appt, s.studioId, s.userId, o.status, REASON];
const undo = async (appt: string, o: Outcome) => (await adminQuery(UNDO, undoArgs(appt, o))).rows[0].code as string;
const state = async (appt: string) =>
  (await adminQuery(
    `select to_jsonb(a.*) visit, (select count(*)::int from public.appointment_audit x where x.appointment_id = a.id) audits
       from public.appointments a where a.id = $1`,
    [appt],
  )).rows[0];
const status = async (appt: string) => (await state(appt)).visit.status as string;
const untilBlocked = (pid: number) =>
  expect.poll(async () => (await adminQuery(`select wait_event_type w from pg_stat_activity where pid = $1`, [pid])).rows[0]?.w, { timeout: 10_000 }).toBe("Lock");

describe.each(OUTCOMES)("undoing a $status visit with its $fee", (o) => {
  it.each(["ready", "pending_stripe", "succeeded"])("is refused and changes nothing while the fee is %s", async (feeStatus) => {
    const appt = await visit(o);
    await fee(appt, o, feeStatus);
    const before = await state(appt);
    expect(await undo(appt, o)).toBe("blocked_manual_fee");
    expect(await state(appt)).toEqual(before);
  });

  it.each(["cancelled", "failed"])("is allowed after the fee attempt %s", async (feeStatus) => {
    const appt = await visit(o);
    await fee(appt, o, feeStatus);
    expect(await undo(appt, o)).toBe("ok");
    expect(await status(appt)).toBe("confirmed");
  });

  it("is allowed once the whole fee is refunded", async () => {
    const appt = await visit(o);
    await refund(await fee(appt, o, "succeeded"), "succeeded", 5000);
    expect(await undo(appt, o)).toBe("ok");
  });

  it.each([["part of it is refunded", "succeeded", 2000], ["the refund is still on its way", "pending_stripe", 5000], ["the refund failed", "failed", 5000]] as const)(
    "is refused when %s",
    async (_name, refundStatus, cents) => {
      const appt = await visit(o);
      await refund(await fee(appt, o, "succeeded"), refundStatus, cents);
      expect(await undo(appt, o)).toBe("blocked_manual_fee");
      expect(await status(appt)).toBe(o.status);
    },
  );

  it("is allowed when only another visit of the client has a fee", async () => {
    await fee(await visit(o), o, "succeeded");
    expect(await undo(await visit(o), o)).toBe("ok");
  });

  it("is not offered on the page, and the action gives the reason", async () => {
    const appt = await visit(o);
    await fee(appt, o, "succeeded");
    const shown = await loadAppointmentRepairStateAction(appt);
    expect(shown).toMatchObject({ repairable: false, reason: expect.stringMatching(/fee/i) });
    const pressed = await revertAppointmentOutcomeAction({ appointmentId: appt, expectedStatus: o.status, reason: REASON });
    expect(pressed).toEqual({ ok: false, error: (shown as { reason: string }).reason });
    expect(await status(appt)).toBe(o.status);
  });

  it("is offered again when the prepared fee expired after 24 hours without being sent", async () => {
    const appt = await visit(o);
    const id = await fee(appt, o, "ready", 25);
    expect(await undo(appt, o)).toBe("blocked_manual_fee");
    expect(await loadAppointmentRepairStateAction(appt)).toEqual({ repairable: true });
    expect((await adminQuery(`select status from public.payment_charge_attempts where id = $1`, [id])).rows[0].status).toBe("cancelled");
    expect(await undo(appt, o)).toBe("ok");
  });
});

describe("an undo and a fee at the same moment", () => {
  const noShow = OUTCOMES[1];

  it.each(OUTCOMES)("fee first ($fee): the undo waits for it and is then refused", async (o) => {
    const appt = await visit(o);
    let waiting!: Promise<string>;
    await adminTx(async (feeTx) => {
      await feeTx(FEE_SQL, feeArgs(randomUUID(), appt, o, "ready"));
      let pid = 0;
      waiting = adminTx(async (q) => {
        pid = (await q(`select pg_backend_pid() pid`)).rows[0].pid;
        return (await q(UNDO, undoArgs(appt, o))).rows[0].code as string;
      });
      await expect.poll(() => pid).toBeGreaterThan(0);
      await untilBlocked(pid);
    });
    expect(await waiting).toBe("blocked_manual_fee");
    expect(await status(appt)).toBe(o.status);
  });

  it("charge first: the undo sees the fee being charged and is refused", async () => {
    const appt = await visit(noShow);
    const id = await fee(appt, noShow, "ready");
    await adminTx(async (charge) => {
      const claimed = await charge(`select result from public.claim_session_payment_charge_attempt($1,$2,$3)`, [id, s.practitionerId, `hone:no_show_fee:${id}:v1`]);
      expect(claimed.rows[0].result).toBe("claimed");
      expect(await undo(appt, noShow)).toBe("blocked_manual_fee");
    });
    expect(await undo(appt, noShow)).toBe("blocked_manual_fee");
  });

  it("undo first: a fee prepared behind it waits, and can no longer be charged", async () => {
    const appt = await visit(noShow);
    const id = randomUUID();
    let waiting!: Promise<void>;
    await adminTx(async (undoTx) => {
      expect((await undoTx(UNDO, undoArgs(appt, noShow))).rows[0].code).toBe("ok");
      let pid = 0;
      waiting = adminTx(async (q) => {
        pid = (await q(`select pg_backend_pid() pid`)).rows[0].pid;
        await q(FEE_SQL, feeArgs(id, appt, noShow, "ready"));
      });
      await expect.poll(() => pid).toBeGreaterThan(0);
      await untilBlocked(pid);
    });
    await waiting;
    expect(await status(appt)).toBe("confirmed");
    const attempt = { id, studio_id: s.studioId, charge_reason: "no_show_fee", amount_cents: 5000 };
    expect(await loadManualFeeExecuteHold(m.admin, attempt)).toMatch(/no longer marked as a no-show/);
  });

  it("control: the same fee on a visit that is still a no-show may be charged", async () => {
    const appt = await visit(noShow);
    const id = await fee(appt, noShow, "ready");
    expect(await loadManualFeeExecuteHold(m.admin, { id, studio_id: s.studioId, charge_reason: "no_show_fee", amount_cents: 5000 })).toBeNull();
  });
});

describe("0749 leaves the function's rights alone", () => {
  it("service role only", async () => {
    const r = await adminQuery(
      `select r, has_function_privilege(r, 'public.appointment_has_blocking_dependents(uuid,uuid)', 'execute') x
         from unnest(array['public','anon','authenticated','service_role']) r`,
    );
    expect(Object.fromEntries(r.rows.map((row) => [row.r, row.x]))).toEqual({ public: false, anon: false, authenticated: false, service_role: true });
  });
});
