// 0599: create a studio with its agreement, invite its owner once, and let that owner accept exactly what they saw.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedMember, seedStudio, userQuery, type SeededStudio } from "./helpers/harness";
import { accept, accepted, agreements, create, created, day, details, mail, OPERATOR, person, terms } from "./helpers/studio-offers";

afterAll(closePool);
const op = [OPERATOR.id, OPERATOR.email];
const one = async (sql: string, p: unknown[] = []) => (await adminQuery(sql, p)).rows[0];
const count = async (sql: string, p: unknown[] = []) => (await one("select count(*)::int as n from " + sql, p)).n as number;
const offers = async (user: string) => (await userQuery(user, "select public.my_studio_offers() as r")).rows[0].r as Record<string, unknown>[];
const send = async (studio: string, agreement: string, after: string | null, to: string, second = false) =>
  (await one("select public.send_studio_offer($1,$2,$3,$4,$5,$6,$7) as r", [studio, agreement, after, mail(to), second, ...op])).r;
const claim = async (id: string | null) => (await one("select public.claim_studio_message($1) as r", [id])).r;
const finish = async (m: { id: string; lease: string }, outcome: string, error: string | null = null) =>
  (await one("select public.finish_studio_message($1,$2,$3,'re_test',$4) as r", [m.id, m.lease, outcome, error])).r;
const messages = async (studio: string) =>
  (await adminQuery("select * from public.hone_studio_messages where studio_id=$1 order by created_at", [studio])).rows;
const invitation = (studio: string) => one("select * from public.pending_invitations where studio_id=$1 order by created_at desc, id desc limit 1", [studio]);

describe("drafts", () => {
  const save = async (id: string, revision: number, form: object) =>
    (await one("select public.save_studio_draft($1,$2,$3,$4,$5) as r", [id, revision, form, ...op])).r;

  it("saves, refuses an older tab, and creates and sends nothing", async () => {
    const id = randomUUID();
    const before = await count("public.hone_studio_messages");
    expect(await save(id, 0, { name: "First" })).toEqual({ status: "saved", revision: 1 });
    expect(await save(id, 1, { name: "Second" })).toEqual({ status: "saved", revision: 2 });
    expect(await save(id, 1, { name: "Old tab" })).toEqual({ status: "changed" });
    expect((await one("select form, studio_id from public.hone_studio_drafts where id=$1", [id]))).toEqual({ form: { name: "Second" }, studio_id: null });
    expect(await count("public.hone_studio_messages")).toBe(before);
    expect((await one("select public.discard_studio_draft($1,$2,$3) as r", [id, ...op])).r).toBe("discarded");
    expect((await save(id, 2, {})).status).toBe("discarded");
  });
});

describe("create", () => {
  it("makes the studio, its country, its agreement, one invitation and one message together", async () => {
    const s = await created();
    expect(await one("select j.payment_country, j.payment_currency, s.onboarding_v2_enabled from public.studios s join public.studio_payment_jurisdictions j on j.studio_id=s.id where s.id=$1", [s.studio]))
      .toEqual({ payment_country: "CA", payment_currency: "cad", onboarding_v2_enabled: true });
    expect(await agreements(s.studio)).toMatchObject([{ version: 1, state: "sent", plan: "studio", arrangement: "complimentary", free_ends_at: null, basis: null }]);
    expect(await invitation(s.studio)).toMatchObject({ email: s.owner, role: "owner", status: "pending", display_name: "Test Owner" });
    expect(await messages(s.studio)).toMatchObject([{ state: "pending", recipient: s.owner, attempts: 0 }]);
    expect(await one("select internal_notes, region from public.hone_studio_accounts where studio_id=$1", [s.studio])).toEqual({ internal_notes: "Private to Hone", region: "BC" });
    expect(await count("public.admin_action_events where studio_id=$1 and actor_email=$2", [s.studio, OPERATOR.email])).toBe(2);
  });

  it("a second click returns the first studio", async () => {
    const d = details(), draft = randomUUID();
    const first = await create(d, { draft });
    const again = await create(d, { draft });
    expect(again).toEqual({ status: "already_created", studio_id: first.studio_id });
    expect(await count("public.studios where owner_email=$1", [d.owner_email])).toBe(1);
    expect(await count("public.hone_studio_messages where recipient=$1", [d.owner_email])).toBe(1);
  });

  it("two clicks at the same moment make one studio", async () => {
    const d = details(), draft = randomUUID();
    const both = await Promise.all([create(d, { draft }), create(d, { draft })]);
    expect(both.map((r) => r.status).sort()).toEqual(["already_created", "created"]);
    expect(await count("public.studios where owner_email=$1", [d.owner_email])).toBe(1);
  });

  it("creates without sending: no invitation and no message until the operator sends", async () => {
    const s = await created(details(), { send: false });
    expect(await agreements(s.studio)).toMatchObject([{ state: "draft", sent_at: null }]);
    expect(await count("public.pending_invitations where studio_id=$1", [s.studio])).toBe(0);
    expect(await offers(await person(s.owner))).toEqual([]);
    expect((await send(s.studio, s.agreement, null, s.owner)).status).toBe("queued");
    expect(await agreements(s.studio)).toMatchObject([{ state: "sent" }]);
  });

  it("asks before a second studio for the same owner, and keeps the draft", async () => {
    const first = await created();
    const d = details({ owner_email: first.owner }), draft = randomUUID();
    const refused = await create(d, { draft });
    expect(refused).toEqual({ status: "needs_confirmation", revision: 1 });
    expect(await count("public.studios where slug=$1", [d.slug])).toBe(0);
    expect((await create(d, { draft, revision: 1, second: true })).status).toBe("created");
  });

  describe("while the owner can still pay an ordinary Checkout", () => {
    const checkout = async (email: string) => {
      const user = await person(email);
      return (await one("select public.claim_hone_signup($1,'solo','First studio','Test owner','CA') as a", [user])).a.id as string;
    };
    const ended = (attempt: string) => adminQuery("update public.hone_signup_attempts set last_activity_at=now()-interval '36 minutes' where id=$1", [attempt]);

    it("creates nothing, also when one more studio is confirmed, and keeps the draft for later", async () => {
      const d = details(), draft = randomUUID();
      const attempt = await checkout(String(d.owner_email));
      for (const c of [{ draft }, { draft, revision: 1, second: true }, { draft, revision: 1, send: false }])
        expect(await create(d, c)).toEqual({ status: "checkout_open", revision: 1 });
      expect(await count("public.studios where slug=$1", [d.slug])).toBe(0);
      await ended(attempt);
      expect((await create(d, { draft, revision: 1 })).status).toBe("needs_confirmation");
      expect((await create(d, { draft, revision: 1, second: true })).status).toBe("created");
    });

    it("sends no invitation for a studio that was made before it, and the studio stays", async () => {
      const s = await created(details(), { send: false });
      const attempt = await checkout(s.owner);
      expect(await send(s.studio, s.agreement, null, s.owner, true)).toEqual({ status: "checkout_open" });
      expect(await count("public.pending_invitations where studio_id=$1", [s.studio])).toBe(0);
      expect(await agreements(s.studio)).toMatchObject([{ state: "draft" }]);
      await ended(attempt);
      expect((await send(s.studio, s.agreement, null, s.owner, true)).status).toBe("queued");
    });

    it("a Checkout and a studio started at the same moment never both go through", async () => {
      for (let i = 0; i < 5; i++) {
        const d = details();
        const user = await person(String(d.owner_email));
        const [studio, signup] = await Promise.all([
          create(d), one("select public.claim_hone_signup($1,'solo','First studio','Test owner','CA') as a", [user])]);
        expect([studio.status === "created", signup.a.state === "open"].filter(Boolean)).toHaveLength(1);
      }
    });
  });

  it("refuses a taken address and leaves nothing behind", async () => {
    const first = details();
    await created(first);
    const d = details({ slug: first.slug });
    expect((await create(d)).status).toBe("slug_taken");
    expect(await count("public.studios where owner_email=$1", [d.owner_email])).toBe(0);
  });

  it("refuses a last free day in the past and a message to somebody else", async () => {
    await expect(create(details(), { terms: terms({ arrangement: "free_until", free_through: await day(-1) }) })).rejects.toThrow(/free_through_past/);
    await expect(adminQuery("select public.create_studio_from_draft($1,0,$2,'{}',$3,$4,$5,false,$6,$7)",
      [randomUUID(), randomUUID(), { ...details(), expected_go_live: null }, terms(), mail("other@example.test"), ...op])).rejects.toThrow(/recipient_is_not_the_owner/);
  });

  it("the last free day counts in full by the studio's own clock", async () => {
    const through = await day(30);
    const s = await created(details(), { terms: terms({ arrangement: "free_until", free_through: through }) });
    const r = await one("select (free_ends_at at time zone 'America/Vancouver')::text as ends, ($2::date + 1)::text || ' 00:00:00' as midnight, grace_days from public.hone_studio_agreements where studio_id=$1", [s.studio, through]);
    expect(r.ends).toBe(r.midnight);
    expect(r.grace_days).toBe(7);
  });
});

describe("accept", () => {
  it("shows the offer only to the invited, confirmed address, and records what was accepted", async () => {
    const s = await created();
    const stranger = await person(randomUUID() + "@example.test"), unconfirmed = await person(s.owner, false);
    expect(await offers(stranger)).toEqual([]);
    expect(await offers(unconfirmed)).toEqual([]);
    expect(await accept(unconfirmed, s.agreement)).toEqual({ status: "none" });
    expect(await accept(stranger, s.agreement)).toEqual({ status: "none" });
    await adminQuery("delete from auth.users where id=$1", [unconfirmed]);

    const owner = await person(s.owner);
    expect(await offers(owner)).toMatchObject([{ studio_id: s.studio, status: "open", agreement_id: s.agreement, statement: { sentences: ["No payment is needed."] } }]);
    expect(JSON.stringify(await offers(owner))).not.toContain("Private to Hone");
    expect(await accept(owner, s.agreement)).toMatchObject({ status: "accepted", studio_id: s.studio });
    expect((await agreements(s.studio))[0]).toMatchObject({ state: "accepted", basis: "owner_accepted", accepted_by: owner, accepted_email: s.owner,
      terms_version: (await one("select public.current_terms_version() as v")).v });
    expect(await count("public.practitioners where studio_id=$1 and user_id=$2 and role='owner' and active", [s.studio, owner])).toBe(1);
    expect(await accept(owner, s.agreement)).toEqual({ status: "accepted", studio_id: s.studio, again: true });
    expect(await count("public.practitioners where studio_id=$1", [s.studio])).toBe(1);
    expect(await offers(owner)).toMatchObject([{ status: "accepted" }]);
  });

  it("two clicks at the same moment accept once", async () => {
    const s = await created();
    const owner = await person(s.owner);
    const both = await Promise.all([accept(owner, s.agreement), accept(owner, s.agreement)]);
    expect(both.map((r) => r.status)).toEqual(["accepted", "accepted"]);
    expect(await count("public.practitioners where studio_id=$1", [s.studio])).toBe(1);
  });

  it("gives a custom number of receptionists, once", async () => {
    const s = await accepted(details(), { terms: terms({ plan: "solo", practitioner_limit: 2, receptionist_limit: 2, list_price_minor: 4900 }) });
    expect((await one("select public.front_desk_seat_limit($1) as n", [s.studio])).n).toBe(2);
    const studio = await accepted();
    expect((await one("select public.front_desk_seat_limit($1) as n", [studio.studio])).n).toBe(1);
  });

  it("an expired or withdrawn invitation opens nothing, and sending again repairs it", async () => {
    const s = await created();
    const owner = await person(s.owner);
    await adminQuery("update public.pending_invitations set expires_at=now()-interval '1 minute' where studio_id=$1", [s.studio]);
    expect(await offers(owner)).toEqual([expect.not.objectContaining({ statement: expect.anything() })]);
    expect((await offers(owner))[0].status).toBe("expired");
    expect(await accept(owner, s.agreement)).toEqual({ status: "expired" });
    const m = await claim(s.message);
    await finish(m, "sent");
    expect((await send(s.studio, s.agreement, s.message, s.owner)).status).toBe("queued");
    expect((await offers(owner))[0].status).toBe("open");
    expect((await one("select public.withdraw_studio_invitation($1,$2,$3,$4) as r", [s.studio, s.agreement, ...op])).r).toBe("withdrawn");
    expect((await offers(owner))[0].status).toBe("withdrawn");
    expect(await accept(owner, s.agreement)).toEqual({ status: "withdrawn" });
    expect((await messages(s.studio)).map((x) => x.state)).toEqual(["sent", "failed"]);
  });
});

describe("change an offer before it is accepted", () => {
  const revise = async (studio: string, base: string, d: object, t: object, send: object | null) =>
    (await one("select public.revise_studio_offer($1,$2,$3,$4,$5,false,null,$6,$7) as r", [studio, base, d, t, send, ...op])).r;

  it("the old version cannot be accepted, also from a page that was already open", async () => {
    const d = details();
    const s = await created(d);
    const owner = await person(s.owner);
    const r = await revise(s.studio, s.agreement, { ...d, expected_go_live: null }, terms({ plan: "solo", practitioner_limit: 1, receptionist_limit: 0, list_price_minor: 4900 }), mail(s.owner));
    expect(r.status).toBe("revised");
    expect(await accept(owner, s.agreement)).toEqual({ status: "changed" });
    expect((await offers(owner))[0]).toMatchObject({ status: "open", version: 2 });
    expect((await messages(s.studio)).map((x) => [x.state, x.error_code])).toEqual([["failed", "replaced"], ["pending", null]]);
    expect((await accept(owner, r.agreement_id)).status).toBe("accepted");
    expect((await agreements(s.studio)).map((a) => a.state)).toEqual(["superseded", "accepted"]);
  });

  it("a corrected address stops the old one", async () => {
    const d = details();
    const s = await created(d);
    const wrong = await person(s.owner);
    const right = "right-" + randomUUID() + "@example.test";
    const r = await revise(s.studio, s.agreement, { ...d, owner_email: right, expected_go_live: null }, terms(), mail(right));
    expect(await accept(wrong, r.agreement_id)).toEqual({ status: "withdrawn" });
    expect(await offers(wrong)).toEqual([expect.not.objectContaining({ statement: expect.anything() })]);
    expect(await count("public.practitioners where studio_id=$1", [s.studio])).toBe(0);
    expect((await accept(await person(right), r.agreement_id)).status).toBe("accepted");
  });

  it("refuses an older screen and a studio that has its owner", async () => {
    const d = details();
    const s = await created(d);
    expect((await revise(s.studio, randomUUID(), d, terms(), null)).status).toBe("changed");
    await accept(await person(s.owner), s.agreement);
    expect((await revise(s.studio, s.agreement, d, terms(), null)).status).toBe("changed");
  });
});

describe("free access after acceptance", () => {
  const extend = async (studio: string, base: string, t: object) =>
    (await one("select public.extend_free_access($1,$2,$3,'Agreed by phone',$4,$5) as r", [studio, base, t, ...op])).r;

  it("is extended or made complimentary, never shortened or reduced", async () => {
    const s = await accepted(details(), { terms: terms({ arrangement: "free_until", free_through: await day(30) }) });
    const until = async (n: number) => terms({ arrangement: "free_until", free_through: await day(n) });
    expect(await extend(s.studio, s.agreement, await until(20))).toEqual({ status: "not_better" });
    expect(await extend(s.studio, s.agreement, { ...(await until(60)), practitioner_limit: 2 })).toEqual({ status: "not_better" });
    expect((await agreements(s.studio)).map((a) => a.state)).toEqual(["accepted"]);
    const longer = await extend(s.studio, s.agreement, await until(60));
    expect(longer.status).toBe("extended");
    expect((await extend(s.studio, s.agreement, await until(90))).status).toBe("changed");
    const forever = await extend(s.studio, longer.agreement_id, terms());
    expect((await agreements(s.studio)).map((a) => [a.state, a.basis])).toEqual([["superseded", "owner_accepted"], ["superseded", "improved_by_hone"], ["accepted", "improved_by_hone"]]);
    expect((await extend(s.studio, forever.agreement_id, terms())).status).toBe("not_free_until");
    const mine = async (user: string) => (await userQuery(user, "select public.my_hone_agreement($1) as r", [s.studio])).rows[0].r;
    expect(await mine(s.user)).toMatchObject({ arrangement: "complimentary", new_work_stops_at: null, practitioner_limit: 3, practitioner_used: 1, receptionist_limit: 1, receptionist_used: 0 });
    expect(await mine(await person(randomUUID() + "@example.test"))).toBeNull();
    expect(await mine((await seedMember({ studioId: s.studio } as SeededStudio, "colleague")).userId)).toBeNull();
  });
});

describe("the invitation message", () => {
  it("one worker sends it, and a late answer changes nothing", async () => {
    const s = await created();
    const [a, b] = await Promise.all([claim(s.message), claim(s.message)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const m = a ?? b;
    expect(m).toMatchObject({ id: s.message, recipient: s.owner, payload: { subject: "Your studio" } });
    expect(await finish({ id: m.id, lease: randomUUID() }, "failed")).toBeNull();
    expect(await finish(m, "sent")).toBe("sent");
    expect(await finish(m, "failed")).toBeNull();
    expect((await messages(s.studio))[0]).toMatchObject({ state: "sent", provider_id: "re_test", attempts: 1 });
  });

  it("a second click on send again, or an old tab, sends nothing", async () => {
    const s = await created();
    expect((await send(s.studio, s.agreement, s.message, s.owner)).status).toBe("in_progress");
    await finish(await claim(s.message), "sent");
    const both = await Promise.all([send(s.studio, s.agreement, s.message, s.owner), send(s.studio, s.agreement, s.message, s.owner)]);
    expect(both.map((r) => r.status).sort()).toEqual(["changed", "queued"]);
    expect(await messages(s.studio)).toHaveLength(2);
  });

  it("without an answer it is uncertain, no worker repeats it, and a person retries it under the same key", async () => {
    const s = await created();
    await claim(s.message);
    await adminQuery("update public.hone_studio_messages set lease_until=now()-interval '1 second' where id=$1", [s.message]);
    expect(await claim(s.message)).toBeNull();
    expect((await messages(s.studio))[0]).toMatchObject({ state: "uncertain", error_code: "no_answer" });
    expect(await send(s.studio, s.agreement, s.message, s.owner)).toEqual({ status: "queued", message_id: s.message });
    expect(await finish(await claim(s.message), "uncertain")).toBe("uncertain");
    await adminQuery("update public.hone_studio_messages set first_attempt_at=now()-interval '24 hours' where id=$1", [s.message]);
    expect((await send(s.studio, s.agreement, s.message, s.owner)).message_id).not.toBe(s.message);
  });

  it("a passing fault is tried again later, six times at most", async () => {
    const s = await created();
    for (let i = 1; i <= 6; i++) expect(await finish(await claim(s.message), "retry", "http_503")).toBe(i < 6 ? "pending" : "failed");
    expect(await claim(s.message)).toBeNull();
  });
});

describe("who may do what", () => {
  it("no browser role reads a table or runs an operator command, and the terms never change", async () => {
    const s = await accepted();
    for (const t of ["hone_studio_drafts", "hone_studio_accounts", "hone_studio_agreements", "hone_studio_messages"]) {
      await expect(userQuery(s.user, "select * from public." + t)).rejects.toMatchObject({ code: "42501" });
      await expect(asRole("service_role", (q) => q("delete from public." + t))).rejects.toMatchObject({ code: "42501" });
    }
    await expect(userQuery(s.user, "select public.accept_studio_offer($1,$2)", [s.user, s.agreement])).rejects.toMatchObject({ code: "42501" });
    await expect(userQuery(s.user, "select * from public.hone_studio_subscriptions()")).rejects.toMatchObject({ code: "42501" });
    expect((await asRole("service_role", (q) => q("select * from public.hone_studio_subscriptions($1)", [s.studio]))).rows).toEqual([]);
    await expect(adminQuery("update public.hone_studio_agreements set practitioner_limit=50 where id=$1", [s.agreement])).rejects.toThrow(/never change/);
    await expect(adminQuery("update public.hone_studio_agreements set accepted_email='x@example.test' where id=$1", [s.agreement])).rejects.toThrow(/acceptance never changes/);
    await expect(adminQuery("delete from public.hone_studio_agreements where id=$1", [s.agreement])).rejects.toThrow(/never deleted/);
  });

  it("a studio that was here before has no row, no message and no agreement", async () => {
    const old = await seedStudio("before-agreements");
    for (const t of ["hone_studio_accounts", "hone_studio_agreements", "hone_studio_messages"])
      expect(await count("public." + t + " where studio_id=$1", [old.studioId])).toBe(0);
    expect((await userQuery(old.userId, "select public.my_hone_agreement($1) as r", [old.studioId])).rows[0].r).toBeNull();
  });

  it("no new column is one the money list of 0214 and 0570 would have to know", async () => {
    expect(await count("information_schema.columns where table_schema='public' and table_name like 'hone_studio_%' and (column_name in ('currency','stripe_account_id') or column_name like '%\\_cents')")).toBe(0);
  });

  it("the way back refuses while an agreement exists", async () => {
    await created();
    const down = readFileSync("supabase/rollbacks/0599_studio_agreements.down.sql", "utf8");
    await expect(adminQuery(down)).rejects.toThrow(/take 0600 back first|agreements or drafts exist/);
    await adminQuery("rollback");
  });
});
