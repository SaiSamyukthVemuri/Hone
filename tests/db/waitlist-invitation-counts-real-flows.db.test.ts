import { createHash, randomBytes } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it } from "vitest";
import { InvitationBookingSummary } from "@/components/waitlist/invitation-booking-summary";
import { buildInvitationBookingSummary, periodStart } from "@/lib/waitlist/invitation-booking-summary";
import { loadCommandCounts, loadOutcomeCounts } from "@/lib/waitlist/invitation-booking-summary-read";
import { adminQuery, adminTx, closePool, seedStudio } from "./helpers/harness";
import { restAs } from "./helpers/rest-as";

afterAll(async () => {
  await closePool();
});

const q = async <T = any>(text: string, params: unknown[] = []): Promise<T[]> => (await adminQuery(text, params)).rows as T[];
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const secret = () => randomBytes(32).toString("hex");
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

async function studio(label: string) {
  const s = await seedStudio(`wcf-${label}`);
  await q(`update auth.users set email_confirmed_at = now() where id = $1`, [s.userId]);
  const svc = await q(
    `insert into public.services (studio_id,name,default_duration_minutes,active,modality) values ($1,'Consultation',30,true,'consultation') returning id`,
    [s.studioId],
  );
  for (let d = 0; d < 7; d += 1) {
    await q(
      `insert into public.studio_availability_default (studio_id,day_of_week,is_open,open_time,close_time,practitioner_id) values ($1,$2,true,'08:00','20:00',null)`,
      [s.studioId, d],
    );
  }
  await q(`select * from public.open_new_client_waitlist_admission_round($1,$2,20)`, [s.studioId, s.userId]);
  return { ...s, serviceId: svc[0].id as string, nextDay: 3 };
}
type S = Awaited<ReturnType<typeof studio>>;

/** A free start on a day of its own, so no two visits of a studio meet. */
async function slot(s: S): Promise<string> {
  const c = await q<{ c: string }>(`select c from public.public_booking_slot_candidates($1,$2::date,30) c`, [s.studioId, day(s.nextDay++)]);
  expect(c.length).toBeGreaterThan(0);
  return c[Math.floor(c.length / 2)].c;
}

async function person(s: S, label: string) {
  const email = `wcf-${label}-${s.studioId.slice(0, 8)}@example.com`;
  const e = await q(`select * from public.create_practitioner_waitlist_entry($1,$2,'Prospect',$3,null,null)`, [s.studioId, s.userId, email]);
  expect(e[0].result).toBe("created");
  return { entryId: e[0].entry_id as string, email };
}
type P = Awaited<ReturnType<typeof person>>;

async function invite(s: S, p: P) {
  const a = await q(`select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,null,72,1000)`, [s.studioId, s.userId, p.entryId, s.serviceId, day(1), day(29)]);
  expect(a[0].result).toBe("admitted");
  return { id: a[0].invitation_id as string, token: a[0].raw_token as string };
}

async function prove(token: string): Promise<string> {
  const b = await q(`select * from public.begin_waitlist_invitation_proof($1,20)`, [token]);
  return (await q(`select * from public.complete_waitlist_invitation_proof($1,$2)`, [token, b[0].raw_challenge]))[0].raw_capability;
}

async function bookWithLink(s: S, p: P, token: string) {
  const cancelToken = secret();
  const r = await q(
    `select * from public.redeem_and_book_waitlist_invitation($1,$2,$3,null,'Prospect',$4,'+15555550123',null,$5,$6::timestamptz,$7,false,null,null)`,
    [token, await prove(token), s.studioId, p.email, s.serviceId, await slot(s), sha256(cancelToken)],
  );
  expect(r[0].result).toBe("created_and_converted");
  return { id: r[0].appointment_id as string, cancelToken };
}
type Visit = Awaited<ReturnType<typeof bookWithLink>>;

async function clientMoves(s: S, v: Visit): Promise<Visit> {
  const cancelToken = secret();
  const r = await q(`select * from public.reschedule_appointment_v3($1,$2,$3::timestamptz,$4,false,null)`, [v.id, sha256(v.cancelToken), await slot(s), sha256(cancelToken)]);
  expect(r[0].result).toBe("success");
  expect(r[0].new_appointment_id).not.toBe(v.id);
  return { id: r[0].new_appointment_id, cancelToken };
}

async function clientCancels(v: Visit) {
  const r = await q(
    `select * from public.public_cancel_appointment_with_token($1,null,null,null,false,false,encode(extensions.digest(E'\\n---\\n','sha256'),'hex'))`,
    [sha256(v.cancelToken)],
  );
  expect(r[0].result).toBe("cancelled");
}

/** What the owner's page reads and shows, through the API with the owner's own session. */
async function ownerPage(s: S) {
  const now = Date.now();
  const since = periodStart(now);
  const db = restAs(s.userId);
  const [command, outcomes] = [await loadCommandCounts(db, s.studioId, since), await loadOutcomeCounts(db, s.studioId, since, new Date(now).toISOString())];
  const summary = buildInvitationBookingSummary({ periodStartIso: since, command, outcomes });
  const html = renderToStaticMarkup(createElement(InvitationBookingSummary, { summary, timeZone: "America/Toronto" }));
  const shown = (key: string) => html.match(new RegExp(`data-row="${key}"[\\s\\S]*?data-value="([^"]*)"`))?.[1];
  return { command, outcomes, summary, html, shown };
}
const counts = (invitationsTotal: number, peopleInvited: number, bookedLinkedLive: number, bookedThenCancelled: number, convertedUnlinked: number) =>
  ({ invitationsTotal, peopleInvited, bookedLinkedLive, bookedThenCancelled, convertedUnlinked });

describe("the owner's counts after the real waitlist commands", () => {
  it("replacing an invitation is two invitations to one person, and only the second one booked", async () => {
    const s = await studio("replace");
    const p = await person(s, "a");
    const first = await invite(s, p);
    const r = await q(`select * from public.replace_waitlist_invitation($1,$2,$3,$4)`, [s.studioId, s.userId, p.entryId, first.id]);
    expect(r[0].result).toBe("replaced");
    await bookWithLink(s, p, r[0].raw_token);
    const page = await ownerPage(s);
    expect(page.command).toEqual(counts(2, 1, 1, 0, 0));
    expect(page.outcomes).toMatchObject({ total: 2, linkUsed: 1, released: 1 });
  });

  it("an invitation from a confirmed batch counts like any other, and a person still waiting in the batch does not count", async () => {
    const s = await studio("batch");
    const people = [await person(s, "a"), await person(s, "b")];
    const b = await q(
      `select * from public.create_waitlist_invitation_batch($1,$2,gen_random_uuid(),$3,$4,$5,$6,null,72,0,0,true)`,
      [s.studioId, s.userId, people.map((p) => p.entryId), s.serviceId, day(1), day(29)],
    );
    expect(b[0].result).toBe("created");
    const claimed = await q(`select * from public.claim_waitlist_batch_items(1,1,600,$1,$2)`, [b[0].batch_id, s.userId]);
    expect(claimed).toHaveLength(1);
    const p = people.find((x) => x.entryId === claimed[0].entry_id) as P;
    const a = await q(`select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,null,72,null,$7)`, [s.studioId, s.userId, p.entryId, s.serviceId, day(1), day(29), claimed[0].item_id]);
    expect(a[0].result).toBe("admitted");
    await bookWithLink(s, p, a[0].raw_token);
    expect((await ownerPage(s)).command).toEqual(counts(1, 1, 1, 0, 0));
    await q(`update public.waitlist_invitation_batch_items set state = 'skipped', reason_class = 'test_cleanup' where batch_id = $1 and state = 'pending'`, [b[0].batch_id]);
  });

  it("a visit the client moves twice stays one booking, and becomes cancelled only when the last one is cancelled", async () => {
    const s = await studio("move");
    const p = await person(s, "a");
    const v = await bookWithLink(s, p, (await invite(s, p)).token);
    const last = await clientMoves(s, await clientMoves(s, v));
    expect((await ownerPage(s)).command).toEqual(counts(1, 1, 1, 0, 0));
    await clientCancels(last);
    expect((await ownerPage(s)).command).toEqual(counts(1, 1, 0, 1, 0));
  });

  it("a visit the studio moves keeps its row and stays one booking", async () => {
    const s = await studio("staff");
    const p = await person(s, "a");
    const v = await bookWithLink(s, p, (await invite(s, p)).token);
    const before = (await q(`select starts_at, ends_at, practitioner_id from public.appointments where id = $1`, [v.id]))[0];
    const r = await q(
      `select * from public.move_appointment_core('practitioner',$1,$2,$3,$4,$5,$6,$7::timestamptz,false)`,
      [v.id, s.studioId, s.practitionerId, before.practitioner_id, before.starts_at, before.ends_at, await slot(s)],
    );
    expect(r[0]).toMatchObject({ result: "moved", appointment_id: v.id });
    expect((await ownerPage(s)).command).toEqual(counts(1, 1, 1, 0, 0));
  });

  it("an invitation used without a recorded booking link is shown apart, and one the studio closed unbooked is not a booking at all", async () => {
    const s = await studio("nolink");
    const a = await person(s, "a");
    const token = (await invite(s, a)).token;
    const red = await q(`select * from public.redeem_new_client_waitlist_invitation_verified($1,$2)`, [token, await prove(token)]);
    expect(red[0].result).toBe("redeemed");
    const c = await q(`select * from public.find_or_create_client_for_booking($1,$2,'Prospect',null)`, [s.studioId, a.email]);
    const wl = await q(`select * from public.create_waitlist_public_appointment($1,$2,$3,$4::timestamptz,$5,$6,null,null)`, [s.studioId, c[0].client_id, s.serviceId, await slot(s), secret(), a.entryId]);
    expect(wl[0].result).toBe("created_and_converted");

    const b = await person(s, "b");
    const used = (await invite(s, b)).token;
    await q(`select * from public.redeem_new_client_waitlist_invitation_verified($1,$2)`, [used, await prove(used)]);
    expect((await q(`select public.close_unbooked_new_client_waitlist_invitation($1,$2,$3) as r`, [s.studioId, b.entryId, s.userId]))[0].r).toBe("closed");

    const page = await ownerPage(s);
    expect(page.command).toEqual(counts(2, 2, 0, 0, 1));
    expect(page.shown("link-used")).toBe("2");
    expect(page.shown("attribution-unavailable")).toBe("1");
    expect(page.shown("link-used-other")).toBe("1");
  });

  it("a person who declined and was then booked by the studio is a declined invitation, not a booking through it", async () => {
    const s = await studio("declined");
    const p = await person(s, "a");
    const { token } = await invite(s, p);
    const d = await q(`select * from public.decline_waitlist_invitation_with_answers($1,$2,'Too early','Evenings')`, [token, await prove(token)]);
    expect(d[0].result).toBe("declined");
    const c = await q(`insert into public.clients (studio_id,name,email) values ($1,'Prospect',$2) returning id`, [s.studioId, p.email]);
    const start = await slot(s);
    const appt = await q(
      `insert into public.appointments (studio_id,client_id,service_id,starts_at,ends_at,duration_minutes,status) values ($1,$2,$3,$4::timestamptz,$4::timestamptz + interval '30 minutes',30,'confirmed') returning id`,
      [s.studioId, c[0].id, s.serviceId, start],
    );
    const fu = await q(`select id from public.waitlist_followups where entry_id = $1`, [p.entryId]);
    expect((await q(`select * from public.link_waitlist_followup_appointment($1,$2,$3,$4)`, [s.studioId, s.userId, fu[0].id, appt[0].id]))[0].result).toBe("booked");
    const page = await ownerPage(s);
    expect(page.command).toEqual(counts(1, 1, 0, 0, 0));
    expect(page.shown("declined")).toBe("1");
  });

  it("the page shows the figures, they add up, and without the command it says Not available", async () => {
    const s = await studio("page");
    const kept = await person(s, "a");
    await bookWithLink(s, kept, (await invite(s, kept)).token);
    const gone = await person(s, "b");
    await clientCancels(await bookWithLink(s, gone, (await invite(s, gone)).token));
    await invite(s, await person(s, "c"));

    const page = await ownerPage(s);
    expect(page.summary).toMatchObject({ invitationsSent: 3, peopleInvited: 3, bookingUnavailable: false, inconsistent: false });
    expect([page.shown("link-used"), page.shown("booked"), page.shown("booked-cancelled"), page.shown("open"), page.shown("other")]).toEqual(["2", "1", "1", "1", "0"]);
    expect(page.html).not.toContain("Not available");
    expect(page.html).not.toContain("wcf-");

    const rename = (from: string, to: string) =>
      adminTx(async (run) => {
        await run(`alter function public.${from}(uuid, timestamptz, timestamptz) rename to ${to}`);
        await run(`notify pgrst, 'reload schema'`);
      });
    await rename("waitlist_invitation_booking_counts", "waitlist_invitation_booking_counts_away");
    try {
      const without = await ownerPage(s);
      expect(without.command).toBeNull();
      expect(without.shown("booked")).toBe("unavailable");
      expect(without.shown("link-used")).toBe("2");
      expect(without.html).toContain("Booking figures: Not available");
    } finally {
      await rename("waitlist_invitation_booking_counts_away", "waitlist_invitation_booking_counts");
      await expect.poll(async () => (await ownerPage(s)).command, { timeout: 15_000 }).not.toBeNull();
    }
  });
});
