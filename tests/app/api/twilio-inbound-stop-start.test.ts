import { beforeEach, describe, expect, it, vi } from "vitest";
import { pagedSource } from "@/tests/lib/sms/helpers/postgrest-pages";
import { FREE_TEXT_STOP_REPLY } from "@/lib/sms/appointment-sms-copy";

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
  alertThrows: false,
  clients: [] as Array<{ id: string; studio_id: string; phone: string | null; sms_opted_out_at: string | null }>,
  stamps: [] as Array<Record<string, unknown>>,
  stopState: { occurred_at: "2026-12-05T10:00:00.123+00:00", lifted: false } as { occurred_at: string; lifted: boolean } | null,
}));

vi.mock("@/lib/sms/twilio", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/twilio")>();
  return { ...real, validateTwilioFormRequest: () => h.validSignature };
});

vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: (input: Record<string, unknown>) => {
    h.alerts.push(input);
    if (h.alertThrows) throw new Error("alert sink down");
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
    const clientSource = pagedSource(() => h.clients);
    return {
      from(table: string) {
        h.calls.push(`from:${table}`);
        const b = table === "clients" ? { ...clientSource.query() } : page();
        b.update = (payload: Record<string, unknown>) => {
          h.calls.push(`update:${table}`);
          h.stamps.push(payload);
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
        if (fn === "sms_stop_event_state") return Promise.resolve({ data: h.stopState, error: null });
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
  h.alertThrows = false;
  h.clients = [];
  h.stamps = [];
  h.stopState = { occurred_at: "2026-12-05T10:00:00.123+00:00", lifted: false };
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

describe("row stamps follow the ledger STOP (Willow 3)", () => {
  const row = () => ({ id: "c1", studio_id: "s1", phone: "(647) 555-1234", sms_opted_out_at: null });

  it("a client row is stamped with the ledger STOP's own time, not the request time", async () => {
    h.clients = [row()];
    const res = await say("STOP");
    expect(res.status).toBe(200);
    expect(h.stamps).toEqual([{ sms_opted_out_at: "2026-12-05T10:00:00.123Z", sms_opt_out_source: "twilio_stop" }]);
  });

  it("a Twilio retry of a STOP that a later START already lifted stamps nothing", async () => {
    h.clients = [row()];
    h.keywordAnswer = "duplicate";
    h.stopState = { occurred_at: "2026-12-05T10:00:00.123+00:00", lifted: true };
    const res = await say("STOP");
    expect(res.status).toBe(200);
    expect(h.stamps).toEqual([]);
    expect(h.calls).not.toContain("rpc:suppress_waitlist_prospects");
  });
});

describe("free-text opt-outs get Hone's own confirmation; keywords do not (Willow 4)", () => {
  it("'stop texting me' replies with the one-line confirmation", async () => {
    const xml = await (await say("stop texting me")).text();
    expect(xml).toContain(`<Message>${FREE_TEXT_STOP_REPLY}</Message>`);
  });

  it("the keyword STOP keeps the empty response (the carrier confirms it)", async () => {
    expect(await (await say("STOP")).text()).not.toContain("<Message>");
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

  it("an alert that throws does not change the answer", async () => {
    h.keywordError = true;
    h.alertThrows = true;
    const res = await say("START");
    expect(res.status).toBe(200);
    expect(h.alerts).toHaveLength(1);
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
