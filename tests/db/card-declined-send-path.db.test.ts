import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

vi.mock("server-only", () => ({}));

const { notifyClientOfCardDecline, CARD_DECLINED_TEMPLATE_KEY } = await import("@/lib/billing/card-declined-email");

afterAll(async () => {
  await closePool();
});

// The send path runs its real reads and claim commands against this database: a column the code names that no
// migration adds fails here, where the unit test's fake admin client would accept it.
type Filter = [string, unknown];
const IDENT = /^[a-z_][a-z0-9_]*$/;
function pgAdmin() {
  return {
    from(table: string) {
      if (!IDENT.test(table)) throw new Error(`bad table ${table}`);
      let columns = "*";
      const filters: Filter[] = [];
      const q = {
        select(c: string) {
          columns = c.split(",").map((x) => x.trim()).map((x) => {
            if (!IDENT.test(x)) throw new Error(`bad column ${x}`);
            return x;
          }).join(", ");
          return q;
        },
        eq(c: string, v: unknown) {
          if (!IDENT.test(c)) throw new Error(`bad column ${c}`);
          filters.push([c, v]);
          return q;
        },
        async maybeSingle() {
          const where = filters.map(([c], i) => `${c} = $${i + 1}`).join(" and ");
          try {
            const r = await adminQuery(`select ${columns} from public.${table} where ${where} limit 1`, filters.map(([, v]) => v));
            return { data: r.rows[0] ?? null, error: null };
          } catch (e) {
            const err = e as { code?: string; message?: string };
            return { data: null, error: { code: err.code, message: err.message } };
          }
        },
      };
      return q;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      if (!IDENT.test(name)) throw new Error(`bad function ${name}`);
      const keys = Object.keys(args);
      for (const k of keys) if (!IDENT.test(k)) throw new Error(`bad arg ${k}`);
      try {
        const r = await adminQuery(
          `select public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`,
          keys.map((k) => args[k]),
        );
        return { data: r.rows[0].r, error: null };
      } catch (e) {
        return { data: null, error: e };
      }
    },
  };
}

async function seedDeclinedFee(s: SeededStudio, switchOn: boolean) {
  const appointmentId = randomUUID();
  const attemptId = randomUUID();
  await adminQuery(`update public.studios set send_card_declined_email = $2, slug = $3 where id = $1`,
    [s.studioId, switchOn, `cd-${s.studioId.slice(0, 8)}`]);
  await adminQuery(`update public.clients set email = $2, preferred_name = 'Bo' where id = $1`,
    [s.clientId, `cd-${s.clientId.slice(0, 8)}@harness.local`]);
  await adminQuery(
    `insert into public.appointments (id, studio_id, client_id, starts_at, ends_at, duration_minutes, buffer_minutes_snapshot, blocked_ends_at)
     values ($1, $2, $3, '2030-05-02T15:00:00Z', '2030-05-02T16:00:00Z', 60, 0, '2030-05-02T16:00:00Z')`,
    [appointmentId, s.studioId, s.clientId],
  );
  await adminQuery(
    `insert into public.payment_charge_attempts
       (id, studio_id, client_id, appointment_id, charge_reason, created_by_practitioner_id, amount_cents, currency, status, stripe_livemode)
     values ($1, $2, $3, $4, 'late_cancellation_fee', $5, 2500, 'cad', 'failed', false)`,
    [attemptId, s.studioId, s.clientId, appointmentId, s.practitionerId],
  );
  return { attemptId };
}

const decline = (attemptId: string, studioId: string) => ({
  attemptId,
  studioId,
  paymentIntent: {
    status: "requires_payment_method",
    last_payment_error: { type: "card_error", payment_method: { id: `pm_${attemptId.slice(0, 8)}`, card: { brand: "visa", last4: "4242" } } },
  },
});

function deps() {
  const sends: Array<{ to: string; subject: string; text: string }> = [];
  return {
    sends,
    deps: {
      admin: pgAdmin(),
      appOrigin: "https://app.example.test",
      send: async (m: { to: string; subject: string; text: string }) => {
        sends.push(m);
        return { ok: true };
      },
    },
  };
}

describe("declined fee charge email: the real send path on a migrated database", () => {
  it("with the switch on, reads only real columns, claims, sends once and records it", async () => {
    const s = await seedStudio("card-declined-on");
    const { attemptId } = await seedDeclinedFee(s, true);
    const d = deps();
    expect(await notifyClientOfCardDecline(decline(attemptId, s.studioId), d.deps)).toBe("sent");
    expect(d.sends).toHaveLength(1);
    expect(d.sends[0].text).toContain("Hi Bo,");
    const row = await adminQuery(
      `select status from public.client_email_sends where studio_id = $1 and template_key = $2 and dedupe_key = $3`,
      [s.studioId, CARD_DECLINED_TEMPLATE_KEY, `card_declined:${attemptId}`],
    );
    expect(row.rows[0].status).toBe("sent");
    expect(await notifyClientOfCardDecline(decline(attemptId, s.studioId), d.deps)).toBe("duplicate");
    expect(d.sends).toHaveLength(1);
  });

  it("with the switch off (the default), sends nothing and claims nothing", async () => {
    const s = await seedStudio("card-declined-off");
    const { attemptId } = await seedDeclinedFee(s, false);
    const d = deps();
    expect(await notifyClientOfCardDecline(decline(attemptId, s.studioId), d.deps)).toBe("studio_switch_off");
    expect(d.sends).toHaveLength(0);
    const row = await adminQuery(`select count(*)::int as n from public.client_email_sends where studio_id = $1`, [s.studioId]);
    expect(row.rows[0].n).toBe(0);
  });
});
