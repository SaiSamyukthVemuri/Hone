import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, seedMember, seedSession, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";

// 0547: two people editing the same visit. Each single-field setter takes the
// value the editor started from. A save whose starting value no longer matches
// is refused with HN409 ("changed elsewhere") and the other person's value is
// kept. HN409 is Hone's shared stale-save code; it is never 40001, which
// PostgREST before v16 retries without end.
const STALE = "HN409";

let S: SeededStudio;
let B: { userId: string; practitionerId: string };
let sessionId: string;

beforeAll(async () => {
  S = await seedStudio("chart-conc");
  B = await seedMember(S, "chart-conc-b");
  ({ sessionId } = await seedSession(S));
});
afterAll(async () => {
  await closePool();
});

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return (e as { code?: string }).code ?? "unknown";
  }
}
const session = async () =>
  (await adminQuery(`select next_session_note, performed_by_practitioner_id, started_at, treatment_plan_id from public.sessions where id = $1`, [sessionId])).rows[0];

// The three-argument forms stay for one release (apply-first, then deploy) and
// are dropped by a later migration once the app calling these forms is live.
describe("0547: the new forms exist and only a signed-in practitioner can call them", () => {
  for (const sig of [
    "public.set_next_session_note(uuid, uuid, text, text)",
    "public.set_session_performer(uuid, uuid, uuid, uuid)",
    "public.edit_session_started_at(uuid, uuid, timestamptz, timestamptz)",
    "public.set_session_treatment_plan(uuid, uuid, uuid, uuid)",
    "public.set_treatment_image_note(uuid, uuid, text, text)",
  ]) {
    it(sig, async () => {
      const r = (await adminQuery(
        `select has_function_privilege('anon', $1, 'execute') a, has_function_privilege('authenticated', $1, 'execute') u,
                has_function_privilege('service_role', $1, 'execute') s, has_function_privilege('public', $1, 'execute') p`, [sig])).rows[0];
      expect(r).toEqual({ a: false, u: true, s: false, p: false });
    });
  }
});

describe("0547: next-visit note", () => {
  const SET = `select public.set_next_session_note($1, $2, $3, $4)`;
  it("both editors start from the same note; the second save is refused and the first is kept", async () => {
    await adminQuery(`update public.sessions set next_session_note = 'start' where id = $1`, [sessionId]);
    await userQuery(B.userId, SET, [sessionId, S.clientId, "B wrote this", "start"]);
    expect(await code(userQuery(S.userId, SET, [sessionId, S.clientId, "A wrote this", "start"]))).toBe(STALE);
    expect((await session()).next_session_note).toBe("B wrote this");
  });
  it("a save from the current note succeeds, and a null note is matched as null", async () => {
    await userQuery(S.userId, SET, [sessionId, S.clientId, null, "B wrote this"]);
    await userQuery(S.userId, SET, [sessionId, S.clientId, "from empty", null]);
    expect((await session()).next_session_note).toBe("from empty");
  });
  it("the refusal carries the HN409 code, never 40001", async () => {
    expect(await code(userQuery(S.userId, SET, [sessionId, S.clientId, "x", "not the current note"]))).not.toBe("40001");
  });
});

describe("0547: who performed the visit", () => {
  const SET = `select public.set_session_performer($1, $2, $3, $4)`;
  it("a stale change is refused and the other person's choice is kept", async () => {
    await adminQuery(`update public.sessions set performed_by_practitioner_id = null where id = $1`, [sessionId]);
    await userQuery(B.userId, SET, [sessionId, S.clientId, B.practitionerId, null]);
    expect(await code(userQuery(S.userId, SET, [sessionId, S.clientId, S.practitionerId, null]))).toBe(STALE);
    expect((await session()).performed_by_practitioner_id).toBe(B.practitionerId);
    await userQuery(S.userId, SET, [sessionId, S.clientId, S.practitionerId, B.practitionerId]);
    expect((await session()).performed_by_practitioner_id).toBe(S.practitionerId);
  });
});

describe("0547: visit start time", () => {
  const SET = `select public.edit_session_started_at($1, $2, $3, $4)`;
  it("a stale correction is refused, the other correction and its single audit row are kept", async () => {
    const start = "2026-12-01T10:00:00Z";
    await adminQuery(`update public.sessions set started_at = $2, ended_at = null where id = $1`, [sessionId, start]);
    const before = Number((await adminQuery(`select count(*) n from public.session_audit where session_id = $1`, [sessionId])).rows[0].n);
    await userQuery(B.userId, SET, [sessionId, S.clientId, "2026-12-01T10:15:00Z", start]);
    expect(await code(userQuery(S.userId, SET, [sessionId, S.clientId, "2026-12-01T10:30:00Z", start]))).toBe(STALE);
    expect(new Date((await session()).started_at).toISOString()).toBe("2026-12-01T10:15:00.000Z");
    const after = Number((await adminQuery(`select count(*) n from public.session_audit where session_id = $1`, [sessionId])).rows[0].n);
    expect(after - before).toBe(1);
  });
});

describe("0547: treatment plan on the visit", () => {
  const SET = `select public.set_session_treatment_plan($1, $2, $3, $4)`;
  it("a stale attach is refused and the other person's plan is kept", async () => {
    const [p1, p2] = [randomUUID(), randomUUID()];
    for (const p of [p1, p2]) {
      await adminQuery(`insert into public.treatment_plans (id, studio_id, client_id, name) values ($1, $2, $3, 'Synthetic plan')`, [p, S.studioId, S.clientId]);
    }
    await adminQuery(`update public.sessions set treatment_plan_id = null where id = $1`, [sessionId]);
    await userQuery(B.userId, SET, [sessionId, S.clientId, p1, null]);
    expect(await code(userQuery(S.userId, SET, [sessionId, S.clientId, p2, null]))).toBe(STALE);
    expect((await session()).treatment_plan_id).toBe(p1);
  });
});

describe("0547: photo note", () => {
  const SET = `select public.set_treatment_image_note($1, $2, $3, $4)`;
  it("a stale note is refused and the other person's note is kept", async () => {
    const id = randomUUID();
    await userQuery(S.userId, `select public.create_treatment_image_metadata($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
      id, S.clientId, null, null, "treatment-images", `${S.studioId}/${S.clientId}/${id}.jpg`, "photo.jpg", "image/jpeg", 12345,
    ]);
    await userQuery(B.userId, SET, [id, S.clientId, "B: redness settled", null]);
    expect(await code(userQuery(S.userId, SET, [id, S.clientId, "A: mild redness", null]))).toBe(STALE);
    expect((await adminQuery(`select practitioner_note from public.treatment_images where id = $1`, [id])).rows[0].practitioner_note).toBe("B: redness settled");
    await userQuery(S.userId, SET, [id, S.clientId, "A: mild redness", "B: redness settled"]);
    expect((await adminQuery(`select practitioner_note from public.treatment_images where id = $1`, [id])).rows[0].practitioner_note).toBe("A: mild redness");
  });
});

describe("0547: the new forms keep the studio boundary", () => {
  it("another studio's practitioner cannot save a next-visit note, even with the right starting value", async () => {
    const other = await seedStudio("chart-conc-other");
    const current = (await session()).next_session_note;
    expect(await code(userQuery(other.userId, `select public.set_next_session_note($1, $2, $3, $4)`, [sessionId, S.clientId, "intruder", current]))).toBe("23514");
    expect((await session()).next_session_note).toBe(current);
  });
});
