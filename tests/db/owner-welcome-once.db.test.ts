// One welcome email per press, against the real queue (0430, 0475) and the real note of the last try (0141). Synthetic data only.
// The server role may not read the queue, so the app decides from the note. Every state of the queue row is made here in the
// database; the provider is a counter. A direct copy has no delivery key, a queued one always has.
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";

const h = vi.hoisted(() => ({ sent: [] as Array<{ to: string; key: string | null }>, answer: { data: { id: "email" }, error: null } as unknown }));
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "Hone <hello@example.test>",
  getResendTransport: () => ({ emails: { send: async (mail: { to: string }, options?: { idempotencyKey?: string }) => {
    h.sent.push({ to: mail.to, key: options?.idempotencyKey ?? null });
    return h.answer;
  } } }),
}));
import { deliverStudioWelcome, drainStudioWelcomes, studioWelcomeDeps } from "@/lib/email/send-studio-welcome";
import { deliverOwnerWelcome } from "@/lib/email/send-welcome";

afterAll(closePool);
beforeEach(() => {
  h.sent = [];
  h.answer = { data: { id: "email" }, error: null };
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

const origin = "http://localhost:3000";
const admin = {
  rpc: async (fn: string, args: Record<string, unknown>) => {
    const names = Object.keys(args);
    const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")}) as v`;
    return { data: (await adminQuery(sql, names.map((n) => (n === "p_payload" ? JSON.stringify(args[n]) : args[n])))).rows[0].v, error: null };
  },
  from: () => ({ select: (columns: string) => ({ eq: (_c: string, id: string) => ({
    maybeSingle: async () => ({ data: (await adminQuery(`select ${columns} from public.studio_onboarding where studio_id=$1`, [id])).rows[0] ?? null, error: null }),
  }) }) }),
} as never;
const row = async (studio: string) => (await adminQuery("select status, attempts, lease_until > now() as held from public.studio_welcome_emails where studio_id=$1", [studio])).rows[0];
const note = async (studio: string) =>
  (await adminQuery("select status, welcome_email_status as welcome, welcome_email_last_attempted_at is not null as tried, welcome_email_last_sent_at is not null as sent from public.studio_onboarding where studio_id=$1", [studio])).rows[0];

async function studio(invited = true) {
  const id = randomUUID();
  const email = "delivered+" + id + "@resend.dev";
  await adminQuery("insert into public.studios(id,name,owner_email) values ($1,'Test studio',$2)", [id, email]);
  if (invited) await invite(id, email);
  return { id, email };
}
const invite = (id: string, email: string) => adminQuery(
  "insert into public.pending_invitations(studio_id,email,role,display_name,expires_at) values ($1,$2,'owner','Test',now()+interval '14 days')", [id, email]);
const owe = (id: string) => adminQuery("select public.owe_studio_welcome_email($1,'solo')", [id]);
const set = (id: string, change: string) => adminQuery("update public.studio_welcome_emails set " + change + " where studio_id=$1", [id]);
const press = (s: { id: string; email: string }) => deliverOwnerWelcome(admin, {
  studioId: s.id, ownerDisplayName: null, ownerEmail: s.email, studioName: "Test studio", plan: null, invited: true, origin });
const job = (id: string) => deliverStudioWelcome(id, studioWelcomeDeps(admin, origin));
const over = (id: string) => set(id, "lease_until=now()-interval '1 second'");

describe("an operator's press while the queue still owes the welcome", () => {
  it("held after a try without a recipient: nothing goes out directly, the job sends the one email", async () => {
    const s = await studio(false);
    await owe(s.id);
    expect(await job(s.id)).toBe("retry");
    expect(await row(s.id)).toMatchObject({ status: "pending", held: true });
    await invite(s.id, s.email);
    expect(await press(s)).toBe("recently_tried");
    expect(h.sent).toEqual([]);
    await over(s.id);
    expect(await job(s.id)).toBe("sent");
    expect(h.sent).toEqual([{ to: s.email, key: expect.stringMatching(/^hone-studio-welcome\//) }]);
    expect(await row(s.id)).toMatchObject({ status: "sent" });
    expect(await note(s.id)).toEqual({ status: "not_started", welcome: "sent", tried: true, sent: true });
  });

  it("held by a send that has no answer: nothing goes out directly", async () => {
    const s = await studio();
    await owe(s.id);
    h.answer = { data: null, error: { name: "application_error", message: "Unable to fetch data." } };
    expect(await job(s.id)).toBe("retry");
    expect(await row(s.id)).toMatchObject({ status: "sending", held: true });
    h.sent = [];
    expect(await press(s)).toBe("recently_tried");
    expect(h.sent).toEqual([]);
  });

  it("waiting for its next try, no longer held: the press sends the queued email itself, once", async () => {
    const s = await studio();
    await owe(s.id);
    await set(s.id, "attempts=4, next_attempt_at=now()+interval '1 hour'");
    expect(await press(s)).toBe("sent");
    expect(h.sent).toEqual([{ to: s.email, key: expect.stringMatching(/^hone-studio-welcome\//) }]);
    expect(await job(s.id)).toBe("none");
    expect(h.sent).toHaveLength(1);
  });

  it.each([
    ["sent", "status='sent', sent_at=now(), attempts=1"],
    ["exhausted", "status='exhausted', attempts=10"],
    ["unconfirmed", "status='unconfirmed', attempts=1, first_send_at=now()-interval '1 day'"],
  ])("%s: the queue sends no more, so the press sends one direct copy as before", async (status, change) => {
    const s = await studio();
    await owe(s.id);
    await set(s.id, change);
    expect(await press(s)).toBe("sent");
    expect(h.sent).toEqual([{ to: s.email, key: null }]);
    expect(await job(s.id)).toBe("none");
    expect(await row(s.id)).toMatchObject({ status });
  });

  it("a studio from before the queue: one direct copy, and a refused one can be tried again at once", async () => {
    const s = await studio();
    h.answer = { data: null, error: { name: "validation_error", message: "refused", statusCode: 422 } };
    expect(await press(s)).toBe("failed");
    h.answer = { data: { id: "email" }, error: null };
    expect(await press(s)).toBe("sent");
    expect(h.sent.map((m) => m.key)).toEqual([null, null]);
  });
});

describe("the note of a try", () => {
  it("a studio without a setup row gets one, untouched, and the owner's setup goes on", async () => {
    const s = await studio();
    expect(await note(s.id)).toBeUndefined();
    await owe(s.id);
    expect(await job(s.id)).toBe("sent");
    expect((await adminQuery("select status, current_step, completed_steps, skipped_steps, dismissed_at, completed_at, celebrated_at from public.studio_onboarding where studio_id=$1", [s.id])).rows[0])
      .toEqual({ status: "not_started", current_step: "welcome", completed_steps: [], skipped_steps: [], dismissed_at: null, completed_at: null, celebrated_at: null });
  });

  it.each([["the five-minute job", 10], ["the billing webhook", 3]])("%s writes it once", async (_label, max) => {
    const s = await studio();
    await adminQuery("update public.studio_welcome_emails set next_attempt_at=now()+interval '1 day' where status in ('pending','sending')");
    await owe(s.id);
    const calls: string[] = [];
    const deps = studioWelcomeDeps({ rpc: (fn, args) => (calls.push(fn), (admin as { rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> }).rpc(fn, args)) }, origin);
    expect(await drainStudioWelcomes(deps, max)).toBe(1);
    expect(calls.filter((fn) => fn === "claim_welcome_email_attempt" || fn === "record_welcome_email_result")).toEqual(["claim_welcome_email_attempt", "record_welcome_email_result"]);
    expect(await note(s.id)).toMatchObject({ welcome: "sent", sent: true });
  });
});
