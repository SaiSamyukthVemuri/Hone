import { beforeEach, describe, expect, it, vi } from "vitest";
import { candidateRows, pagedSource, type PagedSource } from "@/tests/lib/sms/helpers/postgrest-pages";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";
type Row = { id: string; studio_id: string; phone: string | null; sms_opted_out_at: string | null };
const h: {
  shortStop: boolean;
  shortStopCalls: number;
  stopStateReads: number;
  clients: Row[];
  prospects: Row[];
  clientSource: PagedSource;
  prospectSource: PagedSource;
  clientPageFail: number | null;
  prospectPageFail: number | null;
  validSignature: boolean;
  alertFailure: null | string;
  clientUpdates: Array<{ id: string }>;
  suppressCalls: Array<{ ids: string[]; optedAt: string }>;
  audits: Array<{ entity_type: string; entity_id: string; studio_id: string; metadata: Record<string, unknown> }>;
  failClientUpdate: boolean;
  failClientScan: boolean;
  failProspectScan: boolean;
  failProspectSuppress: boolean;
} = {
  shortStop: false, shortStopCalls: 0, stopStateReads: 0,
  clients: [], prospects: [],
  clientSource: pagedSource(() => []), prospectSource: pagedSource(() => []),
  clientPageFail: null, prospectPageFail: null,
  validSignature: true, alertFailure: null,
  clientUpdates: [], suppressCalls: [], audits: [],
  failClientUpdate: false, failClientScan: false, failProspectScan: false, failProspectSuppress: false,
};
vi.mock("@/lib/sms/twilio", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/twilio")>();
  return { ...real, validateTwilioFormRequest: () => h.validSignature };
});
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      if (table === "ops_alerts") {
        return { insert: () => Promise.resolve({ error: h.alertFailure ? { code: h.alertFailure } : null }) };
      }
      if (table === "audit_logs") {
        return {
          insert(rows: typeof h.audits) {
            h.audits.push(...rows);
            return Promise.resolve({ error: null });
          },
        };
      }
      return {
        select: () => h.clientSource.query(),
        update: () => ({
          eq: (_c: string, id: string) => ({
            is: () => {
              if (h.failClientUpdate) return Promise.resolve({ error: { code: "XX", message: "boom" } });
              h.clientUpdates.push({ id });
              return Promise.resolve({ error: null });
            },
          }),
        }),
      };
    },
    rpc(fn: string, args?: Record<string, unknown>) {
      if (fn === "record_signed_sms_keyword") return Promise.resolve({ data: null, error: { code: "PGRST202", message: "Could not find the function public.record_signed_sms_keyword(p_kind, p_phone) in the schema cache", hint: null } });
      if (fn === "sms_stop_event_state") h.stopStateReads++;
      // Constraint: migration 0423 records the receipt but has no normalized phone for a seven-digit origin.
      if (fn === "record_sms_keyword" && args?.p_kind === "stop" && h.shortStop) {
        h.shortStopCalls++;
        return Promise.resolve({ data: "nothing_to_stop", error: null }) as never;
      }
      const permission = permissionRpc(fn, args);
      if (permission) return Promise.resolve(permission) as never;
      if (fn === "waitlist_prospect_suppression_candidates") return h.prospectSource.query();
      if (fn === "suppress_waitlist_prospects") {
        const ids = (args?.p_entry_ids as string[]) ?? [];
        h.suppressCalls.push({ ids, optedAt: String(args?.p_opted_at) });
        if (h.failProspectSuppress) return Promise.resolve({ data: null, error: { code: "YY", message: "stamp boom" } });
        const stamped = ids
          .filter((id) => !h.prospects.find((p) => p.id === id)?.sms_opted_out_at)
          .map((id) => ({ stamped_id: id }));
        return Promise.resolve({ data: stamped, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
  }),
}));
const { POST } = await import("@/app/api/twilio/inbound-sms/route");
function post(body: Record<string, string>) {
  return POST(
    new Request("https://hone.care/api/twilio/inbound-sms", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": "sig",
      },
      body: new URLSearchParams(body).toString(),
    }) as never,
  );
}
const stop = (from: string, to = "+15550001111") => post({ From: from, To: to, Body: "STOP", MessageSid: "SM1" });
beforeEach(() => {
  process.env.TWILIO_AUTH_TOKEN = "token";
  h.shortStop = false;
  h.shortStopCalls = 0;
  h.stopStateReads = 0;
  h.clients = [];
  h.prospects = [];
  h.validSignature = true;
  h.alertFailure = null;
  h.clientUpdates = [];
  h.suppressCalls = [];
  h.audits = [];
  h.failClientUpdate = false;
  h.failClientScan = false;
  h.failProspectScan = false;
  h.failProspectSuppress = false;
  h.clientPageFail = null;
  h.prospectPageFail = null;
  h.clientSource = pagedSource(() => h.clients, { fail: (i) => h.failClientScan || i === h.clientPageFail });
  h.prospectSource = pagedSource(() => h.prospects, { fail: (i) => h.failProspectScan || i === h.prospectPageFail });
});
const P = (id: string, studio: string, phone: string | null, out: string | null = null): Row => ({
  id, studio_id: studio, phone, sms_opted_out_at: out,
});
describe("a prospect-only phone is suppressed", () => {
  it("stamps the prospect row and audits it as a waitlist entry", async () => {
    h.prospects = [P("e1", "s1", "647-555-1234")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(200);
    expect(h.suppressCalls[0].ids).toEqual(["e1"]);
    const audit = h.audits.find((a) => a.entity_id === "e1");
    expect(audit?.entity_type).toBe("new_client_waitlist_entry");
    expect(audit?.metadata.suppression_scope).toBe("phone_wide");
  });
});
describe("a STOP audit row keeps no part of the person's number", () => {
  it("neither the client nor the prospect audit row has a from field, or any digits of the sender", async () => {
    h.clients = [P("c1", "s1", "+16475551234")];
    h.prospects = [P("e1", "s1", "647-555-1234")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(200);
    const rows = h.audits.filter((a) => a.entity_id === "c1" || a.entity_id === "e1");
    expect(rows.map((a) => a.entity_type).sort()).toEqual(["client", "new_client_waitlist_entry"]);
    for (const row of rows) {
      expect(row.metadata, row.entity_type).not.toHaveProperty("from");
      expect(JSON.stringify(row.metadata), row.entity_type).not.toMatch(/34\b|\*\*\*34/);
      expect(row.metadata.twilio_message_sid, row.entity_type).toBeDefined();
      expect(row.metadata.suppression_scope, row.entity_type).toBe("phone_wide");
    }
  });
});
describe("the client path is unchanged", () => {
  it("a client-only phone still suppresses exactly as before", async () => {
    h.clients = [P("c1", "s1", "+16475551234")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(200);
    expect(h.clientUpdates).toEqual([{ id: "c1" }]);
    expect(h.suppressCalls).toEqual([]);
    expect(h.audits.find((a) => a.entity_id === "c1")?.entity_type).toBe("client");
  });
});
describe("one human, two record types", () => {
  it.each(["555-0123", "555 0123", "5550123"].flatMap(from => [true, false].map(shortStop => ({ from, shortStop }))))(
    "the older ledger suppresses exact matches for $from, with nothing_to_stop $shortStop", async ({ from, shortStop }) => {
      h.shortStop = shortStop;
      h.clients = [P("c1", "s1", "5550123"), P("c2", "s2", "+16045550123")];
      h.prospects = [P("e1", "s2", "555-0123"), P("e2", "s1", "604 555 0123")];
      const res = await stop(from);
      expect(res.status).toBe(200);
      expect(h.shortStopCalls).toBe(shortStop ? 1 : 0);
      expect(h.stopStateReads).toBe(shortStop ? 0 : 1);
      expect(await res.text()).not.toContain("<Message>");
      expect(h.clientUpdates).toEqual([{ id: "c1" }]);
      expect(h.suppressCalls.map(call => call.ids)).toEqual([["e1"]]);
      expect(h.audits.map(a => [a.studio_id, a.entity_id]).sort()).toEqual([["s1", "c1"], ["s2", "e1"]]);
      expect(h.audits.every(record => record.metadata.suppression_scope === "phone_wide")).toBe(true);
      expect(JSON.stringify(h.audits)).not.toContain("0123");
    },
  );
  it("the same phone as client AND prospect suppresses BOTH", async () => {
    h.clients = [P("c1", "s1", "647 555 1234")];
    h.prospects = [P("e1", "s1", "(647) 555-1234")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(200);
    expect(h.clientUpdates).toEqual([{ id: "c1" }]);
    expect(h.suppressCalls[0].ids).toEqual(["e1"]);
  });
});
describe("suppression stays phone-wide across studios", () => {
  it("prospect rows in different studios are all suppressed", async () => {
    h.prospects = [P("e1", "s1", "+16475551234"), P("e2", "s2", "6475551234")];
    await stop("+16475551234");
    expect(h.suppressCalls[0].ids.sort()).toEqual(["e1", "e2"]);
  });
  it("the sender the STOP arrived on cannot narrow it", async () => {
    h.prospects = [P("e1", "s1", "+16475551234"), P("e2", "s2", "+16475551234")];
    await stop("+16475551234", "+15559998888");
    expect(h.suppressCalls[0].ids.sort()).toEqual(["e1", "e2"]);
  });
});
describe("retries are harmless", () => {
  it("an already-opted-out prospect is not re-stamped or re-audited", async () => {
    h.prospects = [P("e1", "s1", "+16475551234", "2026-09-01T00:00:00.000Z")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(200);
    expect(h.suppressCalls).toEqual([]);
    expect(h.audits).toEqual([]);
  });
  it("a mixed retry only touches the row that was missed", async () => {
    h.prospects = [
      P("e1", "s1", "+16475551234", "2026-09-01T00:00:00.000Z"),
      P("e2", "s2", "+16475551234"),
    ];
    await stop("+16475551234");
    expect(h.suppressCalls[0].ids).toEqual(["e2"]);
    expect(h.audits.map((a) => a.entity_id)).toEqual(["e2"]);
  });
});
describe("matching is by phone, not by string", () => {
  for (const stored of ["+16475551234", "647-555-1234", "(647) 555 1234", "1 647 555 1234"]) {
    it(`stored as ${JSON.stringify(stored)} still matches an inbound +1 number`, async () => {
      h.prospects = [P("e1", "s1", stored)];
      await stop("+16475551234");
      expect(h.suppressCalls[0]?.ids).toEqual(["e1"]);
    });
  }
  it("an unrelated phone is untouched", async () => {
    h.prospects = [P("e1", "s1", "+16470000000")];
    h.clients = [P("c1", "s1", "+16470000000")];
    await stop("+16475551234");
    expect(h.suppressCalls).toEqual([]);
    expect(h.clientUpdates).toEqual([]);
    expect(h.audits).toEqual([]);
  });
  it("a prospect with no stored phone is never matched", async () => {
    h.prospects = [P("e1", "s1", null)];
    await stop("+16475551234");
    expect(h.suppressCalls).toEqual([]);
  });
});
describe("authentication and intent gate every write", () => {
  it("an invalid signature produces ZERO writes of either kind", async () => {
    h.validSignature = false;
    h.clients = [P("c1", "s1", "+16475551234")];
    h.prospects = [P("e1", "s1", "+16475551234")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(403);
    expect(h.clientUpdates).toEqual([]);
    expect(h.suppressCalls).toEqual([]);
    expect(h.audits).toEqual([]);
  });
  it("a non-STOP message produces zero suppression writes", async () => {
    h.clients = [P("c1", "s1", "+16475551234")];
    h.prospects = [P("e1", "s1", "+16475551234")];
    const res = await post({ From: "+16475551234", To: "+15550001111", Body: "hello", MessageSid: "SM2" });
    expect(res.status).toBe(200);
    expect(h.clientUpdates).toEqual([]);
    expect(h.suppressCalls).toEqual([]);
    expect(h.audits).toEqual([]);
  });
});
describe("an unprotected prospect earns a retry", () => {
  it("a failed prospect scan returns 500 so Twilio asks again", async () => {
    h.failProspectScan = true;
    h.prospects = [P("e1", "s1", "+16475551234")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(500);
  });
  it("a failed prospect stamp returns 500", async () => {
    h.failProspectSuppress = true;
    h.prospects = [P("e1", "s1", "+16475551234")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(500);
  });
  it("a client failure does not deny a prospect the protection", async () => {
    h.failClientUpdate = true;
    h.clients = [P("c1", "s1", "+16475551234")];
    h.prospects = [P("e1", "s1", "+16475551234")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(500);
    expect(h.suppressCalls[0].ids).toEqual(["e1"]);
  });
});
describe("neither record type can be starved by the other's failure", () => {
  it("a failed CLIENT SCAN still suppresses the prospect", async () => {
    h.failClientScan = true;
    h.prospects = [P("e1", "s1", "+16475551234")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(500);
    expect(h.suppressCalls[0].ids).toEqual(["e1"]);
    expect(h.audits.map((a) => a.entity_id)).toEqual(["e1"]);
  });
});
describe("a suppression that landed is always recorded", () => {
  it("audits the successful subset BEFORE returning the retryable 500", async () => {
    h.failClientUpdate = true;
    h.clients = [P("c1", "s1", "+16475551234")];
    h.prospects = [P("e1", "s1", "+16475551234")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(500);
    expect(h.suppressCalls[0].ids).toEqual(["e1"]);
    expect(h.audits.map((a) => a.entity_id)).toEqual(["e1"]);
  });
  it("the audit survives the reverse partial failure too", async () => {
    h.failProspectSuppress = true;
    h.clients = [P("c1", "s1", "+16475551234")];
    h.prospects = [P("e1", "s1", "+16475551234")];
    const res = await stop("+16475551234");
    expect(res.status).toBe(500);
    expect(h.clientUpdates).toEqual([{ id: "c1" }]);
    expect(h.audits.map((a) => a.entity_id)).toEqual(["c1"]);
  });
});
describe("the route holds no second suppression rule", () => {
  it("uses the shared selector and passes no studio or sender to it", async () => {
    const src = await import("node:fs").then((fs) =>
      fs.readFileSync("app/api/twilio/inbound-sms/route.ts", "utf8"),
    );
    const callSites = [...src.matchAll(/selectHoneSuppressionTargets\(\{([\s\S]*?)\}\)/g)].map(
      (m) => m[1],
    );
    expect(callSites.length, "both record types go through the shared selector").toBe(2);
    for (const args of callSites) {
      expect(args, "no studio scoping reaches the selector").not.toMatch(/studio/i);
      expect(args, "the inbound To never reaches the selector").not.toMatch(/\bto\b/);
      expect(args, "matching is on the sender-blind From").toMatch(/fromPhone:\s*from/);
    }
  });
});
describe("a STOP is recorded however many rows precede the match", () => {
  const FROM = "+14165557777";
  it("a CLIENT whose number is row 1,500 of 2,000 clients with a phone is opted out", async () => {
    h.clients = candidateRows(2000, "c", { sms_opted_out_at: null }, { 1500: { phone: "(416) 555-7777" } }) as Row[];
    const res = await stop(FROM);
    expect(res.status).toBe(200);
    expect(h.clientUpdates).toEqual([{ id: "c-001500" }]);
    expect(h.clientSource.requests).toBe(3);
  });
  it("a PROSPECT whose number is row 1,200 of 1,300 prospect candidates is suppressed", async () => {
    h.prospects = candidateRows(1300, "p", { sms_opted_out_at: null }, { 1200: { phone: "416.555.7777" } }) as Row[];
    const res = await stop(FROM);
    expect(res.status).toBe(200);
    expect(h.suppressCalls.map((c) => c.ids)).toEqual([["p-001200"]]);
  });
  it("a failed SECOND page of the client scan is a failed scan: 500, so Twilio retries", async () => {
    h.clients = candidateRows(1500, "c", { sms_opted_out_at: null });
    h.clientPageFail = 1;
    const res = await stop(FROM);
    expect(res.status).toBe(500);
    expect(h.clientUpdates).toEqual([]);
  });
  it("a failed SECOND page of the prospect scan is a failed scan: 500", async () => {
    h.prospects = candidateRows(1500, "p", { sms_opted_out_at: null });
    h.prospectPageFail = 1;
    const res = await stop(FROM);
    expect(res.status).toBe(500);
    expect(h.suppressCalls).toEqual([]);
  });
  it("control: a match on the first page still opts out exactly as before", async () => {
    h.clients = candidateRows(10, "c", { sms_opted_out_at: null }, { 4: { phone: "+1 416 555 7777" } }) as Row[];
    const res = await stop(FROM);
    expect(res.status).toBe(200);
    expect(h.clientUpdates).toEqual([{ id: "c-000004" }]);
  });
});
describe("MSG-007 success-path log privacy", () => {
  const FROM = "+16045550199";
  const TO = "+15550001111";
  async function capture() {
    const { captureConsole, expectMinimumNecessary } = await import("@/tests/lib/sms/helpers/log-capture");
    return { logs: captureConsole(), expectMinimumNecessary };
  }
  it("a processed STOP logs counts and the SID, never the sender", async () => {
    h.clients = [{ id: "c1", studio_id: "s1", phone: "604-555-0199", sms_opted_out_at: null }];
    h.prospects = [P("p1", "s1", "604-555-0199")];
    const { logs, expectMinimumNecessary } = await capture();
    const res = await post({ From: FROM, To: TO, Body: "STOP", MessageSid: "SM1" });
    expect(res.status).toBe(200);
    expectMinimumNecessary(logs.text(), { phones: [FROM, TO] });
    expect(logs.events()).toContainEqual(
      expect.objectContaining({ event: "twilio_inbound_stop_processed", matchedCount: 1, messageSid: "SM1" }),
    );
  });
  it("a non-STOP message logs only that it arrived, never sender, recipient or body", async () => {
    const { logs, expectMinimumNecessary } = await capture();
    const res = await post({ From: FROM, To: TO, Body: "running late, sorry", MessageSid: "SM2" });
    expect(res.status).toBe(200);
    expectMinimumNecessary(logs.text(), { phones: [FROM, TO], bodies: ["running late"] });
    expect(logs.events()).toContainEqual(
      expect.objectContaining({ event: "twilio_inbound_non_stop", messageSid: "SM2" }),
    );
  });
  it("a STOP with no usable digits logs no fragment of what was sent", async ({ onTestFinished }) => {
    const { logs, expectMinimumNecessary } = await capture();
    const outbox = vi.spyOn(await import("@/lib/ops/alert-email"), "notifyCriticalOpsAlert").mockResolvedValue(undefined);
    onTestFinished(() => { outbox.mockRestore(); });
    const res = await post({ From: "ab-cd-ef-gh", To: TO, Body: "STOP", MessageSid: "SM3" });
    expect(res.status).toBe(200);
    expectMinimumNecessary(logs.text(), { phones: [TO] });
    expect(logs.text()).not.toContain("ab");
    expect(logs.events()).toContainEqual(
      expect.objectContaining({ event: "twilio_inbound_stop_no_digits", messageSid: "SM3" }),
    );
    expect(outbox).toHaveBeenCalledTimes(1);
    expect(outbox).toHaveBeenCalledWith(expect.objectContaining({ event: "twilio_inbound_stop_record_failed", studioId: null, clientId: null }));
    const letter = JSON.stringify(outbox.mock.calls);
    expectMinimumNecessary(letter, { phones: [TO], bodies: ["STOP", "ab-cd-ef-gh"] });
    expect(letter).not.toContain("ab");
  });
  it("cannot acknowledge an unrecorded alert, and a persisted duplicate does not notify twice", async ({ onTestFinished }) => {
    const { logs, expectMinimumNecessary } = await capture();
    const outbox = vi.spyOn(await import("@/lib/ops/alert-email"), "notifyCriticalOpsAlert").mockResolvedValue(undefined);
    onTestFinished(() => { outbox.mockRestore(); });
    const data = { From: "not-an-address", To: TO, Body: "STOP", MessageSid: "SMX1" };
    h.alertFailure = "XX000";
    const failure = await post(data);
    expect([failure.status, await failure.json()]).toEqual([500, { ok: false }]);
    h.alertFailure = null;
    expect((await post(data)).status).toBe(200);
    const calls = outbox.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    h.alertFailure = "23505";
    expect((await post(data)).status).toBe(200);
    expect(outbox).toHaveBeenCalledTimes(calls);
    expectMinimumNecessary(logs.text(), { phones: [TO], bodies: [data.From, data.Body] });
  });
  it("keeps an unreadable origin out of operational logs even when alert delivery is not configured", async () => {
    const { logs, expectMinimumNecessary } = await capture();
    const from = "missing-xy-zq";
    const res = await post({ From: from, To: TO, Body: "STOP", MessageSid: "SM9" });
    expect(res.status).toBe(200);
    expectMinimumNecessary(logs.text(), { phones: [TO], bodies: [from, "STOP"] });
    expect(logs.text()).not.toContain("zq");
    expect(logs.events()).toContainEqual(expect.objectContaining({
      event: "twilio_inbound_stop_record_failed", severity: "critical", studio_id: null, client_id: null,
    }));
  });
});
describe("STOP-family keywords record the opt-out and return an EMPTY response", () => {
  for (const word of ["STOP", "stop", " Stop ", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT"]) {
    it(`"${word.trim()}" stamps the matching rows and sends no <Message>`, async () => {
      h.clients = [{ id: "c1", studio_id: "s1", phone: "604-555-0199", sms_opted_out_at: null }];
      h.prospects = [P("p1", "s1", "604-555-0199")];
      const res = await post({ From: "+16045550199", To: "+15550001111", Body: word, MessageSid: "SM9" });
      expect(res.status).toBe(200);
      const xml = await res.text();
      expect(xml).not.toContain("<Message>");
      expect(xml).toContain("<Response></Response>");
      expect(h.clientUpdates.length).toBeGreaterThan(0);
      expect(h.suppressCalls.length).toBeGreaterThan(0);
    });
  }
  it("a STOP with no usable digits is also an empty response", async () => {
    const res = await post({ From: "ab-cd-ef-gh", To: "+15550001111", Body: "STOP", MessageSid: "SM10" });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("<Message>");
  });
  it("a failed opt-out write is still a failure (not an empty 200), so Twilio retries", async () => {
    h.clients = [{ id: "c1", studio_id: "s1", phone: "604-555-0199", sms_opted_out_at: null }];
    h.failClientUpdate = true;
    const res = await post({ From: "+16045550199", To: "+15550001111", Body: "STOP", MessageSid: "SM11" });
    expect(res.status).toBeGreaterThanOrEqual(500);
  });
});
