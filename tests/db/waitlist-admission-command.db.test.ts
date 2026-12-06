import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, closePool, seedMember, seedStudio } from "./helpers/harness";
import { isConsultationService } from "@/lib/booking/consultation";

afterAll(async () => {
  await closePool();
});

const ADMIT = `select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,$7,$8,1000)`;
const START = "2026-10-01";
const END = "2026-10-31";

type Seeded = { studioId: string; userId: string };

let n = 0;
const email = (l: string) => `${l}-${Date.now()}-${n++}@harness.local`;

async function seedService(studioId: string, label = "svc"): Promise<string> {
  const res = await adminQuery(
    `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
     values ($1,$2,30,true,'consultation') returning id`,
    [studioId, `${label}-${n++} Consultation`],
  );
  return res.rows[0].id;
}

async function openRound(
  studio: { studioId: string; userId: string },
  allowance: number,
): Promise<string> {
  const res = await adminQuery(
    `select * from public.open_new_client_waitlist_admission_round($1,$2,$3)`,
    [studio.studioId, studio.userId, allowance],
  );
  expect(res.rows[0].result, "the fixture must actually open a round").toBe("opened");
  expect(res.rows[0].round_id).not.toBeNull();
  return res.rows[0].round_id as string;
}

async function closeRound(
  studio: { studioId: string; userId: string },
  expected = "closed",
): Promise<void> {
  const res = await adminQuery(
    `select public.close_new_client_waitlist_admission_round($1,$2) as result`,
    [studio.studioId, studio.userId],
  );
  expect(res.rows[0].result).toBe(expected);
}

async function roundOf(invitationId: string): Promise<string | null> {
  const res = await adminQuery(
    `select admission_round_id from public.new_client_waitlist_invitations where id = $1`,
    [invitationId],
  );
  return (res.rows[0]?.admission_round_id as string | null) ?? null;
}

async function seedWaiting(studio: { studioId: string; userId: string }, label: string) {
  const res = await adminQuery(
    `select * from public.create_practitioner_waitlist_entry($1,$2,$3,$4,null,null)`,
    [studio.studioId, studio.userId, "Prospect", email(label)],
  );
  expect(res.rows[0].result).toBe("created");
  return res.rows[0].entry_id as string;
}

async function statusOf(entryId: string) {
  const res = await adminQuery(
    `select status, claimed_at, claimed_by_practitioner_id, invited_at
       from public.new_client_waitlist_entries where id = $1`,
    [entryId],
  );
  return res.rows[0];
}

async function expectStillWaiting(entryId: string) {
  expect(await statusOf(entryId)).toEqual({
    status: "waiting",
    claimed_at: null,
    claimed_by_practitioner_id: null,
    invited_at: null,
  });
}

async function invitationCount(entryId: string): Promise<number> {
  const res = await adminQuery(
    `select count(*)::int as n from public.new_client_waitlist_invitations where entry_id = $1`,
    [entryId],
  );
  return res.rows[0].n;
}

async function declineAsRecipient(rawToken: string): Promise<void> {
  const begun = await adminQuery(
    `select * from public.begin_waitlist_invitation_proof($1, 30)`,
    [rawToken],
  );
  expect(begun.rows[0].result).toBe("challenge_issued");

  const completed = await adminQuery(
    `select * from public.complete_waitlist_invitation_proof($1,$2)`,
    [rawToken, begun.rows[0].raw_challenge],
  );
  expect(completed.rows[0].result).toBe("verified");

  const declined = await adminQuery(
    `select * from public.decline_new_client_waitlist_invitation($1,$2)`,
    [rawToken, completed.rows[0].raw_capability],
  );
  expect(declined.rows[0].result).toBe("declined");
}

async function redeemAsRecipient(rawToken: string): Promise<void> {
  const begun = await adminQuery(
    `select * from public.begin_waitlist_invitation_proof($1, 30)`,
    [rawToken],
  );
  expect(begun.rows[0].result).toBe("challenge_issued");
  const completed = await adminQuery(
    `select * from public.complete_waitlist_invitation_proof($1,$2)`,
    [rawToken, begun.rows[0].raw_challenge],
  );
  expect(completed.rows[0].result).toBe("verified");
  const redeemed = await adminQuery(
    `select * from public.redeem_new_client_waitlist_invitation_verified($1,$2)`,
    [rawToken, completed.rows[0].raw_capability],
  );
  expect(redeemed.rows[0].result).toBe("redeemed");
}

const ELIGIBILITY_FIXTURES: readonly {
  label: string;
  active: boolean;
  modality: string | null;
  name: string;
  eligible: boolean;
}[] = [
  { label: "active consultation modality", active: true, modality: "consultation", name: "Laser", eligible: true },
  { label: "inactive consultation modality", active: false, modality: "consultation", name: "Laser", eligible: false },
  { label: "active treatment modality", active: true, modality: "treatment", name: "Laser", eligible: false },
  { label: "treatment modality, named consultation", active: true, modality: "treatment", name: "Consultation follow-up", eligible: false },
  { label: "null modality, named consultation", active: true, modality: null, name: "New Client Consultation", eligible: true },
  { label: "empty modality, named consultation", active: true, modality: "", name: "new client CONSULTATION", eligible: true },
  { label: "blank modality, named consultation", active: true, modality: "   ", name: "Consultation", eligible: true },
  { label: "null modality, not named", active: true, modality: null, name: "Laser", eligible: false },
  { label: "padded mixed-case modality", active: true, modality: "  CONSULTATION  ", name: "Laser", eligible: true },
  { label: "inactive, null modality, named", active: false, modality: null, name: "Consultation", eligible: false },
  { label: "inactive treatment", active: false, modality: "treatment", name: "Laser", eligible: false },
];

describe("new-client service eligibility is enforced by the database", () => {
  it("the TypeScript predicate and the database agree on every fixture", async () => {
    for (const f of ELIGIBILITY_FIXTURES) {
      const ts = f.active === true && isConsultationService({ modality: f.modality, name: f.name });
      const db = await adminQuery(
        `select public.service_is_bookable_by_new_client($1,$2,$3) as ok`,
        [f.active, f.modality, f.name],
      );
      expect(ts, `${f.label}: the fixture's expectation must match TypeScript`).toBe(f.eligible);
      expect(db.rows[0].ok, `${f.label}: the database must agree with TypeScript`).toBe(ts);
    }
  });

  const JS_TRIMMED = [
    0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680,
    0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
    0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
  ] as const;
  const JS_NOT_TRIMMED = [0x200b, 0x0085, 0x180e] as const;

  it("the SQL trim class is EXACTLY what JavaScript trims, character by character", async () => {
    for (const cp of [...JS_TRIMMED, ...JS_NOT_TRIMMED]) {
      const ch = String.fromCodePoint(cp);
      const modality = `${ch}consultation${ch}`;
      const hex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;

      const ts = isConsultationService({ modality, name: "Laser" });
      const db = await adminQuery(
        `select public.service_is_bookable_by_new_client(true, $1, 'Laser') as ok`,
        [modality],
      );
      expect(db.rows[0].ok, `${hex}: the database must agree with JavaScript trim()`).toBe(ts);

      const trimmedByJs = modality.trim() === "consultation";
      expect(trimmedByJs, `${hex}: JS_TRIMMED membership must match .trim()`).toBe(
        (JS_TRIMMED as readonly number[]).includes(cp),
      );
      expect(ts, `${hex}: eligibility follows the trim`).toBe(trimmedByJs);
    }
  });

  it("a trimmed-to-empty modality falls back to the NAME, in both engines", async () => {
    for (const cp of JS_TRIMMED) {
      const ch = String.fromCodePoint(cp);
      const hex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
      const ts = isConsultationService({ modality: ch, name: "New Client Consultation" });
      const db = await adminQuery(
        `select public.service_is_bookable_by_new_client(true, $1, 'New Client Consultation') as ok`,
        [ch],
      );
      expect(ts, `${hex}: a whitespace-only modality is empty to JavaScript`).toBe(true);
      expect(db.rows[0].ok, `${hex}: and must be empty to PostgreSQL too`).toBe(true);
    }
    const guard = await adminQuery(
      `select public.service_is_bookable_by_new_client(true, 'treatment', 'New Client Consultation') as ok`,
    );
    expect(guard.rows[0].ok, "modality precedence must survive the trim repair").toBe(false);
  });

  const UNICODE_VECTORS: readonly { label: string; modality: string | null; name: string }[] = [
    { label: "lowercase ascii modality", modality: "consultation", name: "Laser" },
    { label: "uppercase ascii modality", modality: "CONSULTATION", name: "Laser" },
    { label: "mixed-case ascii modality", modality: "CoNsUlTaTiOn", name: "Laser" },
    { label: "U+0130 dotted capital I", modality: "CONSULTATİON", name: "Laser" },
    { label: "U+0130 in the NAME", modality: null, name: "CONSULTATİON" },
    { label: "dotless i U+0131", modality: "consultatıon", name: "Laser" },
    { label: "dotless i in the NAME", modality: null, name: "Consultatıon" },
    { label: "decomposed i + U+0307", modality: "consultati̇on", name: "Laser" },
    { label: "decomposed in the NAME", modality: null, name: "Consultati̇on" },
    { label: "accented u", modality: "consültation", name: "Laser" },
    { label: "accented in the NAME", modality: null, name: "Consültation" },
    { label: "full-width I", modality: "CONSULTATＩON", name: "Laser" },
    { label: "full-width whole token", modality: "ｃｏｎｓｕｌｔａｔｉｏｎ", name: "Laser" },
    { label: "kelvin sign prefix", modality: "KCONSULTATION", name: "Laser" },
    { label: "unicode around an intact token", modality: null, name: "日本 CONSULTATION テ" },
    { label: "emoji around an intact token", modality: null, name: "✨ New Client Consultation ✨" },
    { label: "unicode inside the token", modality: null, name: "Consułtation" },
    { label: "cyrillic lookalike o", modality: null, name: "Cоnsultation" },
    { label: "explicit treatment, consultation name", modality: "treatment", name: "New Client Consultation" },
    { label: "explicit TREATMENT upper, consultation name", modality: "TREATMENT", name: "Consultation" },
    { label: "NBSP-only modality, consultation name", modality: " ", name: "New Client Consultation" },
    { label: "ZWSP-only modality (JS does NOT trim)", modality: "​", name: "New Client Consultation" },
  ];

  it("SQL classification equals the canonical JavaScript predicate on every Unicode vector", async () => {
    for (const v of UNICODE_VECTORS) {
      for (const active of [true, false]) {
        const ts = active === true && isConsultationService({ modality: v.modality, name: v.name });
        const db = await adminQuery(
          `select public.service_is_bookable_by_new_client($1,$2,$3) as ok`,
          [active, v.modality, v.name],
        );
        expect(
          db.rows[0].ok,
          `${v.label} (active=${active}): SQL must decide exactly as JavaScript`,
        ).toBe(ts);
      }
    }
    const nullActive = await adminQuery(
      `select public.service_is_bookable_by_new_client(null,'consultation','Laser') as ok`,
    );
    expect(nullActive.rows[0].ok).not.toBe(true);
  });

  it("the vector set actually exercises both verdicts", async () => {
    const yes = UNICODE_VECTORS.filter((v) =>
      isConsultationService({ modality: v.modality, name: v.name }),
    ).length;
    expect(yes, "some vectors must be consultations").toBeGreaterThanOrEqual(4);
    expect(UNICODE_VECTORS.length - yes, "and some must not be").toBeGreaterThanOrEqual(8);
  });

  it("classification does not move under a hostile collation", async () => {
    const hostile = await adminQuery(
      `select lower(E'CONSULTATİON' collate "tr-TR-x-icu") = 'consultation' as lower_says_yes,
              lower(E'CONSULTATION'  collate "tr-TR-x-icu") = 'consultation' as lower_says_no,
              public.service_is_bookable_by_new_client(true, E'CONSULTATİON' collate "tr-TR-x-icu", 'Laser') as fold_dotted,
              public.service_is_bookable_by_new_client(true, E'CONSULTATION' collate "tr-TR-x-icu", 'Laser')  as fold_plain`,
    );
    const r = hostile.rows[0];
    expect(r.lower_says_yes, "lower() under tr-TR calls U+0130 a consultation").toBe(true);
    expect(isConsultationService({ modality: "CONSULTATİON", name: "Laser" })).toBe(false);
    expect(r.lower_says_no, "lower() under tr-TR refuses a plain ASCII CONSULTATION").toBe(false);
    expect(isConsultationService({ modality: "CONSULTATION", name: "Laser" })).toBe(true);
    expect(r.fold_dotted, "the fold must not be swayed by the collation").toBe(false);
    expect(r.fold_plain).toBe(true);
  });

  it("the trim repair did not touch active or tenancy strictness", async () => {
    const inactive = await adminQuery(
      `select public.service_is_bookable_by_new_client(false, 'consultation', 'Laser') as ok`,
    );
    expect(inactive.rows[0].ok).toBe(false);
    const nullActive = await adminQuery(
      `select public.service_is_bookable_by_new_client(null, 'consultation', 'Laser') as ok`,
    );
    expect(nullActive.rows[0].ok, "a null active must fail closed").not.toBe(true);
  });

  it("the fixture table is not trivially one-sided", async () => {
    const yes = ELIGIBILITY_FIXTURES.filter((f) => f.eligible).length;
    const no = ELIGIBILITY_FIXTURES.length - yes;
    expect(yes).toBeGreaterThanOrEqual(3);
    expect(no).toBeGreaterThanOrEqual(3);
  });

  async function admitWithService(
    label: string,
    svc: { active: boolean; modality: string | null; name: string },
    opts: { crossStudio?: boolean; unknownService?: boolean } = {},
  ) {
    const studio = await seedStudio(`elig-${label}`);
    await openRound(studio, 5);
    const owner = opts.crossStudio ? await seedStudio(`elig-other-${label}`) : studio;
    const created = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,$2,30,$3,$4) returning id`,
      [owner.studioId, svc.name, svc.active, svc.modality],
    );
    const serviceId = opts.unknownService
      ? "00000000-0000-0000-0000-0000000000ff"
      : (created.rows[0].id as string);
    const entry = await seedWaiting(studio, `elig-${label}`);
    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, serviceId, START, END, null, 72,
    ]);
    return { studio, entry, row: res.rows[0] };
  }

  async function expectNoAdmissionResidue(studio: { studioId: string }, entryId: string) {
    const state = await adminQuery(
      `select e.status, e.claimed_at, e.claimed_by_practitioner_id, e.invited_at,
              (select count(*)::int from public.new_client_waitlist_invitations i
                where i.entry_id = e.id) as invitations,
              (select public.waitlist_admission_round_consumed(r.id)
                 from public.studio_waitlist_admission_rounds r
                where r.studio_id = e.studio_id and r.closed_at is null) as consumed
         from public.new_client_waitlist_entries e where e.id = $1`,
      [entryId],
    );
    const row = state.rows[0];
    expect(row.status, "the entry must still be waiting").toBe("waiting");
    expect(row.claimed_at, "no partial claim may survive").toBeNull();
    expect(row.claimed_by_practitioner_id).toBeNull();
    expect(row.invited_at).toBeNull();
    expect(Number(row.invitations), "no invitation row may exist").toBe(0);
    expect(Number(row.consumed), "no round allowance may be consumed").toBe(0);
  }

  it("an eligible active consultation in this studio is admitted", async () => {
    const { row } = await admitWithService("ok", {
      active: true, modality: "consultation", name: "New Client Consultation",
    });
    expect(row.result).toBe("admitted");
    expect(row.raw_token).not.toBeNull();
    expect(row.issued_at).not.toBeNull();
  });

  it.each(
    ELIGIBILITY_FIXTURES.filter((f) => !f.eligible).map((f) => [f.label, f] as const),
  )("%s -> invalid_service, and nothing is mutated", async (_label, f) => {
    const { studio, entry, row } = await admitWithService(
      _label.replace(/[^a-z]/gi, "").slice(0, 14),
      { active: f.active, modality: f.modality, name: f.name },
    );
    expect(row.result).toBe("invalid_service");
    expect(row.invitation_id).toBeNull();
    expect(row.raw_token, "no token may be observable").toBeNull();
    expect(row.issued_at).toBeNull();
    expect(row.expires_at).toBeNull();
    await expectNoAdmissionResidue(studio, entry);
  });

  it("an eligible service belonging to ANOTHER studio is refused", async () => {
    const { studio, entry, row } = await admitWithService(
      "cross",
      { active: true, modality: "consultation", name: "Consultation" },
      { crossStudio: true },
    );
    expect(row.result).toBe("invalid_service");
    expect(row.raw_token).toBeNull();
    await expectNoAdmissionResidue(studio, entry);
  });

  it("an unknown service id is refused", async () => {
    const { studio, entry, row } = await admitWithService(
      "unknown",
      { active: true, modality: "consultation", name: "Consultation" },
      { unknownService: true },
    );
    expect(row.result).toBe("invalid_service");
    expect(row.raw_token).toBeNull();
    await expectNoAdmissionResidue(studio, entry);
  });

  it("a service deactivated AFTER selection is refused at mint time", async () => {
    const studio = await seedStudio("elig-deactivated");
    await openRound(studio, 5);
    const svc = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Consultation',30,true,'consultation') returning id`,
      [studio.studioId],
    );
    const entry = await seedWaiting(studio, "deactivated");

    await adminQuery(`update public.services set active = false where id = $1`, [svc.rows[0].id]);

    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, svc.rows[0].id, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("invalid_service");
    await expectNoAdmissionResidue(studio, entry);
  });

  it("refuses AFTER the studio, entry and round decisions, so no precedence moved", async () => {
    const studio = await seedStudio("elig-precedence");
    const other = await seedStudio("elig-precedence-b");
    const bad = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Laser',30,true,'treatment') returning id`,
      [studio.studioId],
    );
    const badService = bad.rows[0].id as string;

    const notMember = await adminQuery(ADMIT, [
      studio.studioId, other.userId, await seedWaiting(studio, "prec-a"), badService, START, END, null, 72,
    ]);
    expect(notMember.rows[0].result).toBe("not_a_member");

    await openRound(studio, 5);
    const notFound = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, studio.clientId, badService, START, END, null, 72,
    ]);
    expect(notFound.rows[0].result).toBe("not_found");

    const noRound = await seedStudio("elig-precedence-c");
    const noRoundSvc = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Laser',30,true,'treatment') returning id`,
      [noRound.studioId],
    );
    const noRoundEntry = await seedWaiting(noRound, "prec-c");
    const refused = await adminQuery(ADMIT, [
      noRound.studioId, noRound.userId, noRoundEntry, noRoundSvc.rows[0].id, START, END, null, 72,
    ]);
    expect(["invalid_service", "no_round_open"]).toContain(refused.rows[0].result);
    await expectNoAdmissionResidue(noRound, noRoundEntry);
  });

  it("a U+0130 service cannot mint an invitation or spend allowance", async () => {
    const studio = await seedStudio("elig-u0130");
    await openRound(studio, 1);
    const svc = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Laser',30,true,$2) returning id`,
      [studio.studioId, "CONSULTATİON"],
    );
    const entry = await seedWaiting(studio, "u0130");

    expect(isConsultationService({ modality: "CONSULTATİON", name: "Laser" })).toBe(false);

    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, svc.rows[0].id, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("invalid_service");
    expect(res.rows[0].invitation_id).toBeNull();
    expect(res.rows[0].raw_token, "no token may reach a caller").toBeNull();
    await expectNoAdmissionResidue(studio, entry);

    const good = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Consultation',30,true,'consultation') returning id`,
      [studio.studioId],
    );
    const next = await seedWaiting(studio, "u0130-next");
    const admitted = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, next, good.rows[0].id, START, END, null, 72,
    ]);
    expect(admitted.rows[0].result, "the refused attempt must not have spent the seat").toBe(
      "admitted",
    );
  });

  it("a plain all-caps CONSULTATION service is still admitted", async () => {
    const studio = await seedStudio("elig-allcaps");
    await openRound(studio, 5);
    const svc = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'LASER',30,true,'CONSULTATION') returning id`,
      [studio.studioId],
    );
    const entry = await seedWaiting(studio, "allcaps");
    expect(isConsultationService({ modality: "CONSULTATION", name: "LASER" })).toBe(true);
    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, svc.rows[0].id, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("admitted");
    expect(res.rows[0].raw_token).not.toBeNull();
  });

  it("the final seat is not spent by an ineligible attempt", async () => {
    const studio = await seedStudio("elig-seat");
    await openRound(studio, 1);
    const good = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Consultation',30,true,'consultation') returning id`,
      [studio.studioId],
    );
    const bad = await adminQuery(
      `insert into public.services (studio_id, name, default_duration_minutes, active, modality)
       values ($1,'Laser',30,true,'treatment') returning id`,
      [studio.studioId],
    );
    const first = await seedWaiting(studio, "seat-a");
    const second = await seedWaiting(studio, "seat-b");

    const refused = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, first, bad.rows[0].id, START, END, null, 72,
    ]);
    expect(refused.rows[0].result).toBe("invalid_service");

    const admitted = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, second, good.rows[0].id, START, END, null, 72,
    ]);
    expect(admitted.rows[0].result, "the refused attempt must not have spent the seat").toBe("admitted");
  });
});

describe("admission returns the database-owned invitation instants", () => {
  const ADMIT_PRECISE = `
    select a.result, a.invitation_id, a.raw_token,
           to_char(a.issued_at,  'YYYY-MM-DD"T"HH24:MI:SS.USOF') as issued_at_us,
           to_char(a.expires_at, 'YYYY-MM-DD"T"HH24:MI:SS.USOF') as expires_at_us,
           a.delivery_email, a.delivery_name
      from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,$7,$8,1000) a`;

  async function admitOne(label: string, ttlHours = 72) {
    const studio = await seedStudio(label);
    await openRound(studio, 5);
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, label);
    const res = await adminQuery(ADMIT_PRECISE, [
      studio.studioId, studio.userId, entry, service, START, END, null, ttlHours,
    ]);
    return { studio, entry, row: res.rows[0] };
  }

  it("returns a non-null issued_at on the admitted path", async () => {
    const { row } = await admitOne("issued-at-present");
    expect(row.result).toBe("admitted");
    expect(row.issued_at_us, "delivery cannot proceed without the stored mint").not.toBeNull();
    expect(row.expires_at_us).not.toBeNull();
    expect(row.raw_token).not.toBeNull();
    expect(row.issued_at_us).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}[+-]\d{2}$/);
    expect(row.expires_at_us).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}[+-]\d{2}$/);
  });

  it("both instants equal the invitation row, at database precision", async () => {
    const { row } = await admitOne("issued-at-matches");
    expect(row.result).toBe("admitted");

    const verdict = await adminQuery(
      `select i.issued_at  = $2::timestamptz as issued_matches,
              i.expires_at = $3::timestamptz as expires_matches,
              i.issued_at < i.expires_at     as mint_precedes_deadline,
              extract(epoch from (i.issued_at  - $2::timestamptz)) as issued_delta,
              extract(epoch from (i.expires_at - $3::timestamptz)) as expires_delta
         from public.new_client_waitlist_invitations i
        where i.id = $1`,
      [row.invitation_id, row.issued_at_us, row.expires_at_us],
    );
    expect(verdict.rows).toHaveLength(1);
    expect(
      verdict.rows[0].issued_matches,
      `returned issued_at differs from the stored row by ${verdict.rows[0].issued_delta}s`,
    ).toBe(true);
    expect(
      verdict.rows[0].expires_matches,
      `returned expires_at differs from the stored row by ${verdict.rows[0].expires_delta}s`,
    ).toBe(true);
    expect(verdict.rows[0].mint_precedes_deadline).toBe(true);
  });

  it("the returned issued_at is the STORED mint, not expires_at minus the TTL", async () => {
    const { row } = await admitOne("issued-at-not-derived");
    expect(row.result).toBe("admitted");

    const shape = await adminQuery(
      `select extract(epoch from ($3::timestamptz - $2::timestamptz)) as returned_ttl_seconds,
              extract(epoch from (i.expires_at - i.issued_at))        as stored_ttl_seconds,
              $2::timestamptz = i.issued_at                           as returned_is_stored_mint,
              $2::timestamptz <> i.expires_at - interval '48 hours'   as not_a_48h_reconstruction
         from public.new_client_waitlist_invitations i
        where i.id = $1`,
      [row.invitation_id, row.issued_at_us, row.expires_at_us],
    );
    expect(Number(shape.rows[0].returned_ttl_seconds)).toBe(72 * 3_600);
    expect(Number(shape.rows[0].stored_ttl_seconds)).toBe(72 * 3_600);
    expect(shape.rows[0].returned_is_stored_mint).toBe(true);
    expect(shape.rows[0].not_a_48h_reconstruction).toBe(true);
  });

  it("honours a non-default TTL in both the row and the returned pair", async () => {
    const res = { rows: [(await admitOne("issued-at-ttl-5", 5)).row] };
    expect(res.rows[0].result).toBe("admitted");

    const shape = await adminQuery(
      `select extract(epoch from ($3::timestamptz - $2::timestamptz)) as returned_ttl_seconds,
              $2::timestamptz = i.issued_at  as issued_matches,
              $3::timestamptz = i.expires_at as expires_matches
         from public.new_client_waitlist_invitations i
        where i.id = $1`,
      [res.rows[0].invitation_id, res.rows[0].issued_at_us, res.rows[0].expires_at_us],
    );
    expect(Number(shape.rows[0].returned_ttl_seconds)).toBe(5 * 3_600);
    expect(shape.rows[0].issued_matches).toBe(true);
    expect(shape.rows[0].expires_matches).toBe(true);
  });

  it("fabricates no instants on any refusal path", async () => {
    const studio = await seedStudio("issued-at-refusals");
    const service = await seedService(studio.studioId);

    const noRound = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, await seedWaiting(studio, "ref-a"), service, START, END, null, 72,
    ]);
    const otherStudio = await seedStudio("issued-at-refusals-b");
    const notMember = await adminQuery(ADMIT, [
      studio.studioId, otherStudio.userId, await seedWaiting(studio, "ref-b"), service, START, END, null, 72,
    ]);
    await openRound(studio, 5);
    const notFound = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, studio.clientId, service, START, END, null, 72,
    ]);

    for (const [label, res] of [
      ["no_round_open", noRound],
      ["not_a_member", notMember],
      ["not_found", notFound],
    ] as const) {
      expect(res.rows[0].result, `${label} must still be the refusal code`).toBe(label);
      expect(res.rows[0].issued_at, `${label} must fabricate no mint`).toBeNull();
      expect(res.rows[0].expires_at, `${label} must fabricate no deadline`).toBeNull();
      expect(res.rows[0].invitation_id).toBeNull();
      expect(res.rows[0].raw_token).toBeNull();
    }
  });

  it("returns the raw token once and stores only its hash", async () => {
    const { row } = await admitOne("issued-at-token-once");
    expect(row.result).toBe("admitted");
    const raw = row.raw_token as string;

    const stored = await adminQuery(
      `select token_hash, token_hash = $2 as stores_raw
         from public.new_client_waitlist_invitations where id = $1`,
      [row.invitation_id, raw],
    );
    expect(stored.rows[0].token_hash).not.toBeNull();
    expect(stored.rows[0].stores_raw, "the raw token must never be persisted").toBe(false);

    const leak = await adminQuery(
      `select count(*)::int as n
         from public.new_client_waitlist_invitations i,
              lateral (select to_jsonb(i) as j) x
        where i.id = $1 and x.j::text like '%' || $2 || '%'`,
      [row.invitation_id, raw],
    );
    expect(Number(leak.rows[0].n), "the raw token appears nowhere in the stored row").toBe(0);
  });
});

describe("admission composes with the durable round contract", () => {
  it("refuses a studio that has never opened a round, and leaves the entry waiting", async () => {
    const studio = await seedStudio("comp-never");
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "never");

    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("no_round_open");
    await expectStillWaiting(entry);
    expect(await invitationCount(entry)).toBe(0);
  });

  it("refuses a studio whose rounds have ALL been closed", async () => {
    const studio = await seedStudio("comp-closed-only");
    await openRound(studio, 5);
    await closeRound(studio);

    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "closedonly");

    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("no_round_open");
    await expectStillWaiting(entry);
    expect(await invitationCount(entry)).toBe(0);
  });

  it("attributes an admission to the round that is OPEN, not the one that came first", async () => {
    const studio = await seedStudio("comp-r1-r2");
    const r1 = await openRound(studio, 5);
    await closeRound(studio);
    const r2 = await openRound(studio, 5);
    expect(r2).not.toBe(r1);

    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "r2");
    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("admitted");
    expect(await roundOf(res.rows[0].invitation_id)).toBe(r2);
  });

  it("does not let a CLOSED round's redeemed history consume the open one", async () => {
    const studio = await seedStudio("comp-history");
    const service = await seedService(studio.studioId);

    const r1 = await openRound(studio, 1);
    const spent = await seedWaiting(studio, "spent");
    const first = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, spent, service, START, END, null, 72,
    ]);
    expect(first.rows[0].result).toBe("admitted");
    expect(await roundOf(first.rows[0].invitation_id)).toBe(r1);

    await redeemAsRecipient(first.rows[0].raw_token);
    await closeRound(studio);

    const r2 = await openRound(studio, 1);
    const next = await seedWaiting(studio, "fresh");
    const second = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, next, service, START, END, null, 72,
    ]);
    expect(second.rows[0].result, "R1's spent seat must not bind R2").toBe("admitted");
    expect(await roundOf(second.rows[0].invitation_id)).toBe(r2);
  });

  it("rotates once the OPEN round is full: the next send is admitted in a fresh round (0324)", async () => {
    const studio = await seedStudio("comp-r2-full");
    const service = await seedService(studio.studioId);

    await openRound(studio, 5);
    await closeRound(studio);

    await openRound(studio, 1);
    const a = await seedWaiting(studio, "r2a");
    const b = await seedWaiting(studio, "r2b");
    const first = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, a, service, START, END, null, 72,
    ]);
    expect(first.rows[0].result).toBe("admitted");

    const second = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, b, service, START, END, null, 72,
    ]);
    expect(second.rows[0].result).toBe("admitted");
    expect(await roundOf(second.rows[0].invitation_id)).not.toBe(await roundOf(first.rows[0].invitation_id));
  });

  it("will not close a round while an offer it authorised is still answerable", async () => {
    const studio = await seedStudio("comp-close-live");
    const service = await seedService(studio.studioId);
    await openRound(studio, 5);
    const entry = await seedWaiting(studio, "live");
    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("admitted");

    await closeRound(studio, "live_offers_outstanding");

    await declineAsRecipient(res.rows[0].raw_token);
    await closeRound(studio);
  });

  it("admits into a round opened AFTER an earlier refusal, with no residue from it", async () => {
    const studio = await seedStudio("comp-reopen");
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "reopen");

    const refused = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(refused.rows[0].result).toBe("no_round_open");
    await expectStillWaiting(entry);

    const round = await openRound(studio, 5);
    const ok = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(ok.rows[0].result).toBe("admitted");
    expect(await roundOf(ok.rows[0].invitation_id)).toBe(round);
  });
});

describe("the happy path is ONE action", () => {
  it("takes a waiting person to invited and returns everything delivery needs", async () => {
    const studio = await seedStudio("admit-ok");
    await openRound(studio, 5);
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "ok");

    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, [1, 3, 5], 72,
    ]);
    const row = res.rows[0];

    expect(row.result).toBe("admitted");
    expect(row.invitation_id).not.toBeNull();
    expect(row.raw_token).toMatch(/^[a-f0-9]{64}$/);
    expect(new Date(row.expires_at).getTime()).toBeGreaterThan(Date.now());
    expect(row.delivery_email).toContain("@harness.local");
    expect(row.delivery_name).toBe("Prospect");

    const after = await statusOf(entry);
    expect(after.status).toBe("invited");
    expect(after.claimed_at).not.toBeNull();
    expect(after.invited_at).not.toBeNull();

    const stored = await adminQuery(
      `select token_hash, scope_service_id, scope_start_date, scope_end_date, scope_allowed_weekdays
         from public.new_client_waitlist_invitations where id = $1`,
      [row.invitation_id],
    );
    expect(stored.rows[0].token_hash).not.toBe(row.raw_token);
    expect(stored.rows[0].scope_service_id).toBe(service);
    expect(stored.rows[0].scope_allowed_weekdays).toEqual([1, 3, 5]);
  });

  it("treats a null weekday set as all-days rather than none", async () => {
    const studio = await seedStudio("admit-alldays");
    await openRound(studio, 5);
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "alldays");

    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("admitted");
    const stored = await adminQuery(
      `select scope_allowed_weekdays from public.new_client_waitlist_invitations where id = $1`,
      [res.rows[0].invitation_id],
    );
    expect(stored.rows[0].scope_allowed_weekdays).toBeNull();
  });

  it("admits an entry already left CLAIMED by the old workflow", async () => {
    const studio = await seedStudio("admit-preclaimed");
    await openRound(studio, 5);
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "preclaimed");

    const claimed = await adminQuery(
      `select public.claim_new_client_waitlist_entry($1,$2,$3) as r`,
      [studio.studioId, entry, studio.userId],
    );
    expect(claimed.rows[0].r).toBe("claimed");

    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("admitted");
    expect((await statusOf(entry)).status).toBe("invited");
  });
});

describe("negative control A — a downstream refusal leaves NO claimed residue", () => {
  it.each([
    ["no round open", async (s: Seeded) => { /* no round */ void s; }, "no_round_open"],
  ])("%s -> %s, and the entry is untouched", async (_label, prepare, expected) => {
    const studio = await seedStudio("admit-negA");
    await prepare(studio);
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "negA");

    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe(expected);
    expect(res.rows[0].raw_token).toBeNull();
    await expectStillWaiting(entry);
    expect(await invitationCount(entry)).toBe(0);
  });
});

describe("negative control B — an ordinary member cannot admit", () => {
  it("refuses and writes nothing", async () => {
    const studio = await seedStudio("admit-negB");
    const member = await seedMember(studio, "negB-plain");
    await openRound(studio, 5);
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "negB");

    const res = await adminQuery(ADMIT, [
      studio.studioId, member.userId, entry, service, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("not_owner");
    await expectStillWaiting(entry);
    expect(await invitationCount(entry)).toBe(0);
  });
});

describe("negative control C — a cross-studio entry is refused", () => {
  it("is indistinguishable from an entry that does not exist", async () => {
    const a = await seedStudio("admit-negC-a");
    const b = await seedStudio("admit-negC-b");
    await openRound(a, 5);
    const serviceA = await seedService(a.studioId);
    const entryB = await seedWaiting(b, "negC");

    const res = await adminQuery(ADMIT, [
      a.studioId, a.userId, entryB, serviceA, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("not_found");
    await expectStillWaiting(entryB);
  });

  it("refuses an owner acting into a studio they are not a member of", async () => {
    const a = await seedStudio("admit-negC-c");
    const b = await seedStudio("admit-negC-d");
    await openRound(a, 5);
    const service = await seedService(a.studioId);
    const entry = await seedWaiting(a, "negC2");

    const res = await adminQuery(ADMIT, [
      a.studioId, b.userId, entry, service, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("not_a_member");
    await expectStillWaiting(entry);
  });
});

describe("negative control D — an exhausted fit admits nobody", () => {
  it("stops at the fit and leaves the rest waiting (the round no longer decides)", async () => {
    const studio = await seedStudio("admit-negD");
    await openRound(studio, 1);
    const service = await seedService(studio.studioId);
    const first = await seedWaiting(studio, "negD1");
    const second = await seedWaiting(studio, "negD2");
    const FIT1 = `select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,$7,$8,1)`;

    const ok = await adminQuery(FIT1, [
      studio.studioId, studio.userId, first, service, START, END, null, 72,
    ]);
    expect(ok.rows[0].result).toBe("admitted");

    const full = await adminQuery(FIT1, [
      studio.studioId, studio.userId, second, service, START, END, null, 72,
    ]);
    expect(full.rows[0].result).toBe("no_capacity");
    await expectStillWaiting(second);
    expect(await invitationCount(second)).toBe(0);
  });
});

describe("negative control E — a service outside the studio mutates nothing", () => {
  it.each([
    ["another studio's service", true],
    ["a service that does not exist", false],
  ])("%s -> invalid_service", async (_label, useForeign) => {
    const studio = await seedStudio("admit-negE");
    const other = await seedStudio("admit-negE-other");
    await openRound(studio, 5);
    const entry = await seedWaiting(studio, "negE");
    const service = useForeign ? await seedService(other.studioId) : crypto.randomUUID();

    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("invalid_service");
    await expectStillWaiting(entry);
    expect(await invitationCount(entry)).toBe(0);
  });
});

describe("negative control F — an invalid scope mutates nothing", () => {
  it.each([
    ["end before start", "2026-10-31", "2026-10-01", null, "invalid_scope_dates"],
    ["null start", null, "2026-10-31", null, "invalid_scope_dates"],
    ["weekday out of range", START, END, [7], "invalid_weekdays"],
    ["empty weekday array", START, END, [], "invalid_weekdays"],
  ])("%s -> %s", async (_label, start, end, weekdays, expected) => {
    const studio = await seedStudio("admit-negF");
    await openRound(studio, 5);
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "negF");

    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, start, end, weekdays, 72,
    ]);
    expect(res.rows[0].result).toBe(expected);
    await expectStillWaiting(entry);
    expect(await invitationCount(entry)).toBe(0);
  });
});

describe("negative control G — concurrent Invite-to-book yields at most one invitation", () => {
  it("serialises two simultaneous attempts on one entry", async () => {
    const studio = await seedStudio("admit-negG");
    await openRound(studio, 5);
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "negG");

    const attempt = () =>
      adminQuery(ADMIT, [studio.studioId, studio.userId, entry, service, START, END, null, 72]);

    const [a, b] = await Promise.all([attempt(), attempt()]);
    const results = [a.rows[0].result, b.rows[0].result].sort();

    expect(results.filter((r) => r === "admitted")).toHaveLength(1);
    expect(await invitationCount(entry)).toBe(1);
    expect((await statusOf(entry)).status).toBe("invited");
  });

  it("does not let two entries consume one seat", async () => {
    const studio = await seedStudio("admit-negG2");
    await openRound(studio, 1);
    const service = await seedService(studio.studioId);
    const one = await seedWaiting(studio, "negG2a");
    const two = await seedWaiting(studio, "negG2b");

    const FIT1 = `select * from public.admit_new_client_waitlist_entry($1,$2,$3,$4,$5,$6,$7,$8,1)`;
    const [a, b] = await Promise.all([
      adminQuery(FIT1, [studio.studioId, studio.userId, one, service, START, END, null, 72]),
      adminQuery(FIT1, [studio.studioId, studio.userId, two, service, START, END, null, 72]),
    ]);
    const admitted = [a.rows[0].result, b.rows[0].result].filter((r) => r === "admitted");
    expect(admitted).toHaveLength(1);

    const invited = await adminQuery(
      `select count(*)::int as n from public.new_client_waitlist_entries
        where id = any($1::uuid[]) and status = 'invited'`,
      [[one, two]],
    );
    expect(invited.rows[0].n).toBe(1);
  });
});

describe("negative control H — the later lifecycle stays legal", () => {
  it("decline then requeue then a NEW offer is admitted again", async () => {
    const studio = await seedStudio("admit-negH");
    await openRound(studio, 5);
    const serviceA = await seedService(studio.studioId, "svcA");
    const serviceB = await seedService(studio.studioId, "svcB");
    const entry = await seedWaiting(studio, "negH");

    const first = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, serviceA, START, END, null, 72,
    ]);
    expect(first.rows[0].result).toBe("admitted");

    await declineAsRecipient(first.rows[0].raw_token);

    const requeued = await adminQuery(
      `select public.requeue_new_client_waitlist_entry($1,$2,$3) as r`,
      [studio.studioId, entry, studio.userId],
    );
    expect(String(requeued.rows[0].r)).toMatch(/requeued|waiting/);

    const second = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, serviceB, START, END, null, 72,
    ]);
    expect(second.rows[0].result).toBe("admitted");
  });

  it("refuses re-offering the IDENTICAL declined scope, and leaves no residue", async () => {
    const studio = await seedStudio("admit-negH2");
    await openRound(studio, 5);
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "negH2");

    const first = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(first.rows[0].result).toBe("admitted");
    await declineAsRecipient(first.rows[0].raw_token);
    await adminQuery(`select public.requeue_new_client_waitlist_entry($1,$2,$3) as r`, [
      studio.studioId, entry, studio.userId,
    ]);

    const repeat = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(repeat.rows[0].result).toBe("already_declined_offer");
    await expectStillWaiting(entry);
  });
});

describe("an entry in a terminal or non-admissible state", () => {
  it("is refused without touching it", async () => {
    const studio = await seedStudio("admit-terminal");
    await openRound(studio, 5);
    const service = await seedService(studio.studioId);
    const entry = await seedWaiting(studio, "terminal");
    await adminQuery(`select public.remove_new_client_waitlist_entry($1,$2,$3) as r`, [
      studio.studioId, entry, studio.userId,
    ]);

    const res = await adminQuery(ADMIT, [
      studio.studioId, studio.userId, entry, service, START, END, null, 72,
    ]);
    expect(res.rows[0].result).toBe("not_admissible");
    expect((await statusOf(entry)).status).toBe("removed");
  });
});
