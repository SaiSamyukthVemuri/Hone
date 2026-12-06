import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  NEW_CLIENT_WAITLIST_SLUGS_ENV,
  NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV,
  NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED,
  NEW_CLIENT_WAITLIST_SMS_NEEDS_PHONE,
} from "@/lib/booking/new-client-waitlist";
import {
  WAITLIST_PHONE_INVALID,
  WAITLIST_PHONE_REQUIRED,
} from "@/lib/waitlist/signup-contact";

const STUDIO_ID = "33333333-3333-4333-8333-333333333333";
const SLUG = "durable-waitlist-studio";

const CANARY_NAME = "PII_CANARY_NAME_44551";
const CANARY_EMAIL = "pii_canary_44551@example.com";
const CANARY_PHONE = "+1-555-44551";

type Send = {
  namespace: string;
  studioId: string;
  eventScope?: string | null;
  to: string;
  subject: string;
  html: string;
  text: string;
};
type RpcCall = { fn: string; args: Record<string, unknown> };
type Outcome =
  | { status: "accepted"; messageId: string }
  | { status: "rejected"; code: string | null }
  | { status: "ambiguous"; reason: string };

const sends: Send[] = [];
const rpcCalls: RpcCall[] = [];
const tableAccess: string[] = [];
const consoleErrors: string[] = [];
const trace: string[] = [];

const scenario = {
  ownerEmail: "owner@studio.test" as string | null,
  rateLimited: false,
  commandResult: "created" as string | null,
  entryId: "entry-1" as string | null,
  commandError: null as { code: string } | null,
  commandThrows: false,
  adminClientThrows: false,
  studioOutcome: { status: "accepted", messageId: "re_studio_1" } as Outcome,
  clientOutcome: { status: "accepted", messageId: "re_client_1" } as Outcome,
  studioSendThrows: false,
  studioSendHangs: false,
  clientSendThrows: false,
  claimResult: "studio_disabled" as string,
  claimThrows: false,
};

function reset() {
  storedModeForTest = "waitlist";
  deferred.length = 0;
  sends.length = 0;
  rpcCalls.length = 0;
  tableAccess.length = 0;
  consoleErrors.length = 0;
  trace.length = 0;
  Object.assign(scenario, {
    ownerEmail: "owner@studio.test",
    rateLimited: false,
    commandResult: "created",
    entryId: "entry-1",
    commandError: null,
    commandThrows: false,
    adminClientThrows: false,
    studioOutcome: { status: "accepted", messageId: "re_studio_1" },
    clientOutcome: { status: "accepted", messageId: "re_client_1" },
    studioSendThrows: false,
    studioSendHangs: false,
    clientSendThrows: false,
    claimResult: "studio_disabled",
    claimThrows: false,
  });
}

let storedModeForTest: string | null = "waitlist";

vi.mock("@/lib/booking/new-client-admission", async (orig) => {
  const actual =
    await orig<typeof import("@/lib/booking/new-client-admission")>();
  return {
    ...actual,
    getNewClientAdmissionMode: vi.fn(
      async (studio: { slug: string | null }) =>
        actual.resolveAdmission({
          storedMode: storedModeForTest,
          storedSetAt: storedModeForTest == null ? null : "2026-09-30T12:00:00.000Z",
          readFailed: false,
          studioSlug: studio.slug,
        }),
    ),
  };
});

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const deferred: Array<() => Promise<void>> = [];
vi.mock("next/server", () => ({
  after: (work: () => Promise<void>) => {
    deferred.push(work);
  },
}));

async function flushPostResponse(): Promise<void> {
  const queued = deferred.splice(0, deferred.length);
  for (const work of queued) await work();
}

vi.mock("@/lib/rate-limit/public", () => ({
  limitNewClientBookingWaitlist: async () =>
    scenario.rateLimited ? { allowed: false, retryAfterSeconds: 60 } : { allowed: true },
  RATE_LIMIT_MESSAGE: "Too many requests right now. Please wait a moment and try again.",
}));

vi.mock("@/lib/booking/queries", () => ({
  getStudioBySlug: async () => ({
    id: STUDIO_ID,
    slug: SLUG,
    name: "Durable Waitlist Studio",
    owner_email: scenario.ownerEmail,
    timezone: "America/Toronto",
  }),
}));

vi.mock("@/lib/email/new-client-waitlist-send", () => ({
  sendWaitlistEmailIdempotent: async (opts: Send) => {
    sends.push(opts);
    trace.push(`send:${opts.namespace}`);
    if (opts.namespace === "studio") {
      if (scenario.studioSendHangs) return new Promise(() => {});
      if (scenario.studioSendThrows) throw new Error(`studio send exploded ${CANARY_EMAIL}`);
      return scenario.studioOutcome;
    }
    if (scenario.clientSendThrows) throw new Error(`client send exploded ${CANARY_EMAIL}`);
    return scenario.clientOutcome;
  },
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    if (scenario.adminClientThrows) throw new Error("SUPABASE_SERVICE_ROLE_KEY not set");
    return {
    from: (table: string) => {
      tableAccess.push(table);
      throw new Error(`the waitlist action must not touch tables directly: ${table}`);
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      trace.push(`rpc:${fn}`);
      if (fn === "claim_waitlist_join_ack_sms") {
        if (scenario.claimThrows) throw new Error(`claim exploded ${CANARY_PHONE}`);
        return { data: [{ result: scenario.claimResult }], error: null };
      }
      if (scenario.commandThrows) throw new Error(`transport exploded ${CANARY_EMAIL}`);
      if (scenario.commandError) return { data: null, error: scenario.commandError };
      return {
        data: [{ result: scenario.commandResult, entry_id: scenario.entryId }],
        error: null,
      };
    },
    };
  },
}));

const { submitNewClientBookingWaitlistAction } = await import(
  "@/app/book/[slug]/waitlist-actions"
);

function form(overrides: Record<string, string | null> = {}): FormData {
  const fd = new FormData();
  fd.set("slug", SLUG);
  fd.set("name", CANARY_NAME);
  fd.set("email", CANARY_EMAIL);
  fd.set("phone", CANARY_PHONE);
  fd.set("sms_consent_answer", "no");
  for (const [k, v] of Object.entries(overrides)) {
    if (v === null) fd.delete(k);
    else fd.set(k, v);
  }
  return fd;
}

const ORIGINAL_GATE = process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
const ORIGINAL_DURABLE = process.env[NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV];
function setEnv(name: string, v: string | undefined) {
  if (v === undefined) delete process.env[name];
  else process.env[name] = v;
}

const FAILED = "We couldn't record your waitlist request. Please try again in a moment.";
const UNCONFIRMED =
  "We couldn't confirm your waitlist request. Please contact the studio before submitting again.";

let errSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  reset();
  setEnv(NEW_CLIENT_WAITLIST_SLUGS_ENV, SLUG);
  setEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, SLUG);
  errSpy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
    consoleErrors.push(a.map(String).join(" "));
  });
});
afterEach(() => {
  errSpy.mockRestore();
  setEnv(NEW_CLIENT_WAITLIST_SLUGS_ENV, ORIGINAL_GATE);
  setEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, ORIGINAL_DURABLE);
});

describe("the database is the commit point", () => {
  it("`created` -> joined, and the command ran BEFORE any email", async () => {
    const result = await submitNewClientBookingWaitlistAction(form());
    expect(result).toEqual({ ok: true });
    expect(trace).toEqual(["rpc:join_new_client_waitlist_with_phone_and_sms_answer"]);
    await flushPostResponse();
    expect(trace).toEqual(["rpc:join_new_client_waitlist_with_phone_and_sms_answer", "send:studio", "send:client"]);
  });

  it("A REFUSED STUDIO NOTIFICATION STILL REPORTS JOINED", async () => {
    scenario.studioOutcome = { status: "rejected", code: "validation_error" };
    const result = await submitNewClientBookingWaitlistAction(form());
    await flushPostResponse();
    expect(result).toEqual({ ok: true });
    expect(rpcCalls).toHaveLength(1);
  });

  it("an AMBIGUOUS studio notification still reports joined", async () => {
    scenario.studioOutcome = { status: "ambiguous", reason: "timeout" };
    expect(await submitNewClientBookingWaitlistAction(form())).toEqual({ ok: true });
  });

  it("a THROWING studio notification still reports joined", async () => {
    scenario.studioSendThrows = true;
    expect(await submitNewClientBookingWaitlistAction(form())).toEqual({ ok: true });
    await flushPostResponse();
    expect(sends.map((s) => s.namespace)).toEqual(["studio", "client"]);
  });

  it("a THROWING client acknowledgement cannot downgrade the join either", async () => {
    scenario.clientSendThrows = true;
    expect(await submitNewClientBookingWaitlistAction(form())).toEqual({ ok: true });
  });

  it("NO studio recipient configured still reports joined, and sends nothing to the studio", async () => {
    scenario.ownerEmail = null;
    const result = await submitNewClientBookingWaitlistAction(form());
    expect(result).toEqual({ ok: true });
    await flushPostResponse();
    expect(sends.map((s) => s.namespace)).toEqual(["client"]);
  });

  it("passes the SERVER-RESOLVED studio id and the bounded submission, nothing else", async () => {
    await submitNewClientBookingWaitlistAction(form({ slug: "attacker-chosen-slug" }));
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe("join_new_client_waitlist_with_phone_and_sms_answer");
    expect(rpcCalls[0].args).toEqual({
      p_studio_id: STUDIO_ID,
      p_name: CANARY_NAME,
      p_email: CANARY_EMAIL,
      p_phone: CANARY_PHONE,
      p_legacy_bridge_waitlist: true,
      p_sms_consent: false,
    });
    for (const forbidden of ["p_status", "p_source", "p_joined_at", "p_entry_id", "p_id"]) {
      expect(Object.keys(rpcCalls[0].args)).not.toContain(forbidden);
    }
  });

  it("performs NO direct table access at all", async () => {
    await submitNewClientBookingWaitlistAction(form());
    expect(tableAccess).toEqual([]);
    expect(rpcCalls.map((c) => c.fn)).toEqual(["join_new_client_waitlist_with_phone_and_sms_answer"]);
  });
});

describe("0208 — the SMS answer is the visitor's own, and explicit", () => {
  it("a Yes reaches the command as `p_sms_consent: true`, with every other field unchanged", async () => {
    expect(await submitNewClientBookingWaitlistAction(form({ sms_consent_answer: "yes" }))).toEqual({
      ok: true,
    });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe("join_new_client_waitlist_with_phone_and_sms_answer");
    expect(rpcCalls[0].args).toEqual({
      p_studio_id: STUDIO_ID,
      p_name: CANARY_NAME,
      p_email: CANARY_EMAIL,
      p_phone: CANARY_PHONE,
      p_legacy_bridge_waitlist: true,
      p_sms_consent: true,
    });
  });

  it("a No joins exactly like a Yes: same answer to the visitor, same emails", async () => {
    expect(await submitNewClientBookingWaitlistAction(form({ sms_consent_answer: "no" }))).toEqual({
      ok: true,
    });
    await flushPostResponse();
    expect(rpcCalls.map((c) => c.args.p_sms_consent)).toEqual([false]);
    expect(sends.map((s) => s.namespace)).toEqual(["studio", "client"]);
  });

  for (const answer of ["no", "yes"] as const) {
    it(`SMS-04: a ${answer === "no" ? "No" : "Yes"} without a phone is refused before the lookup, the limiter and the command`, async () => {
      for (const [phone, error] of [
        [null, WAITLIST_PHONE_REQUIRED],
        ["", WAITLIST_PHONE_REQUIRED],
        ["   ", WAITLIST_PHONE_REQUIRED],
        ["\t\n", WAITLIST_PHONE_REQUIRED],
      ] as const) {
        const result = await submitNewClientBookingWaitlistAction(
          form({ sms_consent_answer: answer, phone }),
        );
        expect(result, JSON.stringify(phone)).toEqual({ ok: false, error });
      }
      expect(rpcCalls).toEqual([]);
      expect(tableAccess).toEqual([]);
      await flushPostResponse();
      expect(sends).toEqual([]);
    });

    it(`SMS-04: a ${answer === "no" ? "No" : "Yes"} with a number the sender could not text is refused, and nothing is written`, async () => {
      for (const phone of ["555-12", "12345", "not a phone", "+123", "020 7946 0958"]) {
        const result = await submitNewClientBookingWaitlistAction(
          form({ sms_consent_answer: answer, phone }),
        );
        expect(result, phone).toEqual({ ok: false, error: WAITLIST_PHONE_INVALID });
      }
      expect(rpcCalls).toEqual([]);
      await flushPostResponse();
      expect(sends).toEqual([]);
    });
  }

  it("SMS-04: a No with a usable number joins, and the number reaches the command as typed", async () => {
    expect(
      await submitNewClientBookingWaitlistAction(
        form({ sms_consent_answer: "no", phone: "  (416) 555-0100 " }),
      ),
    ).toEqual({ ok: true });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].args.p_phone).toBe("(416) 555-0100");
    expect(rpcCalls[0].args.p_sms_consent).toBe(false);
    await flushPostResponse();
    expect(sends.map((s) => s.namespace)).toEqual(["studio", "client"]);
  });

  for (const [label, value] of [
    ["missing", null],
    ["empty", ""],
    ["a checkbox's default value", "on"],
    ["a differently-cased Yes", "YES"],
    ["a boolean spelling", "true"],
  ] as const) {
    it(`an answer that is ${label} is NOT ANSWERED: refused before the lookup, the limiter and the command`, async () => {
      const result = await submitNewClientBookingWaitlistAction(form({ sms_consent_answer: value }));
      expect(result).toEqual({ ok: false, error: NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED });
      expect(rpcCalls).toEqual([]);
      expect(tableAccess).toEqual([]);
      await flushPostResponse();
      expect(sends).toEqual([]);
    });
  }

  it("the refusal copy names the form, never the studio or the queue", () => {
    for (const copy of [
      NEW_CLIENT_WAITLIST_SMS_ANSWER_REQUIRED,
      NEW_CLIENT_WAITLIST_SMS_NEEDS_PHONE,
      WAITLIST_PHONE_REQUIRED,
      WAITLIST_PHONE_INVALID,
    ]) {
      expect(copy).not.toMatch(/full|capacity|queue|position|already/i);
    }
  });
});

describe("duplicate submission", () => {
  it("is calm, idempotent, and sends NOTHING", async () => {
    scenario.commandResult = "already_waiting";
    const result = await submitNewClientBookingWaitlistAction(form());
    expect(result).toEqual({ ok: true });
    expect(sends).toHaveLength(0);
  });

  it("is not an error, so it does not invite a third submission", async () => {
    scenario.commandResult = "already_waiting";
    const result = await submitNewClientBookingWaitlistAction(form());
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/try again|error/i);
  });

  it("still creates NO second row and NO second notification", async () => {
    scenario.commandResult = "already_waiting";
    await submitNewClientBookingWaitlistAction(form());
    expect(rpcCalls.map((c) => c.fn)).toEqual(["join_new_client_waitlist_with_phone_and_sms_answer"]);
    expect(sends).toHaveLength(0);
    expect(tableAccess).toEqual([]);
  });

  it("is still visible to the OPERATOR, in a PII-free log line", async () => {
    scenario.commandResult = "already_waiting";
    await submitNewClientBookingWaitlistAction(form());
    const line = consoleErrors.find((l) =>
      l.includes("new_client_waitlist_duplicate_submission"),
    );
    expect(line).toBeDefined();
    const parsed = JSON.parse(line!);
    expect(parsed.studioId).toBe(STUDIO_ID);
    expect(line).not.toContain(CANARY_NAME);
    expect(line).not.toContain(CANARY_EMAIL);
    expect(line).not.toContain(CANARY_PHONE);
  });
});

describe("a duplicate is externally indistinguishable from a fresh join", () => {
  async function resultFor(commandResult: string) {
    reset();
    setEnv(NEW_CLIENT_WAITLIST_SLUGS_ENV, SLUG);
    setEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, SLUG);
    scenario.commandResult = commandResult;
    return submitNewClientBookingWaitlistAction(form());
  }

  it("returns a BYTE-IDENTICAL value for `created` and `already_waiting`", async () => {
    const created = await resultFor("created");
    const duplicate = await resultFor("already_waiting");
    expect(duplicate).toEqual(created);
    expect(JSON.stringify(duplicate)).toBe(JSON.stringify(created));
    expect(Object.keys(duplicate as object)).toEqual(["ok"]);
  });

  it("stays identical even when the studio notification is NOT accepted", async () => {
    reset();
    setEnv(NEW_CLIENT_WAITLIST_SLUGS_ENV, SLUG);
    setEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, SLUG);
    scenario.commandResult = "created";
    scenario.studioOutcome = { status: "rejected", code: "validation_error" };
    const failedNotice = await submitNewClientBookingWaitlistAction(form());

    const duplicate = await resultFor("already_waiting");
    expect(JSON.stringify(failedNotice)).toBe(JSON.stringify(duplicate));
  });

  it("carries no field, code or wording that could name either outcome", async () => {
    for (const outcome of ["created", "already_waiting"]) {
      const serialized = JSON.stringify(await resultFor(outcome));
      expect(serialized).toBe('{"ok":true}');
      for (const leak of [/already/i, /waiting/i, /duplicate/i, /joined/i, /unconfirmed/i, /notification/i]) {
        expect(serialized, `${outcome} leaked ${leak}`).not.toMatch(leak);
      }
    }
  });

  it("NEITHER outcome awaits a provider call before answering", async () => {
    for (const outcome of ["created", "already_waiting"]) {
      reset();
      setEnv(NEW_CLIENT_WAITLIST_SLUGS_ENV, SLUG);
      setEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, SLUG);
      scenario.commandResult = outcome;

      await submitNewClientBookingWaitlistAction(form());

      expect(sends, `${outcome} sent mail before responding`).toHaveLength(0);
      expect(trace, `${outcome} awaited more than the command`).toEqual([
        "rpc:join_new_client_waitlist_with_phone_and_sms_answer",
      ]);
    }
  });

  it("only the FRESH join schedules post-response work — a duplicate mails nobody", async () => {
    reset();
    setEnv(NEW_CLIENT_WAITLIST_SLUGS_ENV, SLUG);
    setEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, SLUG);
    scenario.commandResult = "already_waiting";
    await submitNewClientBookingWaitlistAction(form());
    expect(deferred).toHaveLength(0);
    await flushPostResponse();
    expect(sends).toHaveLength(0);

    reset();
    setEnv(NEW_CLIENT_WAITLIST_SLUGS_ENV, SLUG);
    setEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, SLUG);
    scenario.commandResult = "created";
    await submitNewClientBookingWaitlistAction(form());
    expect(deferred).toHaveLength(1);
    await flushPostResponse();
    expect(sends.map((s) => s.namespace)).toEqual(["studio", "client"]);
  });

  it("a HANGING provider cannot slow the answer for either outcome", async () => {
    for (const outcome of ["created", "already_waiting"]) {
      reset();
      setEnv(NEW_CLIENT_WAITLIST_SLUGS_ENV, SLUG);
      setEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, SLUG);
      scenario.commandResult = outcome;
      scenario.studioSendHangs = true;

      const answered = await Promise.race([
        submitNewClientBookingWaitlistAction(form()).then(() => "answered" as const),
        new Promise<"hung">((r) => setTimeout(() => r("hung"), 1_000)),
      ]);
      expect(answered, `${outcome} blocked on the provider`).toBe("answered");
    }
    deferred.length = 0;
  });

  it("renders ONE confirmation panel, whose props cannot carry the outcome", async () => {
    const { NewClientWaitlistJoinedPanel } = await import(
      "@/app/book/[slug]/NewClientWaitlistForm"
    );
    const first = renderToStaticMarkup(
      createElement(NewClientWaitlistJoinedPanel, { studioName: "Willow Electrolysis" }),
    );
    const second = renderToStaticMarkup(
      createElement(NewClientWaitlistJoinedPanel, { studioName: "Willow Electrolysis" }),
    );
    expect(second).toBe(first);
    expect(first).toContain("You\u2019re on the waitlist.");
    expect(first).not.toMatch(/already on this studio/i);
    expect(first).not.toMatch(/couldn\u2019t confirm the notification/i);
  });

  it("the whole form module contains neither removed message", async () => {
    const src = readFileSync(
      path.resolve(__dirname, "../../../app/book/[slug]/NewClientWaitlistForm.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/already on this studio/i);
    expect(src).not.toMatch(/confirm the notification to the studio/i);
  });
});

describe("refusals leave nothing committed and say so", () => {
  it.each(["invalid_input", "studio_not_found", "unknown", "some_future_code", null])(
    "`%s` -> the generic failure message, with no email sent",
    async (code) => {
      scenario.commandResult = code;
      const result = await submitNewClientBookingWaitlistAction(form());
      expect(result).toEqual({ ok: false, error: FAILED });
      expect(sends).toHaveLength(0);
    },
  );

  it("every refusal reads IDENTICALLY, so the command's codes cannot be probed", async () => {
    const messages = new Set<string>();
    for (const code of ["invalid_input", "studio_not_found", "unknown"]) {
      reset();
      scenario.commandResult = code;
      const result = await submitNewClientBookingWaitlistAction(form());
      if (!result.ok) messages.add(result.error);
    }
    expect(messages.size).toBe(1);
  });
});

describe("transport failures are classified honestly", () => {
  it.each([
    ["42883", "undefined_function — the command is not deployed (rollout skew)"],
    ["PGRST202", "PostgREST has no such function in its schema cache"],
    ["57014", "query_canceled / statement timeout"],
    ["23514", "check_violation"],
    ["42501", "insufficient_privilege"],
    ["40001", "serialization_failure"],
  ])("a RETURNED database error (%s) is a definite failure, not a dead end", async (code) => {
    scenario.commandError = { code };
    expect(await submitNewClientBookingWaitlistAction(form())).toEqual({
      ok: false,
      error: FAILED,
    });
    expect(sends).toHaveLength(0);
  });

  it("NO error code is AMBIGUOUS: supabase-js reports a lost response that way", async () => {
    scenario.commandError = { code: "" };
    expect(await submitNewClientBookingWaitlistAction(form())).toEqual({
      ok: false,
      error: UNCONFIRMED,
    });
    expect(sends).toHaveLength(0);
  });

  it.each(["08006", "08003", "08000"])(
    "SQLSTATE class 08 (%s, connection exception) stays AMBIGUOUS",
    async (code) => {
      scenario.commandError = { code };
      expect(await submitNewClientBookingWaitlistAction(form())).toEqual({
        ok: false,
        error: UNCONFIRMED,
      });
    },
  );

  it("logs which way it classified, so a misfiled code is visible", async () => {
    scenario.commandError = { code: "57014" };
    await submitNewClientBookingWaitlistAction(form());
    const definite = consoleErrors.find((l) =>
      l.includes("new_client_waitlist_command_failed"),
    );
    expect(JSON.parse(definite!)).toMatchObject({ code: "57014", outcome: "definite" });

    reset();
    scenario.commandError = { code: "08006" };
    await submitNewClientBookingWaitlistAction(form());
    const inDoubt = consoleErrors.find((l) =>
      l.includes("new_client_waitlist_command_failed"),
    );
    expect(JSON.parse(inDoubt!)).toMatchObject({ code: "08006", outcome: "in_doubt" });
  });

  it("still names the rollout skew distinctly — its fix is an operator action", async () => {
    scenario.commandError = { code: "42883" };
    await submitNewClientBookingWaitlistAction(form());
    expect(
      consoleErrors.some((l) => l.includes("new_client_waitlist_command_not_deployed")),
    ).toBe(true);
  });

  it("a MISSING service-role key is a definite failure, not an ambiguous one", async () => {
    scenario.adminClientThrows = true;
    expect(await submitNewClientBookingWaitlistAction(form())).toEqual({
      ok: false,
      error: FAILED,
    });
    expect(rpcCalls).toHaveLength(0);
    expect(sends).toHaveLength(0);
  });

  it("a THROW at transport level is ambiguous, never a claimed join", async () => {
    scenario.commandThrows = true;
    expect(await submitNewClientBookingWaitlistAction(form())).toEqual({
      ok: false,
      error: UNCONFIRMED,
    });
  });
});

describe("notification idempotency is scoped to the join", () => {
  it("both sends carry the durable entry id as their event scope", async () => {
    await submitNewClientBookingWaitlistAction(form());
    await flushPostResponse();
    expect(sends.map((s) => [s.namespace, s.eventScope])).toEqual([
      ["studio", "entry-1"],
      ["client", "entry-1"],
    ]);
  });

  it("a REJOIN with identical details gets a DIFFERENT scope", async () => {
    await submitNewClientBookingWaitlistAction(form());
    await flushPostResponse();
    const firstJoin = sends.map((s) => s.eventScope);

    reset();
    scenario.entryId = "entry-2";
    await submitNewClientBookingWaitlistAction(form());
    await flushPostResponse();

    expect(firstJoin).toEqual(["entry-1", "entry-1"]);
    expect(sends.map((s) => s.eventScope)).toEqual(["entry-2", "entry-2"]);
  });

  it("the MESSAGE is unchanged between the two joins except the per-join subject reference", async () => {
    const REF = / · Ref [2-9A-HJKMNP-Z]{6}$/;
    await submitNewClientBookingWaitlistAction(form());
    await flushPostResponse();
    const first = sends.map((s) => ({ to: s.to, subject: s.subject.replace(REF, ""), text: s.text }));
    const firstSubjects = sends.map((s) => s.subject);
    reset();
    scenario.entryId = "entry-2";
    await submitNewClientBookingWaitlistAction(form());
    await flushPostResponse();
    expect(sends.map((s) => ({ to: s.to, subject: s.subject.replace(REF, ""), text: s.text }))).toEqual(first);
    for (const [i, s] of sends.entries()) {
      expect(s.subject).toMatch(REF);
      expect(s.subject).not.toBe(firstSubjects[i]);
    }
  });

  it("no entry id means NO scope, never a wrong one", async () => {
    scenario.entryId = null;
    await submitNewClientBookingWaitlistAction(form());
    await flushPostResponse();
    expect(sends.map((s) => s.eventScope)).toEqual([null, null]);
  });
});

describe("the gate still governs everything", () => {
  it("a studio NOT in the waitlist gate never reaches the command", async () => {
    storedModeForTest = null;
    setEnv(NEW_CLIENT_WAITLIST_SLUGS_ENV, "some-other-studio");
    expect(await submitNewClientBookingWaitlistAction(form())).toEqual({
      ok: false,
      error: FAILED,
    });
    expect(rpcCalls).toHaveLength(0);
  });

  it("a rate-limited submission never reaches the command", async () => {
    scenario.rateLimited = true;
    const result = await submitNewClientBookingWaitlistAction(form());
    expect(result.ok).toBe(false);
    expect(rpcCalls).toHaveLength(0);
  });

  it("invalid input never reaches the command", async () => {
    const result = await submitNewClientBookingWaitlistAction(form({ email: "nope" }));
    expect(result).toEqual({ ok: false, error: "Enter a valid email address." });
    expect(rpcCalls).toHaveLength(0);
  });

  it("the durable env list no longer gates a CUT-OVER studio", async () => {
    for (const value of [undefined, "", "   ", `${SLUG}-archive,other-studio`, "attacker-chosen-slug"]) {
      reset();
      setEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, value);
      const result = await submitNewClientBookingWaitlistAction(form());
      expect(
        rpcCalls.length,
        `durable list ${JSON.stringify(value)} must not stop the command`,
      ).toBe(1);
      expect(result.ok).toBe(true);
    }
  });

  it("REGRESSION: dropping the durable slug cannot make a CUT-OVER join email-only", async () => {
    reset();
    setEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, SLUG);
    await submitNewClientBookingWaitlistAction(form());
    const withFlag = rpcCalls.length;
    reset();
    setEnv(NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV, undefined);
    await submitNewClientBookingWaitlistAction(form());
    expect(rpcCalls.length, "the row is written either way").toBe(withFlag);
    expect(withFlag).toBe(1);
  });

  it("the action carries no email-only commit branch at all", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("app/book/[slug]/waitlist-actions.ts", "utf8");
    expect(src).not.toMatch(/isNewClientWaitlistDurableEnabled\s*\(/);
    expect(src).not.toMatch(/\?\s*submitToDurableWaitlist/);
  });
});

describe("PII never leaves the emails and the row", () => {
  it("no log line carries the name, email or phone — on any outcome", async () => {
    const outcomes: Array<() => void> = [
      () => { scenario.commandResult = "already_waiting"; },
      () => { scenario.commandResult = "invalid_input"; },
      () => { scenario.commandThrows = true; },
      () => { scenario.adminClientThrows = true; },
      () => { scenario.commandError = { code: "57014" }; },
      () => { scenario.studioOutcome = { status: "rejected", code: "validation_error" }; },
      () => { scenario.studioOutcome = { status: "ambiguous", reason: "timeout" }; },
      () => { scenario.ownerEmail = null; },
      () => { scenario.studioSendThrows = true; },
      () => { scenario.clientSendThrows = true; },
    ];
    for (const apply of outcomes) {
      reset();
      apply();
      await submitNewClientBookingWaitlistAction(form());
      await flushPostResponse();
      const logs = consoleErrors.join("\n");
      expect(logs).not.toContain(CANARY_NAME);
      expect(logs).not.toContain(CANARY_EMAIL);
      expect(logs).not.toContain(CANARY_PHONE);
    }
  });

  it("logs the studio id and a non-identifying classification instead", async () => {
    scenario.commandResult = "invalid_input";
    await submitNewClientBookingWaitlistAction(form());
    const line = consoleErrors.find((l) => l.includes("new_client_waitlist_command_refused"));
    expect(line).toBeDefined();
    const parsed = JSON.parse(line!);
    expect(parsed.studioId).toBe(STUDIO_ID);
    expect(parsed.result).toBe("invalid_input");
  });

  it("a provider error NAME is logged, never its message", async () => {
    scenario.studioOutcome = { status: "rejected", code: "validation_error" };
    await submitNewClientBookingWaitlistAction(form());
    await flushPostResponse();
    const line = consoleErrors.find((l) =>
      l.includes("new_client_waitlist_studio_email_not_accepted"),
    );
    expect(line).toBeDefined();
    expect(JSON.parse(line!).detail).toBe("validation_error");
  });
});
describe("Stage B records what closed, and what is still open", () => {
  const RISKS = readFileSync(
    path.resolve(__dirname, "../../../docs/03_SECURITY_AND_PRIVACY.md"),
    "utf8",
  );
  const ENV_DOC = readFileSync(
    path.resolve(__dirname, "../../../docs/10_DEPLOYMENT_AND_ENV.md"),
    "utf8",
  );
  const ACTION = readFileSync(
    path.resolve(__dirname, "../../../app/book/[slug]/waitlist-actions.ts"),
    "utf8",
  );

  it("ANTI-VACUITY: the durable write path is still present", () => {
    expect(ACTION).toContain('rpc("join_new_client_waitlist_with_phone_and_sms_answer"');
  });

  it("still records it as a studio-scoped personal-data class", () => {
    expect(RISKS).toContain("New-client waitlist prospect data");
    expect(RISKS).toContain("studio-scoped personal-data class");
  });

  it("records the disclosure as CLOSED, and the claim is backed by the page itself", () => {
    expect(RISKS).toContain("the public privacy notice now covers it");
    expect(RISKS).not.toContain("public privacy notice does not yet cover it");
    const policy = readFileSync(
      path.resolve(__dirname, "../../../app/privacy/page.tsx"),
      "utf8",
    );
    expect(policy).toContain("<strong>Prospective clients</strong>");
    expect(policy).toContain("From prospective clients directly");
  });

  it("records that the export gap and the absent purge policy are STILL OPEN", () => {
    expect(RISKS).toMatch(/STILL OPEN — not in the `\/settings\/data` studio export/);
    expect(RISKS).toMatch(/STILL OPEN — no timed purge/);
    expect(RISKS).toContain("terminal `removed` transition that retains the row");
    expect(RISKS).toContain("does not invent one");
  });

  it("records that the notice distinguishes the two commit points", () => {
    expect(RISKS).toContain(
      "distinguishes the two commit points rather than claiming one for everybody",
    );
    expect(RISKS).toContain("gets no record on Hone's side at all");
    const policy = readFileSync(
      path.resolve(__dirname, "../../../app/privacy/page.tsx"),
      "utf8",
    );
    expect(policy).toContain("<strong>Where the waitlist is kept with us</strong>");
    expect(policy).toContain("<strong>Where it is not kept with us</strong>");
    expect(policy).not.toContain("we store it for that studio");
  });

  it("warns that a green deploy-time check is NOT proof of activation", () => {
    expect(ENV_DOC).toContain("A green check is not proof of activation.");
    expect(ENV_DOC).toContain("CONFIGURED NORMALISED ENTRIES");
    expect(ENV_DOC).toContain("upper bound on what could activate");
    const gate = readFileSync(
      path.resolve(__dirname, "../../../scripts/check-production-env-gates.mjs"),
      "utf8",
    );
    expect(gate).toContain("distinct normalised configuration");
    expect(gate).not.toMatch(/explicitly enables/);
  });

  it("records all THREE WAIT-01 outcomes, not two", () => {
    expect(RISKS).toContain("It states all three WAIT-01 outcomes, not two");
    expect(RISKS).toContain("where Hone knows the request was not sent");
    expect(RISKS).toContain("an ambiguous send is deliberately");
    expect(RISKS).toMatch(/\*\*not\*\* reported as a failure/);
    expect(RISKS).not.toContain("is not accepted is reported as failed");
    const policy = readFileSync(
      path.resolve(__dirname, "../../../app/privacy/page.tsx"),
      "utf8",
    );
    expect(policy).toContain("If we know the request was not sent");
    expect(policy).toContain("If the outcome is uncertain instead");
    expect(policy).toContain("accepted the message for sending");
  });

  it("the runtime module describes the gate as report-only", () => {
    const mod = readFileSync(
      path.resolve(__dirname, "../../../lib/booking/new-client-waitlist.ts"),
      "utf8",
    );
    expect(mod).toContain("WHAT REPLACED IT IS REPORT-ONLY");
    expect(mod).toContain("Gate 4 is report-only.");
    expect(mod).toContain(
      "It does not fail the\n * build solely because of NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS.",
    );
    expect(mod).toContain("Runtime exact-membership is the activation control.");
    expect(mod).toMatch(/DO NOT RELY ON THE GATE TO CATCH A MISTYPED SLUG/);
    expect(mod).not.toMatch(/production build (?:still )?aborts/i);
    expect(mod).toMatch(/THERE IS NO GLOBAL ENABLE, BY CONSTRUCTION/);
    expect(mod).toMatch(/DEFAULT OFF/);
  });

  it("records that the deploy-time check is report-only, not an adjudicator", () => {
    expect(ENV_DOC).toContain("report-only");
    expect(ENV_DOC).toContain("not the domain of `studios.slug`");
    expect(ENV_DOC).toContain("non-blocking WARNING");
    expect(RISKS).toContain("report-only");
    const gate = readFileSync(
      path.resolve(__dirname, "../../../scripts/check-production-env-gates.mjs"),
      "utf8",
    );
    const guard = gate.slice(gate.indexOf("Gate 4, WAIT-02B Stage-B durable waitlist"));
    expect(guard).toMatch(/WARN stage-b-durable-waitlist-env/);
    expect(guard).not.toMatch(/failed = true/);
    expect(guard).not.toMatch(/FAIL stage-b-durable-waitlist-env/);
    const m0010 = readFileSync(
      path.resolve(__dirname, "../../../supabase/migrations/0010_booking_v1.sql"),
      "utf8",
    );
    expect(m0010).toContain("add column if not exists slug text");
    expect(m0010).toContain("add constraint studios_slug_unique unique (slug)");
    expect(m0010).not.toMatch(/studios_slug_(?:format|shape|length)_check/);
  });

  it("states the CONSEQUENCE: activation stays explicit, and HAS been taken", () => {
    expect(RISKS).toContain("ONE STUDIO WAS ENABLED at every instant a durable row was written");
    expect(RISKS).toContain("Activation is an explicit operator step");
    expect(RISKS).toContain("it has been taken for one studio");
    expect(ENV_DOC).toContain("DATED EVIDENCE, NOT A CURRENT READING");
    expect(ENV_DOC).toContain("2026-08-25T22:27Z");
    expect(ENV_DOC).toContain("release decision, never a configuration tweak");
    expect(ENV_DOC).toContain("confirm the §13 notice process");
    expect(ENV_DOC).toContain("The value is Sensitive and was NOT read");
  });
});

describe("no studio is enabled at merge time", () => {
  const REPO = path.resolve(__dirname, "../../../");
  const read = (rel: string) => readFileSync(path.join(REPO, rel), "utf8");

  function filesNamingTheFlag(): string[] {
    return execSync(
      `git grep -l NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS -- . ':!*.md' ':!docs/production/migration-state.json' || true`,
      { cwd: REPO },
    )
      .toString()
      .trim()
      .split("\n")
      .filter(Boolean)
      .sort();
  }

  it("only the module that reads it, the e2e harness and its own tests name it", () => {
    expect(filesNamingTheFlag()).toEqual([
      "e2e/helpers/local-env.ts",
      "lib/booking/new-client-waitlist-durability-bridge.ts",
      "lib/booking/new-client-waitlist.ts",
      "scripts/check-production-env-gates.mjs",
      "tests/app/book/new-client-waitlist-durable-commit.test.ts",
      "tests/app/privacy/waitlist-prospect-disclosure.test.ts",
      "tests/scripts/check-production-env-gates.test.ts",
    ]);
  });

  it("the module that reads it assigns it NO value", () => {
    const mod = read("lib/booking/new-client-waitlist.ts");
    expect(mod).toContain(
      'NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV =\n  "NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS"',
    );
    expect(mod).not.toMatch(/NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS\s*[:=]\s*"[^"]+"/);
  });

  it("the ONLY assignment anywhere is the e2e harness, and only to its reserved slug", () => {
    const env = read("e2e/helpers/local-env.ts");
    const assigned = [
      ...env.matchAll(/NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS:\s*"([^"]*)"/g),
    ].map((m) => m[1]);
    expect(assigned).toEqual(["e2e-waitlist-p0"]);
  });

  it("WILLOW IS NOT CONFIGURED INTO THE FLAG ANYWHERE", () => {
    const assignments: string[] = [];
    for (const file of filesNamingTheFlag()) {
      for (const m of read(file).matchAll(
        /NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS"?\s*[:=]\s*"([^"]*)"/g,
      )) {
        assignments.push(m[1]);
      }
    }
    expect(assignments).toEqual(["e2e-waitlist-p0"]);
    for (const value of assignments) {
      expect(value.toLowerCase()).not.toContain("willow");
    }
  });

  it("no committed environment file sets it", () => {
    const example = read(".env.local.example");
    expect(example).not.toContain("NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS");
  });
});

describe("SMS-04 — the join text is asked for once, and only for a new Yes", () => {
  const claims = () => rpcCalls.filter((c) => c.fn === "claim_waitlist_join_ack_sms");

  it("a created Yes: nothing before the response; afterwards exactly ONE claim, for THIS entry", async () => {
    expect(await submitNewClientBookingWaitlistAction(form({ sms_consent_answer: "yes" }))).toEqual({
      ok: true,
    });
    expect(claims(), "the claim must not run before the response").toEqual([]);
    await flushPostResponse();
    expect(claims()).toEqual([
      { fn: "claim_waitlist_join_ack_sms", args: { p_studio_id: STUDIO_ID, p_entry_id: "entry-1" } },
    ]);
  });

  it("is started BEFORE the two emails", async () => {
    await submitNewClientBookingWaitlistAction(form({ sms_consent_answer: "yes" }));
    await flushPostResponse();
    expect(trace).toEqual([
      "rpc:join_new_client_waitlist_with_phone_and_sms_answer",
      "rpc:claim_waitlist_join_ack_sms",
      "send:studio",
      "send:client",
    ]);
  });

  it("a studio email that never answers cannot hold the text back", async () => {
    scenario.studioSendHangs = true;
    await submitNewClientBookingWaitlistAction(form({ sms_consent_answer: "yes" }));
    const queued = deferred.splice(0, deferred.length);
    expect(queued).toHaveLength(1);
    void queued[0]!();
    await new Promise((r) => setTimeout(r, 0));
    expect(claims()).toHaveLength(1);
  });

  it("a No: the person joins and is emailed, and NO claim is made", async () => {
    expect(await submitNewClientBookingWaitlistAction(form({ sms_consent_answer: "no" }))).toEqual({
      ok: true,
    });
    await flushPostResponse();
    expect(claims()).toEqual([]);
    expect(sends.map((s) => s.namespace)).toEqual(["studio", "client"]);
  });

  it("a DUPLICATE submission with a Yes: no claim, nothing scheduled, the same answer", async () => {
    scenario.commandResult = "already_waiting";
    expect(await submitNewClientBookingWaitlistAction(form({ sms_consent_answer: "yes" }))).toEqual({
      ok: true,
    });
    expect(deferred).toHaveLength(0);
    await flushPostResponse();
    expect(claims()).toEqual([]);
    expect(sends).toEqual([]);
  });

  it("a command that refused, failed or lost its answer: no claim", async () => {
    for (const set of [
      () => (scenario.commandResult = "invalid_input"),
      () => (scenario.commandResult = "studio_not_found"),
      () => (scenario.commandError = { code: "P0001" }),
      () => (scenario.commandError = { code: "" }),
      () => (scenario.commandThrows = true),
    ]) {
      reset();
      set();
      await submitNewClientBookingWaitlistAction(form({ sms_consent_answer: "yes" }));
      await flushPostResponse();
      expect(claims()).toEqual([]);
    }
  });

  it("a created entry with no id from the command: no claim (nothing to name)", async () => {
    scenario.entryId = null;
    await submitNewClientBookingWaitlistAction(form({ sms_consent_answer: "yes" }));
    await flushPostResponse();
    expect(claims()).toEqual([]);
  });

  it("a claim that throws changes nothing the visitor sees or the emails, and logs no number", async () => {
    scenario.claimThrows = true;
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
      logs.push(a.map(String).join(" "));
    });
    try {
      expect(await submitNewClientBookingWaitlistAction(form({ sms_consent_answer: "yes" }))).toEqual({
        ok: true,
      });
      await flushPostResponse();
    } finally {
      logSpy.mockRestore();
    }
    expect(claims()).toHaveLength(1);
    expect(sends.map((s) => s.namespace)).toEqual(["studio", "client"]);
    for (const line of [...logs, ...consoleErrors]) {
      expect(line).not.toContain(CANARY_PHONE);
      expect(line).not.toContain(CANARY_EMAIL);
      expect(line).not.toContain(CANARY_NAME);
    }
  });
});
