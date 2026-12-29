import { replayPair } from "../../helpers/replay";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = { id: string; terms_version: string; terms_user_id: string; recipient: string; payload: Record<string, string>; state: string; lease: string | null; provider_id: string | null; error_code: string | null };
type Answer = { data?: { id?: string } | null; error: { name?: string; statusCode?: number; message: string } | null };
const h = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  rows: [] as unknown[],
  studios: [] as unknown[],
  once: true,
  finishBroken: false,
  readBroken: false,
  provider: (async () => ({ data: { id: "re" }, error: null })) as (to: string) => Promise<unknown>,
  sent: [] as { to: string; subject: string; html: string; text: string; key: string }[],
  events: {} as Record<string, string>,
  log: vi.fn<(...args: unknown[]) => Promise<undefined>>(async () => undefined),
  alert: vi.fn<(...args: unknown[]) => Promise<undefined>>(async () => undefined),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: h.user }, error: null }) } }) }));
vi.mock("@/lib/admin", async (actual) => ({ ...(await actual<object>()), isAdmin: (u: { email: string } | null) => u?.email.startsWith("operator") ?? false }));
vi.mock("@/lib/audit/admin-actions", () => ({ logAdminAction: h.log }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: h.alert }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.care" }));
vi.mock("@/lib/legal/policy-dates", async (actual) => {
  const real = await actual<typeof import("@/lib/legal/policy-dates")>();
  return { ...real, POLICY_PUBLISHED_ON: "2026-12-24" };
});
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "Hone <hello@example.test>",
  resend: { emails: { get: async (id: string) => (h.events[id] ? { data: { last_event: h.events[id] }, error: null } : { data: null, error: { name: "restricted_api_key" } }) } },
  getResendTransport: () => ({ emails: { send: async (m: { to: string; subject: string; html: string; text: string }, o: { idempotencyKey: string }) => { h.sent.push({ ...m, key: o.idempotencyKey }); return h.provider(m.to); } } }),
}));
// The database of 0599 and 0607 in memory. The real one is proved in tests/db/terms-notice-0607.db.test.ts.
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const rows = h.rows as Row[];
    const commands: Record<string, (a: never) => unknown> = {
      terms_notice_studios: () => h.studios,
      choose_terms_notice: ({ p_users, p_left_out }: { p_users: string[]; p_left_out: boolean }) => {
        for (const s of h.studios as ReturnType<typeof person>[]) for (const o of s.people) if (p_users.includes(o.user_id)) o.left_out = p_left_out;
        return "saved";
      },
      queue_terms_notices: ({ p_version, p_messages }: { p_version: string; p_messages: { user_id: string; payload: Row["payload"] }[] }) => ({ status: "queued", messages: p_messages.map(({ user_id, payload }) => {
        const mine = (r: Row) => r.terms_version === p_version && r.error_code !== "replaced" && (r.recipient === payload.to || r.terms_user_id === user_id);
        for (const r of rows) if (h.once && mine(r) && r.state === "pending" && JSON.stringify(r.payload) !== JSON.stringify(payload)) Object.assign(r, { state: "failed", error_code: "replaced" });
        let row = h.once ? rows.find(mine) : undefined;
        if (!row) rows.push(row = { id: randomUUID(), terms_version: p_version, terms_user_id: user_id, recipient: payload.to, payload, state: "pending", lease: null, provider_id: null, error_code: null });
        return { id: row.id, state: row.state, same: JSON.stringify(row.payload) === JSON.stringify(payload) };
      }) }),
      claim_studio_message: ({ p_message }: { p_message: string }) => {
        const row = rows.find((r) => r.id === p_message && r.state === "pending");
        if (!row) return null;
        Object.assign(row, { state: "sending", lease: randomUUID() });
        return { id: row.id, lease: row.lease, payload: row.payload };
      },
      finish_studio_message: ({ p_message, p_lease, p_outcome, p_provider_id, p_error }: Record<string, string>) => {
        const row = rows.find((r) => r.id === p_message && r.state === "sending" && r.lease === p_lease);
        if (!row) return null;
        Object.assign(row, { state: p_outcome === "retry" ? "pending" : p_outcome, lease: null, provider_id: p_provider_id, error_code: p_error });
        return row.state;
      },
      record_terms_notice_delivery: ({ p_message, p_provider_id, p_state, p_code }: Record<string, string>) => {
        const row = rows.find((r) => r.id === p_message && r.provider_id === p_provider_id);
        if (row) Object.assign(row, { state: p_state, error_code: p_code });
        return Boolean(row);
      },
    };
    return {
      rpc: async (fn: string, args: never) => {
        if (fn === "finish_studio_message" && h.finishBroken) return { data: null, error: { message: "down" } };
        if (fn === "terms_notice_studios" && h.readBroken) return { data: null, error: { message: "down" } };
        return { data: commands[fn](args), error: null };
      },
      from: () => {
        const want: [string, unknown][] = [];
        const q = { select: () => q, eq: (k: string, v: unknown) => { if (k !== "kind") want.push([k, v]); return q; }, limit: async () => ({ data: rows.filter((r) => want.every(([k, v]) => r[k as keyof Row] === v)).map((r) => ({ ...r })), error: null }) };
        return q;
      },
    };
  },
}));

import { termsNoticeAction, termsNoticeChoiceAction, termsNoticeDeliveryAction } from "@/app/admin/terms-notice/actions";
import { buildTermsNoticeEmail } from "@/lib/email/templates/terms-notice";
import { loadTermsNotice } from "@/lib/legal/terms-notice-server";
import { termsNoticePhrase } from "@/lib/legal/terms-notice-phrase";
import { createAdminClient } from "@/lib/supabase/admin-server";

const V = "2026-12-24";
const person = (name: string, email = name + "@studio.ca") => ({ id: "s-" + name, name: "Studio " + name, arrangement: null, invited: false, people: [{ user_id: "u-" + name, email, role: "owner", active: true, confirmed: true, blocked: false, first_name: name, display_name: name, accepted_on: "2026-05-01", left_out: null as boolean | null }] });
const rows = () => h.rows as Row[];
const shown = async () => (await loadTermsNotice(createAdminClient() as never))!.fingerprint;
const send = async (count: number, over: Partial<Parameters<typeof termsNoticeAction>[0]> = {}) =>
  settle(termsNoticeAction({ mode: "send", shown: over.shown ?? (await shown()), phrase: termsNoticePhrase(count, V), ...over }));
async function settle<T>(work: Promise<T>): Promise<T> {
  let open = true;
  const done = work.finally(() => { open = false; });
  done.catch(() => undefined);
  while (open) await vi.advanceTimersByTimeAsync(100);
  return done;
}
const accepts = async () => ({ data: { id: "re_" + h.sent.length }, error: null }) satisfies Answer;
const answers = (error: NonNullable<Answer["error"]>) => async () => ({ data: null, error });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-24T17:00:00Z") });
  vi.stubEnv("HONE_TERMS_NOTICE_ENABLED", "true");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("ADMIN_EMAILS", "operator@owner.ca");
  Object.assign(h, { user: { id: "op-1", email: "operator@owner.ca" }, rows: [], studios: [person("Ana"), person("Bea")], once: true, finishBroken: false, readBroken: false, provider: accepts, sent: [], events: {} });
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("nothing leaves by accident", () => {
  it("only an operator, also for the delivery check, and a refused try is recorded", async () => {
    for (const user of [{ id: "x", email: "owner@studio.ca" }, null]) {
      h.user = user;
      await expect(termsNoticeAction({ mode: "send", shown: "" })).rejects.toThrow("Not authorized.");
      await expect(termsNoticeDeliveryAction()).rejects.toThrow("Not authorized.");
    }
    await expect(termsNoticeChoiceAction({ userId: "u-Ana", leaveOut: false })).rejects.toThrow("Not authorized.");
    expect(h.log).toHaveBeenCalledTimes(5);
    expect(h.sent).toEqual([]);
  });

  it("a dry run is the default: it names who would get it, writes nothing and sends nothing", async () => {
    for (const mode of [undefined, "dry_run", "SEND", ""]) {
      expect(await send(2, { mode })).toEqual({ status: "dry_run", would: ["ana@studio.ca", "bea@studio.ca"], stop: null });
    }
    expect(rows()).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it("refuses with the setting off, on a preview and on a wrong day, even with the right words", async () => {
    vi.stubEnv("HONE_TERMS_NOTICE_ENABLED", "");
    expect(await send(2)).toEqual({ status: "stopped", stop: "off" });
    vi.stubEnv("HONE_TERMS_NOTICE_ENABLED", "true");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(await send(2)).toEqual({ status: "stopped", stop: "preview" });
    vi.stubEnv("VERCEL_ENV", "production");
    vi.setSystemTime(new Date("2026-12-23T17:00:00Z"));
    expect(await send(2)).toEqual({ status: "stopped", stop: "too_early" });
    expect(rows()).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it("refuses other words, another number, a list that changed and a read that failed", async () => {
    for (const phrase of [undefined, "", "send 2 notices " + V, termsNoticePhrase(3, V), termsNoticePhrase(2, "2026-12-23")]) expect(await send(2, { phrase })).toEqual({ status: "phrase" });
    const before = await shown();
    h.studios = [...h.studios, person("Cleo")];
    expect(await send(3, { shown: before })).toEqual({ status: "changed" });
    const now = await shown();
    h.readBroken = true;
    expect(await send(3, { shown: now })).toEqual({ status: "unread" });
    expect(rows()).toEqual([]);
    expect(h.sent).toEqual([]);
  });
});

describe("sending", () => {
  it("sends each owner exactly the shown words, once, under a key of its own", async () => {
    expect(await send(2)).toEqual({ status: "done", otherText: 0, tally: { sent: 2, failed: 0, uncertain: 0, pending: 0, untouched: 0 } });
    expect(h.sent.map((m) => m.to)).toEqual(["ana@studio.ca", "bea@studio.ca"]);
    expect(h.sent[0]).toMatchObject(buildTermsNoticeEmail({ firstName: "Ana", appliesFrom: "January 24, 2027", isOwner: true }));
    expect(new Set(h.sent.map((m) => m.key)).size).toBe(2);
    expect(h.alert).not.toHaveBeenCalled();
    expect(JSON.stringify(h.log.mock.calls)).not.toContain("studio.ca");
  });

  it("on a later day the email names a later day, and a page from the day before is refused", async () => {
    const before = await shown();
    vi.setSystemTime(new Date("2027-01-10T17:00:00Z"));
    expect(await send(2, { shown: before })).toEqual({ status: "changed" });
    expect(await send(2)).toMatchObject({ status: "done", tally: { sent: 2 } });
    expect(h.sent.map((m) => m.text.includes("February 10, 2027") && !m.text.includes("January 24, 2027"))).toEqual([true, true]);
  });

  it("who was left out stays left out: after a refusal for now, a new page and a new count", async () => {
    const before = await shown();
    expect(await termsNoticeChoiceAction({ userId: "u-Ana", leaveOut: true })).toBe("saved");
    expect(await send(2, { shown: before })).toEqual({ status: "changed" });
    h.provider = answers({ name: "rate_limit_exceeded", statusCode: 429, message: "x" });
    expect(await send(1)).toMatchObject({ tally: { pending: 1 } });
    h.provider = accepts;
    expect(await send(2)).toEqual({ status: "phrase" });
    expect(await send(1)).toMatchObject({ tally: { sent: 1 } });
    expect(new Set(h.sent.map((m) => m.to))).toEqual(new Set(["bea@studio.ca"]));
  });

  it("a second email for a new publish day needs the clear choice and its own words", async () => {
    rows().push({ id: "old", terms_version: "2026-12-10", terms_user_id: "u-Ana", recipient: "ana@studio.ca", payload: {}, state: "sent", lease: null, provider_id: "re_old", error_code: null });
    expect(await send(2)).toEqual({ status: "phrase" });
    expect(await send(2, { again: true })).toEqual({ status: "phrase" });
    expect(await send(1)).toMatchObject({ tally: { sent: 1 } });
    expect(h.sent.map((m) => m.to)).toEqual(["bea@studio.ca"]);
    expect(await send(1, { again: true, phrase: termsNoticePhrase(1, V, 1) })).toMatchObject({ tally: { sent: 1 } });
    expect(h.sent.map((m) => m.to)).toEqual(["bea@studio.ca", "ana@studio.ca"]);
  });

  it("a second press sends nothing, also from a page that was open before", async () => {
    const old = await shown();
    await send(2);
    expect(await send(2, { shown: old })).toEqual({ status: "changed" });
    expect(await send(2)).toEqual({ status: "nobody" });
    expect(h.sent).toHaveLength(2);
  });

  const together = async () => {
    const input = { mode: "send", shown: await shown(), phrase: termsNoticePhrase(2, V) };
    await settle(replayPair(() => termsNoticeAction(input)));
    return h.sent.map((m) => m.to).sort();
  };
  it("[seed 6710] two operators at once: each owner gets one", async () => {
    expect(await together()).toEqual(["ana@studio.ca", "bea@studio.ca"]);
  });
  it("negative control: without the once-only rule of the database the same two presses send twice", async () => {
    h.once = false;
    expect(await together()).toEqual(["ana@studio.ca", "ana@studio.ca", "bea@studio.ca", "bea@studio.ca"]);
  });

  it("a crash after the provider accepted: the row stays claimed and nobody gets a second one", async () => {
    h.finishBroken = true;
    expect(await send(2)).toMatchObject({ status: "done", tally: { uncertain: 2 } });
    h.finishBroken = false;
    expect(rows().map((r) => r.state)).toEqual(["sending", "sending"]);
    expect(await send(2)).toEqual({ status: "nobody" });
    expect(h.sent).toHaveLength(2);
  });

  it.each([
    ["no answer", async () => { throw new Error("socket"); }],
    ["a server error", answers({ name: "internal_server_error", statusCode: 500, message: "x" })],
    ["an answer without a number", answers({ name: "something_new", message: "x" })],
    ["no message id", async () => ({ data: {}, error: null })],
  ])("unknown (%s) is shown as unknown, alerts, and is never sent again", async (_name, provider) => {
    h.provider = provider;
    expect(await send(2)).toMatchObject({ tally: { uncertain: 2, sent: 0 } });
    expect(rows().map((r) => r.state)).toEqual(["uncertain", "uncertain"]);
    expect(h.alert).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.alert.mock.calls)).not.toContain("studio.ca");
    h.provider = accepts;
    expect(await send(2)).toEqual({ status: "nobody" });
    expect(h.sent).toHaveLength(2);
  });

  it("a final refusal is shown and not repeated; a clear refusal for now can be sent again by hand, to that one only", async () => {
    h.provider = async (to) => (to.startsWith("ana") ? { data: null, error: { name: "validation_error", statusCode: 422, message: "x" } } : { data: null, error: { name: "rate_limit_exceeded", statusCode: 429, message: "x" } });
    expect(await send(2)).toMatchObject({ tally: { failed: 1, pending: 1 } });
    expect(rows().map((r) => [r.state, r.error_code])).toEqual([["failed", "validation_error"], ["pending", "rate_limit_exceeded"]]);
    h.provider = accepts;
    expect(await send(1)).toMatchObject({ tally: { sent: 1 } });
    expect(h.sent.map((m) => m.to)).toEqual(["ana@studio.ca", "bea@studio.ca", "bea@studio.ca"]);
    expect(h.sent[1].key).toBe(h.sent[2].key);
  });

  it("one that still waits goes to the new address with the new name, once, and nobody who has one gets another", async () => {
    h.provider = async (to) => (to.startsWith("ana") ? { data: null, error: { name: "rate_limit_exceeded", statusCode: 429, message: "x" } } : accepts());
    expect(await send(2)).toMatchObject({ tally: { sent: 1, pending: 1 } });
    for (const s of h.studios as ReturnType<typeof person>[]) Object.assign(s.people[0], { email: "new-" + s.people[0].email, first_name: "Renamed" });
    h.provider = accepts;
    h.sent = [];
    expect(await send(1)).toMatchObject({ status: "done", otherText: 0, tally: { sent: 1 } });
    expect(h.sent.map((m) => m.to)).toEqual(["new-Ana@studio.ca".toLowerCase()]);
    expect(h.sent[0].text.startsWith("Hi Renamed,")).toBe(true);
    expect(await send(1)).toEqual({ status: "nobody" });
    expect(h.sent).toHaveLength(1);
  });

  it("an owner who accepted later is skipped until included, and then gets one", async () => {
    (h.studios[1] as ReturnType<typeof person>).people[0].accepted_on = V;
    const before = await shown();
    for (const count of [1, 2]) expect(await send(count)).toEqual({ status: "undecided" });
    expect(await termsNoticeAction({ shown: "" })).toMatchObject({ status: "dry_run", would: ["ana@studio.ca"] });
    expect([h.rows, h.sent]).toEqual([[], []]);
    expect(await termsNoticeChoiceAction({ userId: "u-Bea", leaveOut: true })).toBe("saved");
    expect(await send(2)).toEqual({ status: "phrase" });
    expect(await termsNoticeChoiceAction({ userId: "u-Bea", leaveOut: false })).toBe("saved");
    expect(await send(1, { shown: before })).toEqual({ status: "changed" });
    expect(await send(2)).toMatchObject({ tally: { sent: 2 } });
    expect(h.sent.map((m) => m.to)).toEqual(["ana@studio.ca", "bea@studio.ca"]);
  });

  it("a choice is saved for every login of the mailbox, a closed one too, in both directions", async () => {
    const [one, two, closed] = [person("Ana", "jane+a@studio.ca"), person("Bea", "jane+b@studio.ca"), person("Cleo", "jane+c@studio.ca")];
    closed.people[0].blocked = true;
    h.studios = [one, two, closed];
    for (const leaveOut of [true, false]) {
      expect(await termsNoticeChoiceAction({ userId: "u-Ana", leaveOut })).toBe("saved");
      expect([one, two, closed].map((s) => s.people[0].left_out)).toEqual([leaveOut, leaveOut, leaveOut]);
    }
  });
});

describe("a copy that is not the live site", () => {
  it.each(["preview", "development", ""])("VERCEL_ENV %s with the live address: sends nothing, saves nothing, checks nothing", async (env) => {
    await send(2);
    const before = JSON.stringify([h.rows, h.studios]);
    h.events = { re_1: "bounced", re_2: "bounced" };
    vi.stubEnv("VERCEL_ENV", env);
    expect(await termsNoticeDeliveryAction()).toEqual({ status: "wrong_place" });
    expect(await termsNoticeChoiceAction({ userId: "u-Ana", leaveOut: true })).toBe("wrong_place");
    expect(await send(2)).toEqual({ status: "stopped", stop: env === "preview" ? "preview" : "not_live" });
    expect(JSON.stringify([h.rows, h.studios])).toBe(before);
    expect(h.alert).not.toHaveBeenCalled();
  });
});

describe("what the provider says later", () => {
  it("shows a bounce, a delivery and what it may not read", async () => {
    h.studios = [person("Ana"), person("Bea"), person("Cleo"), person("Dora")];
    await send(4);
    h.events = { re_1: "bounced", re_2: "delivered", re_3: "sent" };
    expect(await settle(termsNoticeDeliveryAction())).toEqual({ status: "read", tally: { bounced: 1, delivered: 1, waiting: 1, unread: 1 } });
    expect(rows().map((r) => r.state)).toEqual(["bounced", "delivered", "sent", "sent"]);
    expect(h.alert).toHaveBeenCalledTimes(1);
    expect(h.sent).toHaveLength(4);
  });
});

it("[seed 6711] a repeated choice leaves one exclusion and mails only the included owner", async () => {
  expect(await replayPair(() => termsNoticeChoiceAction({ userId: "u-Ana", leaveOut: true }))).toEqual(["saved", "saved"]);
  expect(await send(1)).toMatchObject({ tally: { sent: 1 } });
  expect(h.sent.map(message => message.to)).toEqual(["bea@studio.ca"]);
});

it("[seed 6712] repeated delivery observations do not resend a notice", async () => {
  await send(2);
  h.events = { re_1: "delivered", re_2: "delivered" };
  const results = await settle(replayPair(() => termsNoticeDeliveryAction()));
  expect(results.map(result => result.status)).toEqual(["read", "read"]);
  expect(rows().map(row => row.state)).toEqual(["delivered", "delivered"]);
  expect(h.sent).toHaveLength(2);
  expect(h.alert).not.toHaveBeenCalled();
});
