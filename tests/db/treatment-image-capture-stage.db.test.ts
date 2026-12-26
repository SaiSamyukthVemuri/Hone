import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  adminQuery,
  asRole,
  closePool,
  seedLegacyRecordStatus,
  seedMember,
  seedSession,
  seedStudio,
  userQuery,
  type SeededStudio,
  type UserQuery,
} from "./helpers/harness";
const CHECK_VIOLATION = "23514";
const INSUFFICIENT_PRIVILEGE = "42501";
const CREATE = `select public.create_treatment_image_metadata($1,$2,$3,$4,$5,$6,$7,$8,$9) id`;
const ARCHIVE = `select public.archive_treatment_image($1,$2) id`;
const NOTE = `select public.set_treatment_image_note($1,$2,$3) id`;
const STAGE = `select public.set_treatment_image_capture_stage($1,$2,$3) id`;
let A: SeededStudio;
let B: SeededStudio;
let otherClientInA: string;
let visitA: { sessionId: string; blockId: string };
let visitB: { sessionId: string; blockId: string };
async function image(
  s: SeededStudio,
  clientId: string,
  scope: { sessionId?: string; blockId?: string } = {},
): Promise<string> {
  const id = randomUUID();
  const res = await userQuery(s.userId, CREATE, [
    id,
    clientId,
    scope.sessionId ?? null,
    scope.blockId ?? null,
    "treatment-images",
    `${s.studioId}/${clientId}/${id}.jpg`,
    "synthetic.jpg",
    "image/jpeg",
    1024,
  ]);
  return res.rows[0].id as string;
}
async function stageOf(imageId: string): Promise<string | null> {
  const r = await adminQuery(`select capture_stage from public.treatment_images where id = $1`, [imageId]);
  return (r.rows[0]?.capture_stage as string | null) ?? null;
}
async function refusal(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { code?: string; message: string };
    return { code: err.code, message: err.message };
  }
  throw new Error("expected a refusal, but the call succeeded");
}
beforeAll(async () => {
  A = await seedStudio("stage-a");
  B = await seedStudio("stage-b");
  otherClientInA = randomUUID();
  await adminQuery(`insert into public.clients (id, studio_id, name) values ($1, $2, 'Client other-a')`, [
    otherClientInA,
    A.studioId,
  ]);
  visitA = await seedSession(A);
  visitB = await seedSession(B);
});
afterAll(async () => {
  await closePool();
});
describe("0232: labelling a visit photo", () => {
  it("existing and new photos start UNLABELLED", async () => {
    const img = await image(A, A.clientId, { sessionId: visitA.sessionId });
    expect(await stageOf(img)).toBeNull();
  });
  it("an active practitioner sets before, changes it to after, and clears it", async () => {
    const img = await image(A, A.clientId, { sessionId: visitA.sessionId });
    expect((await userQuery(A.userId, STAGE, [img, A.clientId, "before"])).rows[0].id).toBe(img);
    expect(await stageOf(img)).toBe("before");
    await userQuery(A.userId, STAGE, [img, A.clientId, "after"]);
    expect(await stageOf(img)).toBe("after");
    await userQuery(A.userId, STAGE, [img, A.clientId, null]);
    expect(await stageOf(img)).toBeNull();
  });
  it("a treatment-AREA photo of the visit can be labelled too", async () => {
    const img = await image(A, A.clientId, { sessionId: visitA.sessionId, blockId: visitA.blockId });
    await userQuery(A.userId, STAGE, [img, A.clientId, "after"]);
    expect(await stageOf(img)).toBe("after");
  });
  it("the existing note and archive commands still work on a labelled photo", async () => {
    const img = await image(A, A.clientId, { sessionId: visitA.sessionId });
    await userQuery(A.userId, STAGE, [img, A.clientId, "before"]);
    expect((await userQuery(A.userId, NOTE, [img, A.clientId, "synthetic note"])).rows[0].id).toBe(img);
    expect((await userQuery(A.userId, ARCHIVE, [img, A.clientId])).rows[0].id).toBe(img);
    expect(await stageOf(img), "archiving does not rewrite the label").toBe("before");
  });
});
describe("0232: only 'before' or 'after', only on a visit photo", () => {
  it("the command refuses any other value and writes nothing", async () => {
    const img = await image(A, A.clientId, { sessionId: visitA.sessionId });
    for (const bad of ["during", "BEFORE", ""]) {
      const r = await refusal(userQuery(A.userId, STAGE, [img, A.clientId, bad]));
      expect(r.code, bad).toBe(CHECK_VIOLATION);
    }
    expect(await stageOf(img)).toBeNull();
  });
  it("the column CHECK refuses it even on a direct admin UPDATE", async () => {
    const img = await image(A, A.clientId, { sessionId: visitA.sessionId });
    const r = await refusal(
      adminQuery(`update public.treatment_images set capture_stage = 'during' where id = $1`, [img]),
    );
    expect(r.code).toBe(CHECK_VIOLATION);
    expect(await stageOf(img)).toBeNull();
  });
  it("a CLIENT-scoped photo (no visit) cannot carry a stage; clearing it is a no-op", async () => {
    const img = await image(A, A.clientId);
    const r = await refusal(userQuery(A.userId, STAGE, [img, A.clientId, "before"]));
    expect(r.code).toBe(CHECK_VIOLATION);
    expect(r.message).toMatch(/Only a photo from a visit can be marked before or after\./);
    expect(await stageOf(img)).toBeNull();
    expect((await userQuery(A.userId, STAGE, [img, A.clientId, null])).rows[0].id).toBe(img);
  });
  it("a signed-in practitioner cannot bypass the command with a direct UPDATE", async () => {
    const img = await image(A, A.clientId, { sessionId: visitA.sessionId });
    const r = await refusal(
      userQuery(A.userId, `update public.treatment_images set capture_stage = 'before' where id = $1`, [img]),
    );
    expect(r.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await stageOf(img)).toBeNull();
  });
});
describe("0232: every wrong target or actor gets NULL and changes nothing", () => {
  it("an archived photo", async () => {
    const img = await image(A, A.clientId, { sessionId: visitA.sessionId });
    await userQuery(A.userId, ARCHIVE, [img, A.clientId]);
    expect((await userQuery(A.userId, STAGE, [img, A.clientId, "before"])).rows[0].id).toBeNull();
    expect(await stageOf(img)).toBeNull();
  });
  it("the right photo paired with ANOTHER client's id", async () => {
    const img = await image(A, A.clientId, { sessionId: visitA.sessionId });
    expect((await userQuery(A.userId, STAGE, [img, otherClientInA, "before"])).rows[0].id).toBeNull();
    expect(await stageOf(img)).toBeNull();
  });
  it("a practitioner of ANOTHER studio, even for a client-scoped photo (no scope disclosed)", async () => {
    const visit = await image(A, A.clientId, { sessionId: visitA.sessionId });
    const clientScoped = await image(A, A.clientId);
    expect((await userQuery(B.userId, STAGE, [visit, A.clientId, "before"])).rows[0].id).toBeNull();
    expect((await userQuery(B.userId, STAGE, [clientScoped, A.clientId, "before"])).rows[0].id).toBeNull();
    expect(await stageOf(visit)).toBeNull();
    const own = await image(B, B.clientId, { sessionId: visitB.sessionId });
    expect((await userQuery(B.userId, STAGE, [own, B.clientId, "after"])).rows[0].id).toBe(own);
  });
  it("a DEACTIVATED practitioner of the same studio (active positive control first)", async () => {
    const member = await seedMember(A, "stage-deact");
    const img = await image(A, A.clientId, { sessionId: visitA.sessionId });
    expect((await userQuery(member.userId, STAGE, [img, A.clientId, "before"])).rows[0].id).toBe(img);
    await adminQuery(`update public.practitioners set active = false where id = $1`, [member.practitionerId]);
    expect((await userQuery(member.userId, STAGE, [img, A.clientId, "after"])).rows[0].id).toBeNull();
    expect(await stageOf(img)).toBe("before");
  });
  it("a RECEPTIONIST of the same studio (no practitioners row)", async () => {
    const userId = randomUUID();
    await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [
      userId,
      `stage-recept-${userId.slice(0, 8)}@harness.local`,
    ]);
    await adminQuery(
      `insert into public.studio_receptionists (studio_id, user_id, display_name, active)
       values ($1, $2, 'Synthetic Front Desk', true)`,
      [A.studioId, userId],
    );
    const img = await image(A, A.clientId, { sessionId: visitA.sessionId });
    expect((await userQuery(userId, STAGE, [img, A.clientId, "before"])).rows[0].id).toBeNull();
    expect(await stageOf(img)).toBeNull();
  });
  it("anon cannot even call it (EXECUTE revoked)", async () => {
    const r = await refusal(asRole("anon", (q) => q(STAGE, [randomUUID(), randomUUID(), null])));
    expect(r.code).toBe(INSUFFICIENT_PRIVILEGE);
  });
});
describe("0232: a LEGACY finalized or void session refuses cleanly (0159 retired finalization)", () => {
  for (const status of ["finalized", "void"] as const) {
    it(`a photo on a ${status} session gets NULL, unchanged, and never raises`, async () => {
      const visit = await seedSession(A);
      const img = await image(A, A.clientId, { sessionId: visit.sessionId });
      expect((await userQuery(A.userId, STAGE, [img, A.clientId, "before"])).rows[0].id).toBe(img);
      await seedLegacyRecordStatus(visit.sessionId, status);
      expect((await userQuery(A.userId, STAGE, [img, A.clientId, "after"])).rows[0].id).toBeNull();
      expect((await userQuery(A.userId, STAGE, [img, A.clientId, null])).rows[0].id).toBeNull();
      expect(await stageOf(img)).toBe("before");
    });
  }
});
describe("0232: privilege matrix", () => {
  it("authenticated only; anon and service_role cannot execute; definer with empty search_path", async () => {
    const r = await adminQuery(
      `select has_function_privilege('authenticated', p.oid, 'EXECUTE') auth_x,
              has_function_privilege('anon', p.oid, 'EXECUTE') anon_x,
              has_function_privilege('service_role', p.oid, 'EXECUTE') svc_x,
              p.prosecdef, array_to_string(p.proconfig, ',') cfg
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'set_treatment_image_capture_stage'`,
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({
      auth_x: true,
      anon_x: false,
      svc_x: false,
      prosecdef: true,
      cfg: 'search_path=""',
    });
  });
});
describe("0490: gallery and visit labels agree", () => {
  const details = `select public.set_treatment_image_details($1,$2,'Stored title','Stored note','Cheek','left','2026-11-17',$3,null) id`;
  const label = (id: string) => adminQuery(`select capture_stage, gallery_stage, photo_title, practitioner_note
    from public.treatment_images where id = $1`, [id]).then((result) => result.rows[0]);

  it("changes or clears Other through the legacy visit command without touching the other details", async () => {
    const id = await image(A, A.clientId, { sessionId: visitA.sessionId, blockId: visitA.blockId });
    const setDetails = (kind: string) => userQuery(A.userId, details, [id, A.clientId, kind]);
    const setStage = (stage: string | null) => userQuery(A.userId, STAGE, [id, A.clientId, stage]);
    await setDetails("other");
    expect(await label(id)).toMatchObject({ capture_stage: null, gallery_stage: "other" });
    expect((await setStage("before")).rows[0].id).toBe(id);
    expect(await label(id)).toMatchObject({ capture_stage: "before", gallery_stage: null });
    expect((await setStage(null)).rows[0].id).toBe(id);
    expect(await label(id)).toMatchObject({ capture_stage: null, gallery_stage: null });
    await setDetails("other");
    expect((await setStage(null)).rows[0].id).toBe(id);
    expect(await label(id)).toEqual({ capture_stage: null, gallery_stage: null, photo_title: "Stored title", practitioner_note: "Stored note" });
    await setDetails("after");
    expect(await label(id)).toMatchObject({ capture_stage: "after", gallery_stage: null });
  });

  it("keeps a general photo's gallery label when the legacy visit clear is called", async () => {
    const id = await image(A, A.clientId);
    await userQuery(A.userId, details, [id, A.clientId, "other"]);
    expect((await userQuery(A.userId, STAGE, [id, A.clientId, null])).rows[0].id).toBe(id);
    expect(await label(id)).toMatchObject({ capture_stage: null, gallery_stage: "other" });
  });
});

describe("0490: two people editing one photo never silently overwrite each other", () => {
  const edit = `select public.set_treatment_image_details($1,$2,$3,$4,null,null,null,$5,$6::jsonb) id`;
  const started = (over: Record<string, string | null> = {}) =>
    JSON.stringify({ title: null, note: null, area: null, side: null, taken_on: null, kind: null, ...over });

  it("refuses a stale save on a live photo and keeps the first save, then accepts the value it now holds", async () => {
    const id = await image(A, A.clientId, { sessionId: visitA.sessionId });
    expect((await userQuery(A.userId, edit, [id, A.clientId, "First", "First note", "before", started()])).rows[0].id).toBe(id);
    expect(await refusal(userQuery(A.userId, edit, [id, A.clientId, "Second", null, null, started()]))).toMatchObject({ code: "HN409" });
    const row = () => adminQuery(`select photo_title, practitioner_note, capture_stage from public.treatment_images where id = $1`, [id]).then((r) => r.rows[0]);
    expect(await row()).toEqual({ photo_title: "First", practitioner_note: "First note", capture_stage: "before" });
    const held = started({ title: "First", note: "First note", kind: "before" });
    expect((await userQuery(A.userId, edit, [id, A.clientId, "Second", null, null, held])).rows[0].id).toBe(id);
    expect(await row()).toEqual({ photo_title: "Second", practitioner_note: null, capture_stage: null });
  });

  it("refuses a stale save when the note alone was changed through the note editor", async () => {
    const id = await image(A, A.clientId);
    await userQuery(A.userId, NOTE, [id, A.clientId, "Colleague note"]);
    expect(await refusal(userQuery(A.userId, edit, [id, A.clientId, "Title", null, null, started()]))).toMatchObject({ code: "HN409" });
  });

  it("starts an archived photo from its original label, then compares its gallery annotation", async () => {
    const visit = await seedSession(A);
    const id = await image(A, A.clientId, { sessionId: visit.sessionId });
    await userQuery(A.userId, STAGE, [id, A.clientId, "before"]);
    await userQuery(A.userId, NOTE, [id, A.clientId, "Chart note"]);
    await seedLegacyRecordStatus(visit.sessionId, "finalized");
    const first = started({ kind: "before" });
    expect((await userQuery(A.userId, edit, [id, A.clientId, "Gallery", null, null, first])).rows[0].id).toBe(id);
    expect(await refusal(userQuery(A.userId, edit, [id, A.clientId, "Stale", null, null, first]))).toMatchObject({ code: "HN409" });
    expect((await userQuery(A.userId, edit, [id, A.clientId, "Next", null, null, started({ title: "Gallery" })])).rows[0].id).toBe(id);
  });

  it("another studio gets null, not a stale-save answer that would reveal the photo", async () => {
    const id = await image(A, A.clientId);
    expect((await userQuery(B.userId, edit, [id, A.clientId, "Probe", null, null, started({ title: "Guess" })])).rows[0].id).toBeNull();
  });
});

describe("0490: gallery annotations on archived session photos", () => {
  const annotate = `select public.set_treatment_image_details($1,$2,'Gallery view',$3,'Cheek','left','2026-11-17','other',null) id`;
  const gallery = `select photo_title, gallery_note, gallery_stage, photo_taken_on::text
    from public.treatment_photo_gallery_details where image_id = $1`;

  it.each(["finalized", "void"] as const)("keeps the %s photo and session byte-for-byte unchanged", async (status) => {
    const visit = await seedSession(A);
    const img = await image(A, A.clientId, { sessionId: visit.sessionId, blockId: visit.blockId });
    await userQuery(A.userId, NOTE, [img, A.clientId, "Original clinical note"]);
    await userQuery(A.userId, STAGE, [img, A.clientId, "before"]);
    await seedLegacyRecordStatus(visit.sessionId, status);

    const original = () => adminQuery(`select to_jsonb(t) photo, to_jsonb(s) chart from public.treatment_images t
      join public.sessions s on s.id = t.session_id where t.id = $1`, [img]).then((result) => result.rows[0]);
    const before = await original();
    expect(before).toMatchObject({ photo: { practitioner_note: "Original clinical note", capture_stage: "before",
      session_id: visit.sessionId, session_block_id: visit.blockId }, chart: { record_status: status } });

    const practitioner = await seedMember(A, "archived-photo-gallery");
    expect((await userQuery(practitioner.userId, annotate, [img, A.clientId, "Gallery note\nNew line"])).rows[0].id).toBe(img);
    expect((await userQuery(A.userId, gallery, [img])).rows).toEqual([{ photo_title: "Gallery view", gallery_note: "Gallery note\nNew line",
      gallery_stage: "other", photo_taken_on: "2026-11-17" }]);
    expect((await userQuery(B.userId, gallery, [img])).rows).toEqual([]);
    expect((await userQuery(B.userId, annotate, [img, A.clientId, "Wrong studio"])).rows[0].id).toBeNull();
    expect((await userQuery(A.userId, annotate, [img, otherClientInA, "Wrong client"])).rows[0].id).toBeNull();
    await adminQuery(`update public.practitioners set active = false where id = $1`, [practitioner.practitionerId]);
    expect((await userQuery(practitioner.userId, gallery, [img])).rows).toEqual([]);
    expect((await userQuery(practitioner.userId, annotate, [img, A.clientId, "Inactive"])).rows[0].id).toBeNull();

    await expect(userQuery(A.userId, `update public.treatment_photo_gallery_details set gallery_note = 'Direct write' where image_id = $1`, [img]))
      .rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
    expect((await userQuery(A.userId, annotate, [img, A.clientId, "Edited gallery note"])).rows[0].id).toBe(img);
    expect((await userQuery(A.userId, gallery, [img])).rows[0].gallery_note).toBe("Edited gallery note");
    expect(await original()).toEqual(before);
  });
});
describe("0232: direct INSERT cannot retain a label without a visit", () => {
  for (const role of ["postgres", "service_role"] as const) {
    for (const stage of ["before", "after"] as const) {
      it(`${role}: normalises a sessionless ${stage} INSERT, preserves a visit label, and still cleans UPDATE`, async () => {
        const probe = async (query: UserQuery) => {
          async function insert(sessionId: string | null) {
            const id = randomUUID();
            const result = await query(
              `insert into public.treatment_images
                 (id, studio_id, client_id, session_id, storage_bucket,
                  storage_path, content_type, size_bytes, uploaded_by, capture_stage)
               values ($1,$2,$3,$4,'treatment-images',$5,'image/jpeg',1024,$6,$7)
               returning id, session_id, capture_stage`,
              [id, A.studioId, A.clientId, sessionId,
                `${A.studioId}/${A.clientId}/${id}.jpg`, A.practitionerId, stage],
            );
            expect(result.rowCount).toBe(1);
            return result.rows[0];
          }
          const client = await insert(null);
          expect(client).toEqual({ id: client.id, session_id: null, capture_stage: null });
          const visit = await insert(visitA.sessionId);
          expect(visit).toEqual({ id: visit.id, session_id: visitA.sessionId, capture_stage: stage });
          const updated = await query(
            `update public.treatment_images set capture_stage = $1 where id = $2
             returning session_id, capture_stage`, [stage, client.id],
          );
          expect(updated.rows).toEqual([{ session_id: null, capture_stage: null }]);
        };
        if (role === "service_role") {
          await asRole("service_role", probe);
        } else {
          await probe(adminQuery);
        }
      });
    }
  }
});
describe("0232: a photo that loses its visit loses its label (and the visit delete succeeds)", () => {
  it("label → hard-delete the session → session_id and capture_stage are both NULL; the other visit's photo is untouched", async () => {
    const doomed = await seedSession(A);
    const kept = await seedSession(A);
    const goes = await image(A, A.clientId, doomed);
    const stays = await image(A, A.clientId, kept);
    expect((await userQuery(A.userId, STAGE, [goes, A.clientId, "before"])).rows[0].id).toBe(goes);
    expect((await userQuery(A.userId, STAGE, [stays, A.clientId, "after"])).rows[0].id).toBe(stays);
    expect(await stageOf(goes)).toBe("before");
    await adminQuery("delete from public.sessions where id = $1", [doomed.sessionId]);
    expect((await adminQuery("select count(*)::int n from public.sessions where id = $1", [doomed.sessionId])).rows[0].n).toBe(0);
    const after = (
      await adminQuery(`select session_id, capture_stage, deleted_at from public.treatment_images where id = $1`, [goes])
    ).rows[0];
    expect(after).toEqual({ session_id: null, capture_stage: null, deleted_at: null });
    const control = (
      await adminQuery(`select session_id, capture_stage from public.treatment_images where id = $1`, [stays])
    ).rows[0];
    expect(control).toEqual({ session_id: kept.sessionId, capture_stage: "after" });
  });
  it("an unlabelled photo of a deleted visit is simply client-scoped (nothing to clear, nothing refused)", async () => {
    const doomed = await seedSession(A);
    const plain = await image(A, A.clientId, doomed);
    await adminQuery("delete from public.sessions where id = $1", [doomed.sessionId]);
    const row = (await adminQuery(`select session_id, capture_stage from public.treatment_images where id = $1`, [plain])).rows[0];
    expect(row).toEqual({ session_id: null, capture_stage: null });
  });
  it("the trigger function is not callable by any API role", async () => {
    const r = await adminQuery(
      `select has_function_privilege('authenticated', p.oid, 'EXECUTE') auth_x,
              has_function_privilege('anon', p.oid, 'EXECUTE') anon_x,
              has_function_privilege('service_role', p.oid, 'EXECUTE') svc_x
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'treatment_images_clear_stage_without_session'`,
    );
    expect(r.rows).toEqual([{ auth_x: false, anon_x: false, svc_x: false }]);
  });
});
