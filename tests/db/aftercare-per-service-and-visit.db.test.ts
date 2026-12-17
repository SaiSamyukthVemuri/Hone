import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";

let studio: SeededStudio;
let other: SeededStudio;
let serviceId: string;

const hash = () => createHash("sha256").update(randomUUID()).digest("hex");

let slot = 0;
async function appointment(status = "completed"): Promise<string> {
  const startsAt = new Date(Date.UTC(2026, 7, 10, 0, 0) + slot++ * 3_600_000);
  const endsAt = new Date(startsAt.getTime() + 30 * 60_000);
  const r = await adminQuery(
    `insert into public.appointments
       (id, studio_id, practitioner_id, client_id, service_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
     values (gen_random_uuid(),$1,$2,$3,$4,$5::timestamptz,$6::timestamptz,30,$7,$8) returning id`,
    [studio.studioId, studio.practitionerId, studio.clientId, serviceId, startsAt.toISOString(), endsAt.toISOString(), status, hash()],
  );
  return r.rows[0].id as string;
}

const setOverride = (appt: string, text: string | null, skip: boolean, actor = studio.practitionerId, studioId = studio.studioId) =>
  adminQuery(`select public.set_postcare_visit_override($1,$2,$3,$4,$5) as r`, [appt, studioId, actor, text, skip]).then((q) => q.rows[0].r as string);

const visit = async (appt: string) =>
  (await adminQuery(`select postcare_override_text, postcare_skipped_at is not null as skipped from public.appointments where id=$1`, [appt])).rows[0];

beforeAll(async () => {
  studio = await seedStudio("aftercare-0511");
  other = await seedStudio("aftercare-0511-other");
  const svc = await adminQuery(
    `insert into public.services (id, studio_id, name, default_duration_minutes, price_cents, active)
     values ($1,$2,'Treatment',30,0,true) returning id`,
    [randomUUID(), studio.studioId],
  );
  serviceId = svc.rows[0].id as string;
});
afterAll(async () => {
  for (const s of [studio, other]) if (s) await adminQuery(`delete from public.studios where id=$1`, [s.studioId]);
  await closePool();
});

describe("0511 aftercare per service and per visit", () => {
  it("adds every new setting as empty, so existing services and visits keep today's aftercare", async () => {
    const appt = await appointment();
    const s = await adminQuery(`select postcare_aftercare_text, postcare_auto_send from public.services where id=$1`, [serviceId]);
    expect(s.rows[0]).toEqual({ postcare_aftercare_text: null, postcare_auto_send: null });
    expect(await visit(appt)).toEqual({ postcare_override_text: null, skipped: false });
  });

  it("rejects blank or oversized service text", async () => {
    await expect(adminQuery(`update public.services set postcare_aftercare_text='   ' where id=$1`, [serviceId])).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery(`update public.services set postcare_aftercare_text=repeat('a',5001) where id=$1`, [serviceId])).rejects.toMatchObject({ code: "23514" });
    await adminQuery(`update public.services set postcare_aftercare_text='Service care.', postcare_auto_send=true where id=$1`, [serviceId]);
  });

  it("never holds both a visit text and a skip", async () => {
    const appt = await appointment();
    await expect(
      adminQuery(`update public.appointments set postcare_override_text='x', postcare_skipped_at=now() where id=$1`, [appt]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("only the service role can call the visit command", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(
        asRole(role, (q) => q(`select public.set_postcare_visit_override($1,$2,$3,null,false)`, [randomUUID(), studio.studioId, studio.practitionerId])),
      ).rejects.toMatchObject({ code: "42501" });
    }
    const r = await asRole("service_role", (q) =>
      q(`select public.set_postcare_visit_override($1,$2,$3,null,false) as r`, [randomUUID(), studio.studioId, studio.practitionerId]));
    expect(r.rows[0].r).toBe("not_found");
  });

  it("saves, replaces and clears a visit's own text, and skip clears the text", async () => {
    const appt = await appointment();
    expect(await setOverride(appt, "  Just for today.  ", false)).toBe("saved");
    expect(await visit(appt)).toEqual({ postcare_override_text: "Just for today.", skipped: false });
    expect(await setOverride(appt, null, true)).toBe("saved");
    expect(await visit(appt)).toEqual({ postcare_override_text: null, skipped: true });
    expect(await setOverride(appt, "", false)).toBe("saved");
    expect(await visit(appt)).toEqual({ postcare_override_text: null, skipped: false });
    expect(await setOverride(appt, "text", true)).toBe("invalid");
    expect(await setOverride(appt, "a".repeat(5001), false)).toBe("too_long");
  });

  it("refuses another studio's staff, an inactive member, and another studio's visit", async () => {
    const appt = await appointment();
    expect(await setOverride(appt, "x", false, other.practitionerId)).toBe("not_authorized");
    expect(await setOverride(appt, "x", false, other.practitionerId, other.studioId)).toBe("not_found");
    const member = await seedMember(studio, "aftercare-0511-member");
    await adminQuery(`update public.practitioners set active=false where id=$1`, [member.practitionerId]);
    expect(await setOverride(appt, "x", false, member.practitionerId)).toBe("not_authorized");
    expect(await visit(appt)).toEqual({ postcare_override_text: null, skipped: false });
  });

  it("refuses once aftercare was sent or while a send is in flight", async () => {
    const sent = await appointment();
    await adminQuery(`update public.appointments set postcare_email_sent_at=now() where id=$1`, [sent]);
    expect(await setOverride(sent, "late", false)).toBe("already_sent");
    const inFlight = await appointment();
    await adminQuery(`update public.appointments set postcare_email_claimed_at=now() where id=$1`, [inFlight]);
    expect(await setOverride(inFlight, "late", false)).toBe("in_flight");
    await adminQuery(`update public.appointments set postcare_email_claimed_at=now() - interval '6 minutes' where id=$1`, [inFlight]);
    expect(await setOverride(inFlight, "after a stale claim", false)).toBe("saved");
  });

  it("gives back an automatic claim for a skipped visit without recording a failure", async () => {
    const appt = await appointment();
    const claim = await adminQuery(`select * from public.claim_postcare_send($1,$2,$3,false)`, [appt, studio.studioId, studio.practitionerId]);
    expect(claim.rows[0].result).toBe("claimed");
    const token = claim.rows[0].claimed_at as Date;
    const release = (at: Date, studioId = studio.studioId) =>
      adminQuery(`select public.release_postcare_claim($1,$2,$3) as r`, [appt, studioId, at]).then((q) => q.rows[0].r as string);
    const row = async () =>
      (await adminQuery(`select postcare_email_claimed_at, postcare_email_send_attempts, postcare_email_failed_at, postcare_email_last_error, postcare_email_sent_at from public.appointments where id=$1`, [appt])).rows[0];
    expect(await release(new Date(token.getTime() + 1))).toBe("stale_claim");
    expect(await release(token, other.studioId)).toBe("not_found");
    expect((await row()).postcare_email_claimed_at).not.toBeNull();
    expect(await release(token)).toBe("released");
    expect(await row()).toEqual({ postcare_email_claimed_at: null, postcare_email_send_attempts: 0, postcare_email_failed_at: null, postcare_email_last_error: null, postcare_email_sent_at: null });
    expect(await release(token)).toBe("stale_claim");
    expect(await setOverride(appt, "editable again", false)).toBe("saved");
  });

  it("only the service role can give back a claim", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(
        asRole(role, (q) => q(`select public.release_postcare_claim($1,$2,now())`, [randomUUID(), studio.studioId])),
      ).rejects.toMatchObject({ code: "42501" });
    }
  });
});
