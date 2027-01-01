import { describe, expect, it } from "vitest";
import { stubEmptyProviderStopHistory } from "@/tests/lib/sms/helpers/twilio-stop-read";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { permissionRpc, withRowStampFacts } from "@/tests/lib/sms/helpers/permission-facts";
const PHONE = "+16475550123";
const A = "+15550001111";
const B = "+15550002222";
const AT = "2026-12-01T00:00:00.000Z";
type Candidate = {
  id: string;
  studio_id: string;
  phone: string | null;
  sms_opted_out_at: string | null;
  sms_opt_out_source?: "twilio_stop" | "practitioner" | null;
};
type Keyword = { sender: string | null; last_stop_at: string | null; last_start_at: string | null };
function admin(opts: { clients?: Candidate[]; prospects?: Candidate[]; keywords?: Keyword[]; factsFail?: boolean }) {
  const page = (rows: Candidate[]) => {
    let after: string | null = null;
    const q = {
      not: () => q,
      gt: (_c: string, v: string) => {
        after = v;
        return q;
      },
      order: () => q,
      limit: () => Promise.resolve({ data: rows.filter((r) => r.sms_opted_out_at && (after === null || r.id > after)), error: null }),
    };
    return q;
  };
  return {
    from: () => ({ select: () => page(opts.clients ?? []) }),
    rpc(fn: string, args?: Record<string, unknown>) {
      if (fn === "waitlist_prospect_suppression_candidates") return page(opts.prospects ?? []);
      if (fn === "sms_send_permission_facts" && opts.factsFail) return Promise.resolve({ data: null, error: { message: "read failed" } });
      const facts = permissionRpc(fn, args);
      if (facts && fn === "sms_send_permission_facts") {
        return Promise.resolve({ data: { ...(facts.data as object), keywords: withRowStampFacts(opts.keywords ?? [], args?.p_row_stop_at) }, error: null });
      }
      return Promise.resolve(facts ?? { data: true, error: null });
    },
  } as unknown as SupabaseClient;
}
const stampedEntry = (studio: string, source: "twilio_stop" | "practitioner" | null = "twilio_stop"): Candidate => ({
  id: `w-${studio}`,
  studio_id: studio,
  phone: "(647) 555-0123",
  sms_opted_out_at: AT,
  sms_opt_out_source: source,
});
const send = (a: SupabaseClient, sender: string | null, entryStamp: string | null = null) =>
  lookupPhoneWideSuppression(a, PHONE, { scope: "waitlist_send", sender, entryStamp });
describe("owner decision, 11 Dec 2026: waitlist texts follow the per-number STOP and START", () => {
  stubEmptyProviderStopHistory();

  it("cross-studio: a STOP to studio A's number (which stamped every entry) does not block studio B's number; it blocks A's", async () => {
    const a = admin({ prospects: [stampedEntry("studio-a"), stampedEntry("studio-b")], keywords: [{ sender: A, last_stop_at: AT, last_start_at: null }] });
    expect(await send(a, B, AT)).toEqual({ ok: true, suppressed: false });
    expect(await send(a, A, AT)).toEqual({ ok: true, suppressed: true });
  });
  it("a STOP to B blocks B until a START to B; a START to A does not lift it", async () => {
    const stopB = { sender: B, last_stop_at: AT, last_start_at: null };
    expect(await send(admin({ prospects: [stampedEntry("studio-b")], keywords: [stopB] }), B, AT)).toEqual({ ok: true, suppressed: true });
    const restored = admin({ prospects: [stampedEntry("studio-b")], keywords: [{ ...stopB, last_start_at: "2026-12-02T00:00:00.000Z" }] });
    expect(await send(restored, B, AT)).toEqual({ ok: true, suppressed: false });
    const startElsewhere = admin({ prospects: [stampedEntry("studio-b")], keywords: [stopB, { sender: A, last_stop_at: null, last_start_at: "2026-12-02T00:00:00.000Z" }] });
    expect(await send(startElsewhere, B, AT)).toEqual({ ok: true, suppressed: true });
  });
  it("an unknown-number STOP blocks waitlist texts from every number, and so does an unknown sender", async () => {
    const a = admin({ keywords: [{ sender: null, last_stop_at: AT, last_start_at: null }] });
    expect(await send(a, B)).toEqual({ ok: true, suppressed: true });
    expect(await send(admin({ keywords: [{ sender: A, last_stop_at: AT, last_start_at: null }] }), null)).toEqual({ ok: true, suppressed: true });
  });
  it("a stamp no ledger STOP explains (a practitioner withdrawal on an entry, or a lost ledger write) stands for every number", async () => {
    expect(await send(admin({ prospects: [stampedEntry("studio-b", "practitioner")] }), B, AT)).toEqual({ ok: true, suppressed: true });
    expect(await send(admin({}), B, AT)).toEqual({ ok: true, suppressed: true });
  });
  it("a practitioner-recorded client withdrawal blocks waitlist texts from every number, whatever the ledger says", async () => {
    const withdrawn: Candidate = { id: "c-1", studio_id: "studio-a", phone: PHONE, sms_opted_out_at: AT, sms_opt_out_source: "practitioner" };
    expect(await send(admin({ clients: [withdrawn], keywords: [{ sender: A, last_stop_at: AT, last_start_at: null }] }), B)).toEqual({ ok: true, suppressed: true });
  });
  it("an unreadable ledger is not an answer", async () => {
    expect(await send(admin({ factsFail: true }), B)).toEqual({ ok: false });
  });
});
