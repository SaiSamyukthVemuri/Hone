// GOLDEN DB-WRITE PROOF: intake (a new client completes the wizard, the practitioner reviews it).
// scripts/golden-paths.mjs `dbWrites`. The spec is tests/golden/models/intake.model.ts.
//
// Drives the real writers on a seeded studio: the app's inserts (ensureIntakeForClient / createIntakeRequestForClient
// shape), write_intake_revision as the server role from two tabs, the practitioner's notes update and review update
// as the signed-in owner (RLS and the 0162 / 0340 triggers apply), and the member's deleted_at toggle. After every
// step client_intake_forms is read back, projected into the model's World, and every invariant and status edge is
// checked; refused writes must leave the rows byte-identical.
//
// PROJECTION:
//   answers ...... every write here stores responses {"w": <n>}, n = the model's write id (1, 2, ...); the empty default
//                  {} is answers 0. A row holding anything else fails the projection.
//   prev, base ... HISTORY for the last successful write to a row: prev = the answers the row held just before it (read
//                  back before the call), base = the answers the writing tab had loaded. NoLostUpdate is base = prev.
//   frozen ....... HISTORY: {answers, step} the first time a row is observed outside in_progress.
//   submittedEver  HISTORY: how many rows were ever observed submitted.
//   tabs, writes, touches: this test's own two tabs and counters (the model's bookkeeping, not table state).
//   submittedAt / reviewedBy / deleted: submitted_at / reviewed_by / deleted_at is not null.
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, closePool, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";
import { check } from "../golden/machine";
import { STATUSES, intakeModel as model, statusesOf, type Form, type Tab, type World } from "../golden/models/intake.model";

afterAll(async () => {
  await closePool();
});

const ALLOWED_EDGES = check(model, { statusOf: statusesOf }).edges;

type Ctx = {
  s: SeededStudio;
  ids: string[];
  tabs: Tab[];
  writes: number;
  touches: number;
  hist: Map<string, { prev: number; base: number; frozen: Form["frozen"]; submitted: boolean }>;
};

type DbRow = { id: string; status: string; revision: string; current_step: number; responses: Record<string, unknown>; submitted_at: Date | null; reviewed_by: string | null; deleted_at: Date | null };

async function readRows(c: Ctx): Promise<Map<string, DbRow>> {
  const all = await adminQuery(`select id from public.client_intake_forms where client_id = $1`, [c.s.clientId]);
  expect(all.rows.map((r) => r.id as string).sort(), "every intake row of the client is tracked, none removed").toEqual([...c.ids].sort());
  const r = await adminQuery(
    `select id, status, revision::text as revision, current_step, responses, submitted_at, reviewed_by, deleted_at
       from public.client_intake_forms where client_id = $1`,
    [c.s.clientId],
  );
  return new Map((r.rows as DbRow[]).map((x) => [x.id, x]));
}

const answersOf = (row: DbRow): number => {
  const keys = Object.keys(row.responses ?? {});
  if (keys.length === 0) return 0;
  expect(keys, `${row.id} holds only a write id`).toEqual(["w"]);
  return Number(row.responses.w);
};

async function project(c: Ctx): Promise<World> {
  const rows = await readRows(c);
  let submittedEver = 0;
  const forms: Form[] = c.ids.map((id) => {
    const r = rows.get(id)!;
    expect(STATUSES as readonly string[]).toContain(r.status);
    const h = c.hist.get(id) ?? { prev: 0, base: 0, frozen: null, submitted: false };
    if (r.status !== "in_progress" && h.frozen === null) h.frozen = { answers: answersOf(r), step: r.current_step };
    if (r.status !== "in_progress") h.submitted = true;
    c.hist.set(id, h);
    if (h.submitted) submittedEver += 1;
    return {
      status: r.status as Form["status"],
      revision: Number(r.revision),
      step: r.current_step,
      answers: answersOf(r),
      prev: h.prev,
      base: h.base,
      submittedAt: r.submitted_at !== null,
      reviewedBy: r.reviewed_by !== null,
      deleted: r.deleted_at !== null,
      frozen: h.frozen,
    };
  });
  return { forms, tabs: c.tabs.map((t) => ({ ...t })), writes: c.writes, submittedEver, touches: c.touches };
}

function expectInModel(before: World, after: World, name: string) {
  for (const inv of model.invariants) expect(inv.holds(after), `${name}: invariant ${inv.name}\n${JSON.stringify(after)}`).toBe(true);
  const b = statusesOf(before);
  const a = statusesOf(after);
  b.forEach((s, i) => {
    if (s !== a[i]) expect(ALLOWED_EDGES.has(`${s}->${a[i]}`), `${name}: edge ${s}->${a[i]} is in the model`).toBe(true);
  });
}

async function step(c: Ctx, before: World, name: string, run: () => Promise<void>): Promise<World> {
  await run();
  const after = await project(c);
  expectInModel(before, after, name);
  return after;
}

async function snapshot(c: Ctx): Promise<string> {
  const r = await adminQuery(`select coalesce(jsonb_agg(to_jsonb(f) order by f.id), '[]') as rows from public.client_intake_forms f where client_id = $1`, [c.s.clientId]);
  return JSON.stringify(r.rows[0].rows);
}

async function expectRefused(c: Ctx, name: string, run: () => Promise<string>, refused: RegExp) {
  const before = await snapshot(c);
  let outcome: string;
  try {
    outcome = await run();
  } catch (e) {
    outcome = `raised: ${(e as Error).message}`;
  }
  expect(outcome, `${name} is refused`).toMatch(refused);
  expect(await snapshot(c), `${name} wrote nothing`).toBe(before);
}

// ---------------------------------------------------------------------------------------------------------------------
// The real writers.
// ---------------------------------------------------------------------------------------------------------------------
/** The app's insert (status, current_step and responses take their defaults). */
async function insertForm(c: Ctx): Promise<string> {
  const r = await adminQuery(
    `insert into public.client_intake_forms (questionnaire_snapshot, studio_id, client_id, requested_at, requested_by)
     values (null, $1, $2, now(), $3) returning id`,
    [c.s.studioId, c.s.clientId, c.s.practitionerId],
  );
  const id = r.rows[0].id as string;
  c.ids.push(id);
  return id;
}

/** The token page / assisted page load of a live in_progress row into tab `t`. */
async function load(c: Ctx, t: number, form: number) {
  const r = (await readRows(c)).get(c.ids[form])!;
  expect(r.status === "in_progress" && r.deleted_at === null, "only a live in_progress row is offered").toBe(true);
  c.tabs[t] = { form, revision: Number(r.revision), answers: answersOf(r) };
}

/** write_intake_revision as the server role, from tab `t`'s loaded revision. Successful writes record prev / base. */
async function write(c: Ctx, t: number, op: "save" | "submit" | "handoff", stepNo: number): Promise<string> {
  const tab = c.tabs[t];
  const id = c.ids[tab.form!];
  const before = answersOf((await readRows(c)).get(id)!);
  const w = c.writes + 1;
  const out = await adminTx(async (q) => {
    await q("set local role service_role");
    const r = await q(`select * from public.write_intake_revision($1, $2, $3, $4, $5::jsonb, $6, $7)`, [id, c.s.studioId, c.s.clientId, tab.revision, JSON.stringify({ w }), stepNo, op]);
    return r.rows[0] as { outcome: string; new_revision: string | null };
  });
  if (out.outcome === "saved" || out.outcome === "submitted") {
    c.writes = w;
    const h = c.hist.get(id) ?? { prev: 0, base: 0, frozen: null, submitted: false };
    c.hist.set(id, { ...h, prev: before, base: tab.answers });
    c.tabs[t] = { form: tab.form, revision: Number(out.new_revision), answers: w };
  }
  return out.outcome;
}

/** saveIntakeNotesAction: a non-protected update as the signed-in owner. Returns rows changed. */
async function touch(c: Ctx, form: number): Promise<number> {
  const r = await userQuery(c.s.userId, `update public.client_intake_forms set practitioner_notes = $2 where id = $1`, [c.ids[form], `note ${c.touches + 1}`]);
  if ((r.rowCount ?? 0) > 0) c.touches += 1;
  return r.rowCount ?? 0;
}

/** markIntakeReviewedAction's statement, as the signed-in owner. Returns rows changed. */
async function review(c: Ctx, form: number): Promise<number> {
  const r = await userQuery(
    c.s.userId,
    `update public.client_intake_forms
        set status = 'reviewed', reviewed_at = now(), reviewed_by = $2, practitioner_notes = 'reviewed'
      where id = $1 and studio_id = $3 and client_id = $4 and deleted_at is null and status = 'submitted' and submitted_at is not null`,
    [c.ids[form], c.s.practitionerId, c.s.studioId, c.s.clientId],
  );
  return r.rowCount ?? 0;
}

/** A member's deleted_at write. */
const setDeleted = async (c: Ctx, form: number, deleted: boolean) =>
  (await userQuery(c.s.userId, `update public.client_intake_forms set deleted_at = ${deleted ? "now()" : "null"} where id = $1`, [c.ids[form]])).rowCount ?? 0;

// =====================================================================================================================

describe("golden intake writes: two tabs, submit, review, reissue", () => {
  it("every real write stays inside the intake model, and every refused one writes nothing", async () => {
    const c: Ctx = { s: await seedStudio("golden-intake"), ids: [], tabs: [{ form: null, revision: 0, answers: 0 }, { form: null, revision: 0, answers: 0 }], writes: 0, touches: 0, hist: new Map() };
    let w = await project(c);

    w = await step(c, w, "ensure", async () => {
      await insertForm(c);
    });
    expect(w.forms[0]).toMatchObject({ status: "in_progress", answers: 0, step: 1, submittedAt: false });
    await load(c, 0, 0);
    await load(c, 1, 0);

    // Tab 0 saves; tab 1 still holds the old revision, so its save AND its submit are conflicts (NoLostUpdate).
    w = await step(c, w, "save (tab 0)", async () => {
      expect(await write(c, 0, "save", 1)).toBe("saved");
    });
    await expectRefused(c, "stale save (tab 1)", () => write(c, 1, "save", 1), /^conflict$/);
    await expectRefused(c, "stale submit (tab 1)", () => write(c, 1, "submit", 5), /^conflict$/);

    // A notes edit bumps the revision too, so the tab that just saved is now stale as well.
    w = await step(c, w, "touch (notes)", async () => {
      expect(await touch(c, 0)).toBe(1);
    });
    await expectRefused(c, "save after a notes edit (tab 0)", () => write(c, 0, "save", 1), /^conflict$/);

    // Submit only at the final step.
    await load(c, 1, 0);
    await expectRefused(c, "submit at step 2", () => write(c, 1, "submit", 2), /^invalid_request$/);
    w = await step(c, w, "submit (tab 1)", async () => {
      expect(await write(c, 1, "submit", 5)).toBe("submitted");
    });
    expect(w.forms[0]).toMatchObject({ status: "submitted", step: 5, submittedAt: true, frozen: { answers: 2, step: 5 } });

    // Terminal: no writer changes a submitted row's answers, step, status or visibility.
    await expectRefused(c, "late save (tab 1, current revision)", () => write(c, 1, "save", 5), /^terminal$/);
    await expectRefused(c, "late handoff (tab 0)", () => write(c, 0, "handoff", 5), /^terminal$/);
    await expectRefused(c, "direct answers edit on a submitted row", async () => String(
      (await userQuery(c.s.userId, `update public.client_intake_forms set responses = '{"w": 99}'::jsonb where id = $1`, [c.ids[0]])).rowCount,
    ), /^(0|raised: .*)$/);
    await expectRefused(c, "back to in_progress", async () => String(
      (await userQuery(c.s.userId, `update public.client_intake_forms set status = 'in_progress' where id = $1`, [c.ids[0]])).rowCount,
    ), /^(0|raised: .*)$/);
    await expectRefused(c, "hide a submitted row", async () => String(await setDeleted(c, 0, true)), /^(0|raised: .*)$/);

    w = await step(c, w, "review", async () => {
      expect(await review(c, 0)).toBe(1);
    });
    expect(w.forms[0]).toMatchObject({ status: "reviewed", reviewedBy: true });
    await expectRefused(c, "review twice", async () => String(await review(c, 0)), /^0$/);
    await expectRefused(c, "reviewed back to submitted", async () => String(
      (await userQuery(c.s.userId, `update public.client_intake_forms set status = 'submitted', reviewed_at = null, reviewed_by = null where id = $1`, [c.ids[0]])).rowCount,
    ), /^(0|raised: .*)$/);

    // Reissue: a new in_progress row; the reviewed record is untouched (TerminalRowsPreserved).
    w = await step(c, w, "reissue", async () => {
      await insertForm(c);
    });
    await load(c, 0, 1);
    w = await step(c, w, "handoff (tab 0, new row)", async () => {
      expect(await write(c, 0, "handoff", 5)).toBe("saved");
    });
    expect(w.forms[1]).toMatchObject({ status: "in_progress", step: 5 });

    // A member can hide and restore an in_progress row; a hidden row refuses writes.
    w = await step(c, w, "toggleDeleted on", async () => {
      expect(await setDeleted(c, 1, true)).toBe(1);
    });
    await expectRefused(c, "write to a hidden row", () => write(c, 0, "save", 5), /^not_available$/);
    w = await step(c, w, "toggleDeleted off", async () => {
      expect(await setDeleted(c, 1, false)).toBe(1);
    });
    expect(w.submittedEver).toBe(1);
  });
});
