import { randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx } from "./helpers/deploy-first";

const DOWN = readFileSync("supabase/rollbacks/0661_texting_setup_emails.down.sql", "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");

type Claim = { id: string; lease: string; studio: string; kind: string; step: string; title: string | null; recipient: string };
let S: SeededStudio;
beforeAll(async () => { S = await seedStudio("texting-emails"); });
afterAll(async () => { await closePool(); });

const value = async <T>(q: UserQuery, sql: string, params: unknown[] = []) => Object.values((await q(sql, params)).rows[0] as object)[0] as T;
const claim = (q: UserQuery, reminders = true) => value<Claim | null>(q, "select public.claim_studio_texting_email($1, $2)", [S.studioId, reminders]);
const finish = (q: UserQuery, c: Claim, sent: boolean) => value<boolean>(q, "select public.finish_studio_texting_email($1, $2, $3)", [c.id, c.lease, sent]);
// The studio begins this many days ago, and 0661 was applied long before it.
const inCountry = async (q: UserQuery, country: "US" | "CA") => {
  await q("delete from public.studio_payment_jurisdictions where studio_id = $1", [S.studioId]);
  await q("insert into public.studio_payment_jurisdictions (studio_id, payment_country, payment_currency, source, verification_reference) values ($1, $2, $3, 'operator', 'synthetic 0661 test')", [S.studioId, country, country === "US" ? "usd" : "cad"]);
};
const born = async (q: UserQuery, days: number, country: "US" | "CA" = "US") => {
  await inCountry(q, country);
  await q("update public.texting_email_start set starts_at = now() - interval '1 year'", []);
  await q("update public.studios set created_at = now() - make_interval(days => $2) - interval '1 hour' where id = $1", [S.studioId, days]);
};
const notice = (q: UserQuery, type: string, key: string, age = "1 minute", title = type === "texting_needs_changes" ? "Texting needs changes" : "A title") =>
  q(`insert into public.practitioner_notifications (studio_id, event_type, title, body, dedupe_key, created_at)
     values ($1, $2, $5, 'A body', $3, now() - $4::interval)`, [S.studioId, type, key, age, title]);
const number = async (q: UserQuery, answer: string, days = 0) => {
  const hex = () => randomBytes(16).toString("hex");
  const phone = `+1833${randomInt(200, 999)}${randomInt(1000, 9999)}`;
  const sender = await value<string>(q, `insert into public.studio_sms_senders (studio_id, status, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid, provisioned_at,
      provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id)
    select $1, 'awaiting_verification', $2, $2, $3, $4, now(), $5, now(), p.id from public.practitioners p where p.studio_id = $1 and p.role = 'owner' returning id`,
    [S.studioId, phone, `PN${hex()}`, `MG${hex()}`, `hone-sms-${hex()}`]);
  await q(`insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status, missing_information, provider_reference, updated_at)
    values ($1, $2, $3, 'toll_free_verification', $4, $5, 'HHx', now() - make_interval(days => $6) - interval '1 hour')`,
    [S.studioId, sender, phone, answer, answer === "requires_information" ? "Say what the texts are for" : null, days]);
  return sender;
};

const refuse = async (q: UserQuery, sender: string) => {
  const { phone_number: phone, updated_at: seen } = (await q("select phone_number, updated_at::text from public.studio_sms_sender_registrations where sender_id = $1", [sender])).rows[0] as Record<string, string>;
  expect(await value(q, "select result from public.record_studio_sms_sender_registration($1, $2, $3, 'requires_information', 'x', 'HHx', $4::timestamptz)", [S.studioId, sender, phone, seen])).toBe("recorded");
};

describe("0661: who gets an email", () => {
  it("a studio from before 0661 gets none, neither news nor a reminder", async () => {
    await inRolledBackTx(async (q) => {
      await born(q, 2);
      await notice(q, "texting_ready", "texting_ready:a");
      await q("update public.texting_email_start set starts_at = now()", []);
      expect(await claim(q)).toBeNull();
    });
  });
  it("news goes to the owner once, also when the claim is asked again", async () => {
    await inRolledBackTx(async (q) => {
      await born(q, 0);
      await notice(q, "texting_ready", "texting_ready:a");
      const c = (await claim(q))!;
      expect(c).toMatchObject({ kind: "ready", studio: S.studioId, title: "A title" });
      expect(c.recipient).toContain("@");
      expect(await claim(q)).toBeNull();
      expect(await finish(q, c, true)).toBe(true);
      expect(await finish(q, c, true)).toBe(false);
      expect(await claim(q)).toBeNull();
    });
  });
  it("only the newest notice counts, so an answer that was overtaken is not sent", async () => {
    await inRolledBackTx(async (q) => {
      await born(q, 0);
      await notice(q, "texting_needs_changes", "texting_needs_changes:a", "2 hours");
      await notice(q, "texting_update", "texting_update:b");
      expect(await claim(q)).toBeNull();
      await notice(q, "texting_ready", "texting_ready:c", "0 minutes");
      expect((await claim(q))!.kind).toBe("ready");
    });
  });
});

describe("0661: reminders", () => {
  it.each([[0, null], [1, 1], [2, 1], [3, 3], [6, 3], [7, 7], [10, null], [40, null]])("%i days after the start: reminder of day %s", async (days, expected) => {
    await inRolledBackTx(async (q) => {
      await born(q, days);
      const c = await claim(q);
      if (expected === null) return expect(c).toBeNull();
      expect(c).toMatchObject({ kind: "reminder", step: "setup" });
      expect(await value(q, "select day from public.studio_texting_emails where id = $1", [c!.id])).toBe(expected);
      await finish(q, c!, true);
      expect(await claim(q), "never two at once").toBeNull();
    });
  });
  it.each([0, 1, 3, 7])("never one for a Canadian studio, %i days after the start, but news still reaches it", async (days) => {
    await inRolledBackTx(async (q) => {
      await born(q, days, "CA");
      expect(await claim(q)).toBeNull();
      await notice(q, "texting_ready", "texting_ready:a");
      expect((await claim(q))!.kind).toBe("ready");
    });
  });
  it("follows the country of now, not of the sign-up, also when an email is tried again", async () => {
    await inRolledBackTx(async (q) => {
      await born(q, 1, "CA");
      expect(await claim(q)).toBeNull();
      await inCountry(q, "US");
      const first = (await claim(q))!;
      expect(first.kind).toBe("reminder");
      await q("update public.studio_texting_emails set lease_until = now() - interval '1 second', next_attempt_at = now() - interval '1 second'", []);
      await inCountry(q, "CA");
      expect(await claim(q), "a try that failed is not repeated after the change").toBeNull();
      await inCountry(q, "US");
      expect((await claim(q))!.id).toBe(first.id);
    });
  });
  it("none while Twilio reviews the request, and one about the correction when it asks for one", async () => {
    await inRolledBackTx(async (q) => {
      await born(q, 5);
      const sender = await number(q, "pending");
      expect(await claim(q)).toBeNull();
      await refuse(q, sender);
      await notice(q, "texting_needs_changes", `texting_needs_changes:${sender}:first`, "25 hours");
      await q("select public.stop_studio_texting_reminders($1)", [S.studioId]);
      expect((await claim(q))!.kind).toBe("needs_changes");
      await q("delete from public.studio_texting_emails where kind = 'reminders_stopped' and studio_id = $1", [S.studioId]);
      // Twilio is read every ten minutes, and each read records the same refusal again.
      for (let i = 0; i < 3; i++) await refuse(q, sender);
      const first = (await claim(q))!;
      expect(first).toMatchObject({ kind: "reminder", step: "correction" });
      await finish(q, first, true);
      await refuse(q, sender);
      expect(await claim(q), "a repeated read opens no second one").toBeNull();
      await notice(q, "texting_needs_changes", `texting_needs_changes:${sender}:second`, "24 hours");
      await claim(q);
      expect(await claim(q), "a second correction has reminders of its own").toMatchObject({ kind: "reminder", step: "correction" });
    });
  });
  it.each<[string, string, string]>([
    ["only Hone can correct it", "Your number isn't approved yet", "Error codes 30498."],
    ["Twilio takes no more changes", "Texting needs changes", "Error codes 30498. Closed."],
  ])("none about a correction when %s", async (_name, title, missing) => {
    await inRolledBackTx(async (q) => {
      await born(q, 5);
      const sender = await number(q, "requires_information");
      await q("update public.studio_sms_sender_registrations set missing_information = $2 where sender_id = $1", [sender, missing]);
      await notice(q, "texting_needs_changes", `texting_needs_changes:${sender}:first`, "3 days", title);
      expect(await claim(q)).toBeNull();
    });
  });
  it.each<[string, string]>([
    ["the owner stopped them", "select public.stop_studio_texting_reminders($1)"],
    ["Hone paused the studio's texts", "insert into public.studio_sms_pause_events (studio_id, action, reason, actor) values ($1, 'paused', 'a test', 'operator')"],
    ["the country is not known", "delete from public.studio_payment_jurisdictions where studio_id = $1"],
  ])("none when %s", async (_name, sql) => {
    await inRolledBackTx(async (q) => {
      await born(q, 1);
      await q(sql, [S.studioId]);
      expect(await claim(q)).toBeNull();
    });
  });
  it("a stop is kept, may be repeated, and does not hold back news", async () => {
    await inRolledBackTx(async (q) => {
      await born(q, 1);
      const state = () => value(q, "select public.studio_texting_reminders_state($1)", [S.studioId]);
      expect(await state()).toBe("on");
      for (let i = 0; i < 2; i++) await q("select public.stop_studio_texting_reminders($1)", [S.studioId]);
      expect(await state()).toBe("stopped");
      await notice(q, "texting_ready", "texting_ready:a");
      expect((await claim(q))!.kind).toBe("ready");
    });
  });
  it("none when set-up is not open in this deployment", async () => {
    await inRolledBackTx(async (q) => {
      await born(q, 1);
      expect(await claim(q, false)).toBeNull();
    });
  });
});

describe("0661: a try that failed", () => {
  const due = (q: UserQuery) => q("update public.studio_texting_emails set lease_until = now() - interval '1 second', next_attempt_at = now() - interval '1 second'", []);
  it("is repeated with the same delivery key, six times at most", async () => {
    await inRolledBackTx(async (q) => {
      await born(q, 0);
      await notice(q, "texting_ready", "texting_ready:a");
      const first = (await claim(q))!;
      for (let attempt = 2; attempt <= 6; attempt++) {
        await due(q);
        expect((await claim(q))!.id).toBe(first.id);
      }
      await due(q);
      expect(await claim(q)).toBeNull();
      expect(await value(q, "select status from public.studio_texting_emails where id = $1", [first.id])).toBe("given_up");
    });
  });
  it("is given up when the owner's address changed, so one key never reaches two people", async () => {
    await inRolledBackTx(async (q) => {
      await born(q, 0);
      await notice(q, "texting_ready", "texting_ready:a");
      await claim(q);
      await due(q);
      await q("update public.practitioners set email = 'other@harness.local' where studio_id = $1 and role = 'owner'", [S.studioId]);
      expect(await claim(q)).toBeNull();
    });
  });
  it("an old holder cannot finish what a later try holds", async () => {
    await inRolledBackTx(async (q) => {
      await born(q, 0);
      await notice(q, "texting_ready", "texting_ready:a");
      const old = (await claim(q))!;
      await due(q);
      await claim(q);
      expect(await finish(q, old, true)).toBe(false);
    });
  });
});

describe("0661: the quick look", () => {
  it("stops asking about a refusal 30 days after the owner was told, however often it was read", async () => {
    await inRolledBackTx(async (q) => {
      const sender = await number(q, "requires_information");
      await refuse(q, sender);
      await notice(q, "texting_needs_changes", `texting_needs_changes:${sender}:first`, "31 days");
      expect(await picked(q)).toBe(false);
      await notice(q, "texting_needs_changes", `texting_needs_changes:${sender}:second`, "2 days");
      expect(await picked(q)).toBe(true);
    });
  });
  const picked = async (q: UserQuery) => (await q("select studio_id from public.studio_sms_waiting_sweep_batch(100)", [])).rows.some((r) => (r as { studio_id: string }).studio_id === S.studioId);
  const later = (q: UserQuery) => q("update public.studio_sms_campaign_sweep_attempts set attempted_at = now() - interval '10 minutes' where studio_id = $1", [S.studioId]);
  it.each([["pending", 0, true], ["pending", 60, true], ["requires_information", 1, true], ["requires_information", 40, false], ["approved", 0, true], ["rejected", 0, false]] as const)(
    "%s for %i days: looked at %s", async (answer, days, expected) => {
      await inRolledBackTx(async (q) => {
        await number(q, answer, days);
        expect(await picked(q)).toBe(expected);
      });
    });
  it("asks about one studio at most every nine minutes, and never about a number that no longer waits", async () => {
    await inRolledBackTx(async (q) => {
      const sender = await number(q, "pending");
      expect(await picked(q)).toBe(true);
      expect(await picked(q)).toBe(false);
      await later(q);
      expect(await picked(q)).toBe(true);
      await later(q);
      await q("update public.studio_sms_senders set status = 'releasing' where id = $1", [sender]);
      expect(await picked(q)).toBe(false);
    });
  });
});

describe("0661: access and the way back", () => {
  it.each(["anon", "authenticated"] as const)("%s can run no command and read no table", async (role) => {
    for (const sql of ["select public.claim_studio_texting_email(null, true)", "select public.stop_studio_texting_reminders(gen_random_uuid())", "select public.studio_texting_reminders_state(gen_random_uuid())",
      "select public.studio_sms_waiting_sweep_batch(1)", "select 1 from public.studio_texting_emails"]) {
      await expect(asRole(role, (q) => q(sql, [])), sql).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("the way back works while nothing was sent, and is refused afterwards", async () => {
    await inRolledBackTx(async (q) => {
      await q("select public.stop_studio_texting_reminders($1)", [S.studioId]);
      await expect(q(DOWN)).rejects.toMatchObject({ code: "23514" });
    });
    await inRolledBackTx(async (q) => {
      await q(DOWN);
      expect(await value(q, "select to_regclass('public.studio_texting_emails')")).toBeNull();
    });
  });
});
