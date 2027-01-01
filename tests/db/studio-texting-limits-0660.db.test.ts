import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx } from "./helpers/deploy-first";

const UP = readFileSync("supabase/migrations/0660_studio_texting_limits.sql", "utf8");
const DOWN = readFileSync("supabase/rollbacks/0660_studio_texting_limits.down.sql", "utf8");
const inner = (sql: string) => sql.replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const FUNCTIONS = ["texting_limit_state", "reserve_studio_texts", "texting_cost_reads_due", "save_studio_texting_costs", "texting_cost_overview", "texting_month_estimates"];

type State = { studio_id: string | null; decision: string; reached: string[] };
type Studio = { studio: SeededStudio; sid: string };

async function account(label: string, createdAt = "2020-01-01"): Promise<Studio> {
  const studio = await seedStudio(label);
  const sid = `AC${randomBytes(16).toString("hex")}`;
  await adminQuery(`insert into public.studio_twilio_accounts (studio_id, account_sid, state, created_at) values ($1, $2, 'active', $3)`, [studio.studioId, sid, createdAt]);
  return { studio, sid };
}
const today = (q: UserQuery) => q("select (now() at time zone 'UTC')::date::text as d", []).then((r) => (r.rows[0] as { d: string }).d);
const monthOf = (day: string) => `${day.slice(0, 8)}01`;
const state = async (q: UserQuery, sid: string, parts = 1) => (await q("select * from public.texting_limit_state($1, $2)", [sid, parts])).rows[0] as State;
const reserve = async (q: UserQuery, sid: string, parts = 1) => (await q("select * from public.reserve_studio_texts($1, $2)", [sid, parts])).rows[0] as State;
const setLimits = (q: UserQuery, set: string) => q(`update public.texting_limit_settings set ${set}`, []);
const cost = (q: UserQuery, sid: string, month: string, through: string, total: number) =>
  q("insert into public.studio_texting_costs values ($1, $2, $3, 0, 0, 0, $4)", [sid, month, through, total]);
const counted = async (q: UserQuery, sid: string) => Number(((await q("select coalesce(sum(parts), 0) as n from public.studio_texting_days where account_sid = $1", [sid])).rows[0] as { n: string }).n);
// Other suites may leave texting accounts behind, so the limit for all studios starts from none of their costs.
const alone = async (q: UserQuery) => {
  await q("delete from public.studio_texting_days", []);
  await q("delete from public.studio_shared_texting_days", []);
  await q("delete from public.studio_texting_costs", []);
};

let A: Studio;
let B: Studio;
beforeAll(async () => {
  [A, B] = [await account("texting-limits-a"), await account("texting-limits-b")];
});
afterAll(async () => { await closePool(); });

describe("0660: the approved limits", () => {
  it("are 25 and 75 for a studio, 200 and 500 for all, 500 parts a day with an alert at 80 percent", async () => {
    expect((await adminQuery("select * from public.texting_limit_settings")).rows).toEqual([
      expect.objectContaining({ studio_month_alert_usd: "25.00", studio_month_stop_usd: "75.00", all_month_alert_usd: "200.00", all_month_stop_usd: "500.00", studio_day_parts: 500, day_alert_percent: 80, part_price_usd: "0.0200", numbers_per_day: 5, numbers_held: 25 }),
    ]);
  });
  it.each([
    ["an alert above the stop", "studio_month_alert_usd = 80"],
    ["one studio's stop above the stop for all", "studio_month_stop_usd = 501"],
    ["a price below the dearest part", "part_price_usd = 0.0083"],
    ["no parts a day", "studio_day_parts = 0"],
  ])("refuses %s", async (_name, set) => {
    await expect(setLimits(adminQuery as never, set)).rejects.toMatchObject({ code: "23514" });
  });
  it("there is one row of settings, never two", async () => {
    await expect(adminQuery("insert into public.texting_limit_settings (only_row) values (false)")).rejects.toMatchObject({ code: "23514" });
  });
});

describe("0660: counting and stopping", () => {
  it("counts the parts of a text before it is sent, for that studio only", async () => {
    await inRolledBackTx(async (q) => {
      await alone(q);
      expect(await reserve(q, A.sid, 3)).toEqual({ studio_id: A.studio.studioId, decision: "open", reached: [] });
      await reserve(q, A.sid, 2);
      expect([await counted(q, A.sid), await counted(q, B.sid)]).toEqual([5, 0]);
    });
  });
  it("a day: alert from 400 parts, the 500th goes out, the 501st does not and is not counted", async () => {
    await inRolledBackTx(async (q) => {
      await alone(q);
      expect((await reserve(q, A.sid, 399)).reached).toEqual([]);
      expect((await reserve(q, A.sid, 1)).reached).toEqual(["studio_day_alert"]);
      expect((await reserve(q, A.sid, 100)).decision).toBe("open");
      expect(await reserve(q, A.sid)).toMatchObject({ decision: "studio_day", reached: ["studio_day_alert", "studio_day_stop"] });
      expect(await counted(q, A.sid)).toBe(500);
      expect((await reserve(q, B.sid)).decision).toBe("open");
    });
  });
  it("a studio's month: alert at 25 dollars, stop after 75, and the other studio goes on", async () => {
    await inRolledBackTx(async (q) => {
      await alone(q);
      const month = monthOf(await today(q));
      await cost(q, A.sid, month, month, 24.97);
      expect((await state(q, A.sid)).reached).toEqual([]);
      expect(await state(q, A.sid, 2)).toMatchObject({ decision: "open", reached: ["studio_month_alert"] });
      await q("update public.studio_texting_costs set total_usd = 74.98 where account_sid = $1", [A.sid]);
      expect((await state(q, A.sid)).decision).toBe("open");
      expect(await reserve(q, A.sid, 2)).toMatchObject({ decision: "studio_month", reached: ["studio_month_alert", "studio_month_stop"] });
      expect(await counted(q, A.sid)).toBe(0);
      expect((await state(q, B.sid)).decision).toBe("open");
    });
  });
  it("all studios: alert at 200 dollars, stop after 500, for every one of them", async () => {
    await inRolledBackTx(async (q) => {
      await alone(q);
      const month = monthOf(await today(q));
      await cost(q, A.sid, month, month, 200);
      expect((await state(q, B.sid)).reached).toEqual(["all_month_alert"]);
      await q("update public.studio_texting_costs set total_usd = 500 where account_sid = $1", [A.sid]);
      expect(await reserve(q, B.sid)).toMatchObject({ decision: "all_month", reached: ["all_month_alert", "all_month_stop"] });
    });
  });
  it("with no reading for the whole month, Hone's own count alone still stops a studio at 75 dollars", async () => {
    await inRolledBackTx(async (q) => {
      await alone(q);
      const day = await today(q);
      await q("insert into public.studio_texting_days values ($1, $2, 3750)", [A.sid, day]);
      await setLimits(q, "studio_day_parts = 100000");
      expect((await state(q, A.sid)).decision).toBe("studio_month");
      await q("update public.studio_texting_days set parts = 3749 where account_sid = $1", [A.sid]);
      expect((await state(q, A.sid)).decision).toBe("open");
    });
  });
  it("only the days after Twilio's last figure are estimated, and an earlier month counts nothing", async () => {
    await inRolledBackTx(async (q) => {
      await alone(q);
      await q("insert into public.studio_texting_days values ($1, '2026-03-04', 100), ($1, '2026-03-05', 50), ($1, '2026-02-28', 900)", [A.sid]);
      await cost(q, A.sid, "2026-03-01", "2026-03-04", 1.5);
      const { rows } = await q("select parts::int, estimated_usd::float from public.texting_month_estimates('2026-03-01') where account_sid = $1", [A.sid]);
      expect(rows).toEqual([{ parts: 150, estimated_usd: 2.5 }]);
    });
  });
  it.each(["suspended", "closed"])("a %s account and an unknown one send nothing and count nothing", async (stopped) => {
    await inRolledBackTx(async (q) => {
      await q("update public.studio_twilio_accounts set state = $2 where account_sid = $1", [A.sid, stopped]);
      const nothing = { studio_id: null, decision: "unknown_account", reached: [] };
      expect(await reserve(q, A.sid)).toEqual(nothing);
      expect(await reserve(q, `AC${"0".repeat(32)}`)).toEqual(nothing);
      expect(await counted(q, A.sid)).toBe(0);
    });
  });
  it("a studio without a subaccount of its own, such as one on the older account, is in no count, cost, reading or total", async () => {
    const older = await seedStudio("texting-limits-older");
    await inRolledBackTx(async (q) => {
      await setLimits(q, "studio_month_alert_usd = 0.01, studio_month_stop_usd = 0.02, all_month_alert_usd = 0.01, all_month_stop_usd = 0.02, studio_day_parts = 1");
      const rows = async (sql: string) => (await q(sql, [older.studioId])).rows;
      expect(await rows("select 1 from public.studio_twilio_accounts where studio_id = $1")).toEqual([]);
      expect(await rows("select 1 from public.texting_cost_overview() where studio_id = $1")).toEqual([]);
    });
    for (const table of ["studio_texting_days", "studio_texting_costs"]) {
      const { rows } = await adminQuery("select confrelid::regclass::text as t from pg_constraint where conrelid = $1::regclass and contype = 'f'", [`public.${table}`]);
      expect(rows).toEqual([{ t: "studio_twilio_accounts" }]);
    }
  });
  it("while a client's text to the studio could not be checked, nothing is sent, until it was read from Twilio", async () => {
    await inRolledBackTx(async (q) => {
      await alone(q);
      await q("update public.studio_twilio_accounts set inbound_checked_through = now() where account_sid = any ($1)", [[A.sid, B.sid]]);
      const held = { studio_id: A.studio.studioId, decision: "unchecked_texts", reached: [] };
      await q("select public.note_unchecked_twilio_inbound($1)", [A.sid]);
      expect([await state(q, A.sid), await reserve(q, A.sid)]).toEqual([held, held]);
      expect((await reserve(q, B.sid)).decision).toBe("open");
      await q("update public.studio_twilio_accounts set inbound_unchecked_at = '2000-01-01' where account_sid = $1", [A.sid]);
      expect((await q("select account_sid from public.claim_twilio_inbound_check()", [])).rows).toEqual([{ account_sid: A.sid }]);
      expect(await reserve(q, A.sid), "being read").toEqual(held);
      await q("update public.studio_twilio_accounts set inbound_lease_until = now() - interval '1 hour' where account_sid = $1", [A.sid]);
      expect(await reserve(q, A.sid), "a reading that never finished").toEqual(held);
      await q("select public.finish_twilio_inbound_check($1, now())", [A.sid]);
      expect(await reserve(q, A.sid)).toMatchObject({ decision: "open" });
      expect(await counted(q, A.sid)).toBe(1);
    });
  });
  it("a text without parts is refused", async () => {
    await expect(adminQuery("select * from public.reserve_studio_texts($1, 0)", [A.sid])).rejects.toMatchObject({ code: "22023" });
  });
  it("two texts at the same moment never share the last part of a day", async () => {
    const C = await account("texting-limits-race");
    await adminQuery("insert into public.studio_texting_days values ($1, (now() at time zone 'UTC')::date, 499)", [C.sid]);
    const answers = await Promise.all([1, 2, 3, 4].map(() => adminQuery("select decision from public.reserve_studio_texts($1, 1)", [C.sid])));
    expect(answers.map((a) => (a.rows[0] as { decision: string }).decision).sort()).toEqual(["open", "studio_day", "studio_day", "studio_day"]);
    await adminQuery("delete from public.studio_texting_days where account_sid = $1", [C.sid]);
  });
});

describe("0660: Twilio's figures", () => {
  const save = (q: UserQuery, month: string, through: string, total: number) =>
    q("select public.save_studio_texting_costs($1, $2, $3, 1, 0.5, 2.15, $4) as saved", [A.sid, month, through, total]).then((r) => (r.rows[0] as { saved: boolean }).saved);
  const due = async (q: UserQuery, sid: string) => (await q("select month::text, through::text from public.texting_cost_reads_due(200) where account_sid = $1 order by month", [sid])).rows as { month: string; through: string }[];

  it("a later reading replaces an earlier one, an older one never does", async () => {
    await inRolledBackTx(async (q) => {
      expect(await save(q, "2026-03-01", "2026-03-10", 4)).toBe(true);
      expect(await save(q, "2026-03-01", "2026-03-09", 3)).toBe(false);
      expect(await save(q, "2026-03-01", "2026-03-10", 5)).toBe(true);
      expect((await q("select through::text, total_usd from public.studio_texting_costs where account_sid = $1", [A.sid])).rows).toEqual([{ through: "2026-03-10", total_usd: "5.00000" }]);
    });
  });
  it.each([
    ["a day that has not ended", "date_trunc('month', now() at time zone 'UTC')::date", "(now() at time zone 'UTC')::date", 1, "22023"],
    ["a day of another month", "'2026-03-01'", "'2026-04-01'", 1, "23514"],
    ["a negative amount", "'2026-03-01'", "'2026-03-10'", -1, "23514"],
  ])("refuses %s", async (_name, month, through, total, code) => {
    await expect(adminQuery(`select public.save_studio_texting_costs($1, ${month}, ${through}, 1, 0, 0, $2)`, [A.sid, total])).rejects.toMatchObject({ code });
  });
  it("each account is due once a day, up to the day before yesterday", async () => {
    await inRolledBackTx(async (q) => {
      const first = await due(q, A.sid);
      const { rows } = await q("select ((now() at time zone 'UTC')::date - 2)::text as d", []);
      expect(first.at(-1)?.through).toBe((rows[0] as { d: string }).d);
      for (const { month, through } of first) expect(await save(q, month, through, 1)).toBe(true);
      expect(await due(q, A.sid)).toEqual([]);
      await q("update public.studio_texting_costs set read_at = now() - interval '1 day' where account_sid = $1", [A.sid]);
      expect(await due(q, A.sid)).toEqual(first);
    });
  });
  it("an account made today is not due yet, a suspended one still is, one closed long ago is not", async () => {
    await inRolledBackTx(async (q) => {
      await q("update public.studio_twilio_accounts set created_at = now() where account_sid = $1", [A.sid]);
      expect(await due(q, A.sid)).toEqual([]);
      await q("update public.studio_twilio_accounts set state = 'suspended' where account_sid = $1", [B.sid]);
      expect(await due(q, B.sid)).not.toEqual([]);
      await q("update public.studio_twilio_accounts set state = 'closed', updated_at = now() - interval '41 days' where account_sid = $1", [B.sid]);
      expect(await due(q, B.sid)).toEqual([]);
    });
  });
  it("the overview shows cost, estimate and limits, and an unread cost as unknown, not zero", async () => {
    await inRolledBackTx(async (q) => {
      await alone(q);
      const day = await today(q);
      await cost(q, A.sid, monthOf(day), monthOf(day), 3);
      await q("insert into public.studio_texting_days values ($1, $2, 10)", [B.sid, day]);
      const { rows } = await q("select o.*, o.parts::int as parts, o.estimated_usd::float as estimated_usd, o.all_estimated_usd::float as all_estimated_usd from public.texting_cost_overview() o where studio_id = any ($1::uuid[]) order by total_usd nulls last", [[A.studio.studioId, B.studio.studioId]]);
      expect(rows).toEqual([
        expect.objectContaining({ total_usd: "3.00000", estimated_usd: 3, studio_month_stop_usd: "75.00", all_month_stop_usd: "500.00" }),
        expect.objectContaining({ total_usd: null, reported_through: null, parts: 10, parts_today: 10, estimated_usd: 0.2, all_estimated_usd: 3.2 }),
      ]);
    });
  });
});

describe("0660: who may use it", () => {
  it.each(["anon", "authenticated"] as const)("%s can run none of it and read no table", async (role) => {
    for (const fn of FUNCTIONS) {
      const { rows } = await adminQuery("select bool_or(has_function_privilege($1, p.oid, 'execute')) as may from pg_proc p where p.proname = $2 and p.pronamespace = 'public'::regnamespace", [role, fn]);
      expect(rows).toEqual([{ may: false }]);
    }
    for (const table of ["texting_limit_settings", "studio_texting_days", "studio_texting_costs"]) {
      await expect(asRole(role, (q) => q(`select * from public.${table}`))).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("the server runs the commands, but changes no limit and no count by itself", async () => {
    await expect(asRole("service_role", (q) => q("update public.texting_limit_settings set studio_month_stop_usd = 499"))).rejects.toMatchObject({ code: "42501" });
    await expect(asRole("service_role", (q) => q("select * from public.texting_limit_state($1)", [A.sid]))).resolves.toMatchObject({ rows: [{ decision: "open" }] });
  });
});

describe("0660: the way back", () => {
  it("goes out and in again while nothing was counted", async () => {
    await inRolledBackTx(async (q) => {
      await alone(q);
      await q(inner(DOWN), undefined as never);
      expect((await q("select to_regclass('public.studio_texting_days') as t", [])).rows).toEqual([{ t: null }]);
      await q(inner(UP), undefined as never);
      expect((await state(q, A.sid)).decision).toBe("open");
    });
  });
  it("is refused once a part was counted", async () => {
    await inRolledBackTx(async (q) => {
      await reserve(q, A.sid);
      await expect(q(inner(DOWN), undefined as never)).rejects.toMatchObject({ code: "23514" });
    });
  });
});
