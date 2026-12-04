import { beforeEach, describe, expect, it, vi } from "vitest";

// 0410 at the inbound route: STOP is recorded in the keyword ledger keyed (To, From) BEFORE the existing row stamps, and START is ONE
// ledger call that touches no client or waitlist row and creates no consent. A STOP ledger failure is a 500 so Twilio retries (the
// MessageSid makes the retry one event); a START ledger failure answers 200 (a late retry must not lift a newer STOP). Real: keyword parsing and the route. Substituted: the signature check and the database.

const h = vi.hoisted(() => ({
  validSignature: true,
  keywordAnswer: "recorded" as string | null,
  keywordError: false,
  calls: [] as string[],
  keywordArgs: [] as Array<Record<string, unknown>>,
  alerts: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/sms/twilio", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/twilio")>();
  return { ...real, validateTwilioFormRequest: () => h.validSignature };
});

vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: (input: Record<string, unknown>) => {
    h.alerts.push(input);
    return Promise.resolve();
  },
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const page = () => {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "not", "is", "order", "limit", "gt", "eq", "range"]) b[m] = () => b;
      b.then = (r: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(r);
      return b;
    };
    return {
      from(table: string) {
        h.calls.push(`from:${table}`);
        const b = page();
        b.update = () => {
          h.calls.push(`update:${table}`);
          return page();
        };
        b.insert = () => {
          h.calls.push(`insert:${table}`);
          return Promise.resolve({ error: null });
        };
        return b;
      },
      rpc(fn: string, args: Record<string, unknown>) {
        h.calls.push(`rpc:${fn}`);
        if (fn === "record_sms_keyword") {
          h.keywordArgs.push(args);
          return Promise.resolve(h.keywordError ? { data: null, error: { code: "XX" } } : { data: h.keywordAnswer, error: null });
        }
        return page();
      },
    };
  },
}));

const { POST } = await import("@/app/api/twilio/inbound-sms/route");

const FROM = "+16475551234";
const TO = "+16045550100";
const say = (Body: string, MessageSid = "SM1") =>
  POST(
    new Request("https://hone.care/api/twilio/inbound-sms", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "sig" },
      body: new URLSearchParams({ From: FROM, To: TO, Body, MessageSid }).toString(),
    }) as never,
  );

beforeEach(() => {
  process.env.TWILIO_AUTH_TOKEN = "token";
  h.validSignature = true;
  h.keywordAnswer = "recorded";
  h.keywordError = false;
  h.calls = [];
  h.keywordArgs = [];
  h.alerts = [];
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("STOP", () => {
  for (const body of ["STOP", "Stop.", "STOP!", "optout", "REVOKE"]) {
    it(`"${body}" is recorded for (To, From) with its MessageSid FIRST, then the existing row stamps run`, async () => {
      const res = await say(body);
      expect(res.status).toBe(200);
      expect(h.keywordArgs).toEqual([{ p_sender: TO, p_phone: FROM, p_kind: "stop", p_message_sid: "SM1" }]);
      expect(h.calls[0]).toBe("rpc:record_sms_keyword");
      expect(h.calls).toContain("from:clients");
    });
  }

  it("a ledger failure is a 500 before any row is read or stamped (Twilio retries)", async () => {
    h.keywordError = true;
    const res = await say("STOP");
    expect(res.status).toBe(500);
    expect(h.calls).toEqual(["rpc:record_sms_keyword"]);
  });

  it("a retried STOP (duplicate MessageSid) still runs the row stamps, so a failed first pass is completed", async () => {
    h.keywordAnswer = "duplicate";
    const res = await say("STOP");
    expect(res.status).toBe(200);
    expect(h.calls).toContain("from:clients");
  });
});

describe("STOP from a From the ledger cannot normalize (required test b)", () => {
  it("still stops: the ledger answers nothing_to_stop, the row stamps still run, and the send gate treats that stamp as a STOP", async () => {
    h.keywordAnswer = "nothing_to_stop";
    const res = await POST(
      new Request("https://hone.care/api/twilio/inbound-sms", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": "sig" },
        body: new URLSearchParams({ From: "555-0123", To: TO, Body: "STOP", MessageSid: "SM7" }).toString(),
      }) as never,
    );
    expect(res.status).toBe(200);
    expect(h.calls[0]).toBe("rpc:record_sms_keyword");
    expect(h.calls).toContain("from:clients");
    // The stamp then blocks at send time with no ledger event (tests/lib/sms/consent-ledger.test.ts, "a stamp with NO ledger event").
  });

  it("a free-text opt-out ('Stop texting me') is a STOP and reaches the ledger", async () => {
    await say("Stop texting me");
    expect(h.keywordArgs).toEqual([{ p_sender: TO, p_phone: FROM, p_kind: "stop", p_message_sid: "SM1" }]);
  });
});

describe("START", () => {
  for (const body of ["START", "unstop", "Start."]) {
    it(`"${body}" is one ledger call for (To, From): no row read or written, no consent, empty reply`, async () => {
      h.keywordAnswer = "restored";
      const res = await say(body, "SM2");
      expect(res.status).toBe(200);
      expect(await res.text()).not.toContain("<Message>");
      expect(h.keywordArgs).toEqual([{ p_sender: TO, p_phone: FROM, p_kind: "start", p_message_sid: "SM2" }]);
      expect(h.calls).toEqual(["rpc:record_sms_keyword"]);
    });
  }

  it("a START with nothing standing is a no-op answered 200", async () => {
    h.keywordAnswer = "noop";
    expect((await say("START")).status).toBe(200);
  });

  it("a ledger failure answers 200, not 500: a Twilio retry could land after a newer STOP and lift it (fails closed)", async () => {
    h.keywordError = true;
    const res = await say("START");
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("<Message>");
    // ...and an operator SEES it: one durable ops alert, no number in it.
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ severity: "warning", event: "twilio_inbound_start_record_failed", safeDetails: { twilio_message_sid: "SM1" } });
    expect(JSON.stringify(h.alerts[0])).not.toContain(FROM.slice(2));
  });

  it("a recorded START raises no alert", async () => {
    h.keywordAnswer = "restored";
    await say("START");
    expect(h.alerts).toEqual([]);
  });

  it("YES is not a START (Sam: START and UNSTOP only): nothing is read or written", async () => {
    const res = await say("YES");
    expect(res.status).toBe(200);
    expect(h.calls).toEqual([]);
  });

  it("an invalid signature is refused before any keyword", async () => {
    h.validSignature = false;
    expect((await say("START")).status).toBe(403);
    expect(h.calls).toEqual([]);
  });
});
