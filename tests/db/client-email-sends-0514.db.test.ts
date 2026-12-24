import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { adminQuery, asRole, asUser, closePool, seedStudio } from "./helpers/harness";

afterAll(async () => {
  await closePool();
});

const WEEK = 7 * 24 * 60 * 60;

async function claim(studioId: string, template: string, dedupe: string, suppress: string | null = null, secs: number | null = null) {
  const r = await adminQuery(`select public.claim_client_email_send($1, $2, $3, $4, $5) as r`, [studioId, template, dedupe, suppress, secs]);
  return r.rows[0].r as string;
}
async function record(studioId: string, template: string, dedupe: string, sent: boolean) {
  const r = await adminQuery(`select public.record_client_email_result($1, $2, $3, $4) as r`, [studioId, template, dedupe, sent]);
  return r.rows[0].r as boolean;
}
async function row(studioId: string, template: string, dedupe: string) {
  const r = await adminQuery(
    `select status, attempts, sent_at, suppress_key from public.client_email_sends where studio_id=$1 and template_key=$2 and dedupe_key=$3`,
    [studioId, template, dedupe],
  );
  return r.rows[0];
}

describe("0514 claim_client_email_send / record_client_email_result", () => {
  it("claims once; a second claim is told it is in flight, and after a send that it is a duplicate", async () => {
    const s = await seedStudio("ces-once");
    const key = `card_declined:${randomUUID()}`;
    expect(await claim(s.studioId, "card_declined", key)).toBe("claimed");
    expect(await claim(s.studioId, "card_declined", key)).toBe("in_flight");
    expect(await record(s.studioId, "card_declined", key, true)).toBe(true);
    expect(await claim(s.studioId, "card_declined", key)).toBe("duplicate");
    expect(await row(s.studioId, "card_declined", key)).toMatchObject({ status: "sent", attempts: 1 });
  });

  it("concurrent claims of one key: exactly one wins", async () => {
    const s = await seedStudio("ces-race");
    const key = `card_declined:${randomUUID()}`;
    const results = await Promise.all(Array.from({ length: 6 }, () => claim(s.studioId, "card_declined", key)));
    expect(results.filter((r) => r === "claimed")).toHaveLength(1);
    expect(results.filter((r) => r === "in_flight")).toHaveLength(5);
  });

  it("a failed send may be retried, at most three attempts in all", async () => {
    const s = await seedStudio("ces-retry");
    const key = `card_declined:${randomUUID()}`;
    for (let i = 0; i < 3; i += 1) {
      expect(await claim(s.studioId, "card_declined", key)).toBe("claimed");
      expect(await record(s.studioId, "card_declined", key, false)).toBe(true);
    }
    expect(await claim(s.studioId, "card_declined", key)).toBe("duplicate");
    expect(await row(s.studioId, "card_declined", key)).toMatchObject({ status: "failed", attempts: 3, sent_at: null });
  });

  it("a stale claim (no result after 5 minutes) may be claimed again", async () => {
    const s = await seedStudio("ces-stale");
    const key = `card_declined:${randomUUID()}`;
    expect(await claim(s.studioId, "card_declined", key)).toBe("claimed");
    await adminQuery(`update public.client_email_sends set claimed_at = now() - interval '6 minutes' where studio_id=$1 and dedupe_key=$2`, [s.studioId, key]);
    expect(await claim(s.studioId, "card_declined", key)).toBe("claimed");
    expect(await row(s.studioId, "card_declined", key)).toMatchObject({ attempts: 2 });
  });

  it("suppresses another email about the same card inside the window, across templates, and not outside it", async () => {
    const s = await seedStudio("ces-suppress");
    const card = `card:pm_${randomUUID()}`;
    const first = `card_declined:${randomUUID()}`;
    expect(await claim(s.studioId, "card_declined", first, card, WEEK)).toBe("claimed");
    expect(await claim(s.studioId, "card_update", `card_update:${randomUUID()}`, card, WEEK)).toBe("suppressed");
    expect(await record(s.studioId, "card_declined", first, true)).toBe(true);
    expect(await claim(s.studioId, "card_declined", `card_declined:${randomUUID()}`, card, WEEK)).toBe("suppressed");
    await adminQuery(`update public.client_email_sends set sent_at = now() - interval '8 days', claimed_at = now() - interval '8 days' where studio_id=$1 and dedupe_key=$2`, [s.studioId, first]);
    expect(await claim(s.studioId, "card_declined", `card_declined:${randomUUID()}`, card, WEEK)).toBe("claimed");
  });

  it("a failed send does not suppress the next email about the card", async () => {
    const s = await seedStudio("ces-failed-nosuppress");
    const card = `card:pm_${randomUUID()}`;
    const first = `card_declined:${randomUUID()}`;
    expect(await claim(s.studioId, "card_declined", first, card, WEEK)).toBe("claimed");
    expect(await record(s.studioId, "card_declined", first, false)).toBe(true);
    expect(await claim(s.studioId, "card_declined", `card_declined:${randomUUID()}`, card, WEEK)).toBe("claimed");
  });

  it("never retries once the provider may have forgotten the first try, whether it failed or was never recorded", async () => {
    const s = await seedStudio("ces-window");
    for (const outcome of ["failed", "unrecorded"]) {
      const key = `card_declined:${randomUUID()}`;
      expect(await claim(s.studioId, "card_declined", key)).toBe("claimed");
      if (outcome === "failed") await record(s.studioId, "card_declined", key, false);
      const age = (hours: number) => adminQuery(
        `update public.client_email_sends set first_claimed_at = now() - make_interval(hours => $3), claimed_at = now() - make_interval(hours => $3) where studio_id=$1 and dedupe_key=$2`,
        [s.studioId, key, hours],
      );
      await age(22);
      expect(await claim(s.studioId, "card_declined", key)).toBe("claimed");
      expect((await adminQuery(`select first_claimed_at < now() - interval '21 hours' as kept from public.client_email_sends where dedupe_key=$1`, [key])).rows[0].kept).toBe(true);
      await age(23);
      expect(await claim(s.studioId, "card_declined", key)).toBe("duplicate");
      expect(await row(s.studioId, "card_declined", key)).toMatchObject({ attempts: 2, sent_at: null });
    }
  });

  it("a send whose result was never recorded still suppresses the next email about the card", async () => {
    const s = await seedStudio("ces-unrecorded-suppress");
    const card = `card:pm_${randomUUID()}`;
    const first = `card_declined:${randomUUID()}`;
    expect(await claim(s.studioId, "card_declined", first, card, WEEK)).toBe("claimed");
    await adminQuery(`update public.client_email_sends set claimed_at = now() - interval '2 days' where studio_id=$1 and dedupe_key=$2`, [s.studioId, first]);
    expect(await claim(s.studioId, "card_declined", `card_declined:${randomUUID()}`, card, WEEK)).toBe("suppressed");
    await adminQuery(`update public.client_email_sends set claimed_at = now() - interval '8 days' where studio_id=$1 and dedupe_key=$2`, [s.studioId, first]);
    expect(await claim(s.studioId, "card_declined", `card_declined:${randomUUID()}`, card, WEEK)).toBe("claimed");
  });

  it("suppression is per studio", async () => {
    const a = await seedStudio("ces-iso-a");
    const b = await seedStudio("ces-iso-b");
    const card = `card:pm_${randomUUID()}`;
    expect(await claim(a.studioId, "card_declined", `card_declined:${randomUUID()}`, card, WEEK)).toBe("claimed");
    expect(await claim(b.studioId, "card_declined", `card_declined:${randomUUID()}`, card, WEEK)).toBe("claimed");
  });

  it("refuses malformed arguments", async () => {
    const s = await seedStudio("ces-args");
    await expect(claim(s.studioId, "card_declined", "k", "card:x", null)).rejects.toMatchObject({ code: "22023" });
    await expect(claim(s.studioId, "card_declined", "k", null, WEEK)).rejects.toMatchObject({ code: "22023" });
    await expect(claim(s.studioId, "Bad Key", "k")).rejects.toMatchObject({ code: "23514" });
    await expect(adminQuery(`select public.claim_client_email_send($1, 'card_declined', null, null, null)`, [s.studioId])).rejects.toMatchObject({ code: "22004" });
  });

  it("record without a live claim changes nothing", async () => {
    const s = await seedStudio("ces-record-none");
    expect(await record(s.studioId, "card_declined", `card_declined:${randomUUID()}`, true)).toBe(false);
  });
});

describe("0514 privileges", () => {
  it.each(["anon", "authenticated"] as const)("%s cannot execute either command or read the table", async (role) => {
    const studioId = randomUUID();
    await expect(asRole(role, (q) => q(`select public.claim_client_email_send($1, 'card_declined', 'k', null, null)`, [studioId])))
      .rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role, (q) => q(`select public.record_client_email_result($1, 'card_declined', 'k', true)`, [studioId])))
      .rejects.toMatchObject({ code: "42501" });
    await expect(asRole(role, (q) => q(`select 1 from public.client_email_sends limit 1`))).rejects.toMatchObject({ code: "42501" });
  });

  it("service_role can execute both commands", async () => {
    const s = await seedStudio("ces-service");
    const out = await asRole("service_role", (q) => q(`select public.claim_client_email_send($1, 'card_declined', $2, null, null) as r`, [s.studioId, `card_declined:${randomUUID()}`]));
    expect(out.rows[0].r).toBe("claimed");
  });
});

describe("0514 studios.send_card_declined_email", () => {
  it("is off for a new studio", async () => {
    const s = await seedStudio("ces-switch-default");
    const r = await adminQuery(`select send_card_declined_email from public.studios where id=$1`, [s.studioId]);
    expect(r.rows[0].send_card_declined_email).toBe(false);
  });

  it("an owner's own session cannot turn it on", async () => {
    const s = await seedStudio("ces-switch-owner");
    await expect(asUser(s.userId, (q) => q(`update public.studios set send_card_declined_email = true where id=$1`, [s.studioId])))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("an owner's other studio settings still save", async () => {
    const s = await seedStudio("ces-switch-other");
    await asUser(s.userId, (q) => q(`update public.studios set send_24h_reminders = false where id=$1`, [s.studioId]));
    const r = await adminQuery(`select send_24h_reminders, send_card_declined_email from public.studios where id=$1`, [s.studioId]);
    expect(r.rows[0]).toEqual({ send_24h_reminders: false, send_card_declined_email: false });
  });

  it("the service role (platform admin) can turn it on", async () => {
    const s = await seedStudio("ces-switch-admin");
    await adminQuery(`update public.studios set send_card_declined_email = true where id=$1`, [s.studioId]);
    const r = await adminQuery(`select send_card_declined_email from public.studios where id=$1`, [s.studioId]);
    expect(r.rows[0].send_card_declined_email).toBe(true);
  });
});
