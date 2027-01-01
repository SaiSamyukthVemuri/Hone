import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stubEmptyProviderStopHistory } from "@/tests/lib/sms/helpers/twilio-stop-read";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import {
  PUBLIC_SMS_OPT_OUT_LINES,
  PUBLIC_SMS_START_LINES,
  PUBLIC_SMS_STOP_SCOPE,
  PUBLIC_SMS_STOP_SUMMARY,
  WAITLIST_SMS_NOTICE_LINES,
  studioLinkStopLine,
} from "@/lib/sms/appointment-sms-copy";
import { permissionRpc, withRowStampFacts } from "@/tests/lib/sms/helpers/permission-facts";

const PHONE = "+16475550123";
const A = "+15550001111";
const B = "+15550002222";
const STOP_AT = "2026-12-01T00:00:00.000Z";
const START_AT = "2026-12-02T00:00:00.000Z";
type Keyword = { sender: string | null; last_stop_at: string | null; last_start_at: string | null };

function ledger(keywords: Keyword[]): SupabaseClient {
  const empty = { not: () => empty, gt: () => empty, order: () => empty, limit: () => Promise.resolve({ data: [], error: null }) };
  return {
    from: () => ({ select: () => empty }),
    rpc(fn: string, args?: Record<string, unknown>) {
      if (fn === "waitlist_prospect_suppression_candidates") return empty;
      const facts = permissionRpc(fn, args);
      if (facts && fn === "sms_send_permission_facts") {
        return Promise.resolve({ data: { ...(facts.data as object), keywords: withRowStampFacts(keywords, args?.p_row_stop_at) }, error: null });
      }
      return Promise.resolve(facts ?? { data: true, error: null });
    },
  } as unknown as SupabaseClient;
}
const waitlistBlocked = async (keywords: Keyword[], sender: string) => {
  const r = await lookupPhoneWideSuppression(ledger(keywords), PHONE, { scope: "waitlist_send", sender, entryStamp: null });
  if (!r.ok) throw new Error("the gate gave no answer");
  return r.suppressed;
};
const verifyBlocked = async (keywords: Keyword[]) => {
  const r = await lookupPhoneWideSuppression(ledger(keywords), PHONE);
  if (!r.ok) throw new Error("the gate gave no answer");
  return r.suppressed;
};

const flat = (text: string) =>
  text
    .replace(/&rsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/\{" "\}/g, " ")
    .replace(/<\/?strong>/g, "")
    .replace(/\s+/g, " ");
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(tsx?|md)$/.test(name) ? [p] : [];
  });
}
const PUBLIC_TEXT = [
  ...["app/privacy/page.tsx", "app/terms/page.tsx", "app/sms-terms/page.tsx", "app/sms-consent/page.tsx"],
  ...sources("components/sms"),
  ...sources("components/waitlist"),
  "lib/sms/appointment-sms-copy.ts",
].map((p) => ({ p, t: flat(readFileSync(join(process.cwd(), p), "utf8")) }));
const PRINTED = [
  ...WAITLIST_SMS_NOTICE_LINES,
  PUBLIC_SMS_STOP_SCOPE,
  PUBLIC_SMS_STOP_SUMMARY,
  ...PUBLIC_SMS_OPT_OUT_LINES,
  ...PUBLIC_SMS_START_LINES,
  studioLinkStopLine("Glow Studio"),
].join(" ");

const PHONE_WIDE_WAITLIST_STOP = /waitlist texts from every studio|stops waitlist texts from every|STOP sent to any studio|every studio's waitlist texts/i;
const START_NEVER_RESTORES_WAITLIST = /(does not|doesn't|never) turns? waitlist texts back on/i;

describe("the public waitlist STOP and START wording follows the gate that decides each waitlist text", () => {
  stubEmptyProviderStopHistory();

  it("the gate: a STOP to one number blocks only that number's waitlist texts, and a START to it turns them back on", async () => {
    const stopA: Keyword = { sender: A, last_stop_at: STOP_AT, last_start_at: null };
    expect(await waitlistBlocked([stopA], A)).toBe(true);
    expect(await waitlistBlocked([stopA], B)).toBe(false);
    expect(await waitlistBlocked([{ ...stopA, last_start_at: START_AT }], A)).toBe(false);
  });

  it("so no public text claims a STOP stops other numbers' waitlist texts", async () => {
    const perNumber = !(await waitlistBlocked([{ sender: A, last_stop_at: STOP_AT, last_start_at: null }], B));
    expect(perNumber).toBe(true);
    for (const { p, t } of PUBLIC_TEXT) expect(t, p).not.toMatch(PHONE_WIDE_WAITLIST_STOP);
    expect(PRINTED).not.toMatch(PHONE_WIDE_WAITLIST_STOP);
  });

  it("the printed lines offer a restart and explain that other STOPs may still apply", async () => {
    const startRestores = !(await waitlistBlocked([{ sender: A, last_stop_at: STOP_AT, last_start_at: START_AT }], A));
    expect(startRestores).toBe(true);
    for (const { p, t } of PUBLIC_TEXT) expect(t, p).not.toMatch(START_NEVER_RESTORES_WAITLIST);
    expect(PRINTED).not.toMatch(START_NEVER_RESTORES_WAITLIST);
    expect(PUBLIC_SMS_START_LINES.join(" ")).toContain("appointment and waitlist texts alike");
    expect(PUBLIC_SMS_STOP_SCOPE).toContain("appointment and waitlist texts alike");
    expect(WAITLIST_SMS_NOTICE_LINES.join(" ")).toContain("Text START to that same number to request texts again. Other STOPs may still apply.");
  });

  it("Verify stays phone-wide (owner, Option A): any past STOP means no code even after a START, and /privacy says so", async () => {
    expect(await verifyBlocked([{ sender: A, last_stop_at: STOP_AT, last_start_at: START_AT }])).toBe(true);
    expect(PUBLIC_TEXT.find((x) => x.p === "app/privacy/page.tsx")!.t).toContain(
      "we never send a verification code by text to a phone that has ever replied STOP, even after a START; you can use email instead.",
    );
  });
});
