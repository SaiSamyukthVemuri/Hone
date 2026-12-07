import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { adminQuery, adminTx, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
// Security: source text cannot prove reachability; only a real call through the stack does.
const ROOT = path.resolve(__dirname, "../..");
const SQL_0203 = readFileSync(
  path.join(ROOT, "supabase/migrations/0203_waitlist_mobile_verification_authority.sql"),
  "utf8",
);
const GUARD_AND_COMMAND = SQL_0203.replace(/^\s*(begin|commit)\s*;\s*$/gim, "");
describe("the migration is applied inside the CALLER's transaction", () => {
  it("carries no transaction control of its own once stripped", () => {
    expect(SQL_0203, "0203 is expected to open its own transaction").toMatch(/^\s*begin\s*;/im);
    expect(GUARD_AND_COMMAND, "a `begin` survived the strip").not.toMatch(/^\s*begin\s*;/im);
    expect(GUARD_AND_COMMAND, "a `commit` survived the strip").not.toMatch(/^\s*commit\s*;/im);
  });
});
let studio: SeededStudio;
beforeAll(async () => {
  studio = await seedStudio("wait-b2b");
});
afterAll(async () => {
  await closePool();
});
type Q = (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
async function rolledBack<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  const SENTINEL = `__rollback_${randomUUID()}__`;
  let out: T | undefined;
  let captured: unknown;
  try {
    await adminTx(async (q) => {
      try {
        out = await fn(q as Q);
      } catch (e) {
        captured = e;
      }
      throw new Error(SENTINEL);
    });
  } catch (e) {
    if (!(e instanceof Error) || e.message !== SENTINEL) throw e;
  }
  if (captured) throw captured;
  return out as T;
}
async function with0203<T>(
  fn: (q: Q, ids: { a: string; b: string }) => Promise<T>,
  mutate: (sql: string) => string = (s) => s,
): Promise<T> {
  return rolledBack(async (q) => {
    await q(mutate(GUARD_AND_COMMAND));
    const a = randomUUID();
    const b = randomUUID();
    for (const [id, phone] of [
      [a, "647-555-1234"],
      [b, "416-555-9999"],
    ] as const) {
      await q(
        `insert into public.new_client_waitlist_entries
           (id, studio_id, name, email, phone, status, joined_at, source,
            created_by_practitioner_id)
         values ($1, $2, $3, $4, $5, 'waiting', now(), 'public_booking', null)`,
        [id, studio.studioId, `B2b ${id.slice(0, 8)}`, `${id.slice(0, 8)}@harness.local`, phone],
      );
    }
    return fn(q, { a, b });
  });
}
async function mustRaise(q: Q, re: RegExp, sql: string, params: unknown[] = []): Promise<void> {
  const sp = `sp_${randomUUID().replace(/-/g, "")}`;
  await q(`savepoint ${sp}`);
  let message: string | null = null;
  try {
    await q(sql, params);
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  await q(`rollback to savepoint ${sp}`);
  expect(message, `the statement did not raise at all: ${sql.slice(0, 70)}`).not.toBeNull();
  expect(message ?? "", `raised, but not with the expected rule`).toMatch(re);
}
const verifiedAt = async (q: Q, id: string): Promise<string | null> => {
  const r = await q("select mobile_verified_at from public.new_client_waitlist_entries where id = $1", [
    id,
  ]);
  return (r.rows[0]?.mobile_verified_at as string | null) ?? null;
};
describe("0203: mobile_verified_at has exactly one writer, and it is reachable", () => {
  it("A DIRECT UPDATE RAISES — the one-writer exception is not dead code", async () => {
    await with0203(async (q, ids) => {
      await mustRaise(q, /exactly one writer/i, "update public.new_client_waitlist_entries set mobile_verified_at = now() where id = $1", [ids.a,]);
      expect(await verifiedAt(q, ids.a)).toBeNull();
    });
  });
  it("the COMMAND may write, and writes the database's own clock", async () => {
    await with0203(async (q, ids) => {
      const r = await q("select public.mark_waitlist_mobile_verified($1, $2) as out", [
        ids.a,
        "647-555-1234",
      ]);
      expect(r.rows[0].out).toBe("verified");
      const at = await verifiedAt(q, ids.a);
      expect(at, "the promotion did not land").not.toBeNull();
    });
  });
  it("A PERMIT FOR ROW A AUTHORIZES NOTHING OVER ROW B", async () => {
    await with0203(async (q, ids) => {
      await q("select set_config('hone.mobile_verified_entry_id', $1, true)", [ids.a]);
      await mustRaise(q, /exactly one writer/i, "update public.new_client_waitlist_entries set mobile_verified_at = now() where id = $1", [ids.b,]);
      expect(await verifiedAt(q, ids.b)).toBeNull();
    });
  });
  it("a proved instant can neither MOVE nor be CLEARED", async () => {
    await with0203(async (q, ids) => {
      await q("select public.mark_waitlist_mobile_verified($1, $2)", [ids.a, "647-555-1234"]);
      await q("select set_config('hone.mobile_verified_entry_id', $1, true)", [ids.a]);
      await mustRaise(q, /immutable once proved/i, "update public.new_client_waitlist_entries set mobile_verified_at = now() where id = $1", [ids.a,]);
      await mustRaise(q, /immutable once proved|may not be cleared/i, "update public.new_client_waitlist_entries set mobile_verified_at = null where id = $1", [ids.a,]);
    });
  });
  it("the command compares the stored phone EXACTLY, and answers instead of raising", async () => {
    await with0203(async (q, ids) => {
      for (const wrong of ["+16475551234", "6475551234", "416-555-9999"]) {
        const r = await q("select public.mark_waitlist_mobile_verified($1, $2) as out", [
          ids.a,
          wrong,
        ]);
        expect(r.rows[0].out, `${wrong} should not have verified`).toBe("phone_mismatch");
      }
      expect(await verifiedAt(q, ids.a)).toBeNull();
      const ok = await q("select public.mark_waitlist_mobile_verified($1, $2) as out", [
        ids.a,
        "647-555-1234",
      ]);
      expect(ok.rows[0].out).toBe("verified");
    });
  });
  it("a second proof is idempotent, not a second promotion", async () => {
    await with0203(async (q, ids) => {
      await q("select public.mark_waitlist_mobile_verified($1, $2)", [ids.a, "647-555-1234"]);
      const first = await verifiedAt(q, ids.a);
      const again = await q("select public.mark_waitlist_mobile_verified($1, $2) as out", [
        ids.a,
        "647-555-1234",
      ]);
      expect(again.rows[0].out).toBe("already_verified");
      expect(
        new Date(await verifiedAt(q, ids.a) as unknown as string).getTime(),
        "the recorded instant moved",
      ).toBe(new Date(first as unknown as string).getTime());
    });
  });
  it("an unknown entry is answered, never raised", async () => {
    await with0203(async (q) => {
      const r = await q("select public.mark_waitlist_mobile_verified($1, $2) as out", [
        randomUUID(),
        "647-555-1234",
      ]);
      expect(r.rows[0].out).toBe("not_found");
    });
  });
});
describe("0203 carries 0202's rules, proven by making each one raise", () => {
  it("identity stays frozen", async () => {
    await with0203(async (q, ids) => {
      await mustRaise(q, /immutable/i, "update public.new_client_waitlist_entries set joined_at = now() - interval '1 day' where id = $1", [ids.a,]);
    });
  });
  it("name and email stay immutable", async () => {
    await with0203(async (q, ids) => {
      await mustRaise(q, /name and email are immutable/i, "update public.new_client_waitlist_entries set name = 'Renamed' where id = $1", [ids.a]);
    });
  });
  it("a stored mobile is one-way", async () => {
    await with0203(async (q, ids) => {
      await mustRaise(q, /may not be replaced or cleared/i, "update public.new_client_waitlist_entries set phone = '905-555-0000' where id = $1", [ids.a,]);
    });
  });
  it("an illegal lifecycle transition is REFUSED", async () => {
    await with0203(async (q, ids) => {
      await mustRaise(q, /./, "update public.new_client_waitlist_entries set status = 'claimed' where id = $1", [ids.a]);
    });
  });
  it("the transition GRAPH itself still raises, by its own message", async () => {
    await with0203(async (q, ids) => {
      await mustRaise(
        q,
        /id, studio_id, joined_at and source are immutable/i,
        "update public.new_client_waitlist_entries set source = 'staff_manual' where id = $1",
        [ids.a],
      );
    });
  });
});
describe("NEGATIVE CONTROL: the mutation the source test could not see", () => {
  it("`return new;` above the raises DEFEATS the guard, and this suite catches it", async () => {
    const OUTER = "  if new.mobile_verified_at is distinct from old.mobile_verified_at then";
    const mutate = (sql: string) => {
      expect(sql.split(OUTER).length - 1, "the outer condition must appear once").toBe(1);
      return sql.replace(OUTER, `${OUTER}\n    return new;`);
    };
    const permitted = await with0203(async (q, ids) => {
      await q("update public.new_client_waitlist_entries set mobile_verified_at = now() where id = $1", [
        ids.a,
      ]);
      return await verifiedAt(q, ids.a);
    }, mutate);
    expect(
      permitted,
      "the mutation did not actually defeat the guard, so this control proves nothing",
    ).not.toBeNull();
  });
  it("and with the REAL 0203 the same update is refused", async () => {
    await with0203(async (q, ids) => {
      await mustRaise(q, /exactly one writer/i, "update public.new_client_waitlist_entries set mobile_verified_at = now() where id = $1", [ids.a,]);
    });
  });
});
