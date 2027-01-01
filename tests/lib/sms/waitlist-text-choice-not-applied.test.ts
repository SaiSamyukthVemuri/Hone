import { describe, expect, it } from "vitest";
import { waitlistTextChoiceReader } from "@/lib/sms/waitlist-reconsent-store";
import { textChoiceSkip } from "@/lib/waitlist/delivery/text-choice";

// Deploy before 0428 is applied: only PostgREST's missing-function answer for 0428's own reader means "no choice recorded".
const absent = (fn: string, params: string) => ({
  code: "PGRST202",
  details: `Searched for the function public.${fn} with parameters ${params} or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache.`,
  hint: null,
  message: `Could not find the function public.${fn}(${params}) in the schema cache`,
});
const ENTRY_PARAMS = "p_entry_id, p_invitation_id, p_studio_id";
const STATE_PARAMS = "p_entry_id, p_nonce_hash, p_studio_id";
const ENTRY_ROW = { entry_id: "e1", phone: "+16475550123", sms_consent: true };
type Answer = { data: unknown; error: unknown };
const db = (entry: Answer, state: Answer = { data: { paused: false, nonce_used: false, email_only: false }, error: null }) => ({
  rpc: (fn: string) => Promise.resolve(fn === "waitlist_sms_reconsent_entry" ? entry : fn === "waitlist_sms_texts_agreement_sender" ? { data: null, error: null } : state),
});
const read = (d: ReturnType<typeof db>) => waitlistTextChoiceReader(d, { studioId: "s1", entryId: "e1" })();

describe("the waitlist text choice before and after 0428 is applied", () => {
  it("0428 not applied (the entry reader is missing): no choice can exist, so the text is not skipped for it", async () => {
    const d = db({ data: null, error: absent("waitlist_sms_reconsent_entry", ENTRY_PARAMS) });
    expect(await read(d)).toEqual({ ok: true, emailOnly: false });
    expect(await textChoiceSkip(() => read(d))).toBeNull();
  });
  it("the state reader missing reads the same way", async () => {
    const d = db({ data: [ENTRY_ROW], error: null }, { data: null, error: absent("waitlist_sms_reconsent_state", STATE_PARAMS) });
    expect(await read(d)).toEqual({ ok: true, emailOnly: false });
  });
  it("applied: an email-only choice skips the text as no_consent; a texts choice does not", async () => {
    const emailOnly = db({ data: [ENTRY_ROW], error: null }, { data: { paused: false, nonce_used: false, email_only: true }, error: null });
    expect(await textChoiceSkip(() => read(emailOnly))).toBe("no_consent");
    expect(await textChoiceSkip(() => read(db({ data: [ENTRY_ROW], error: null })))).toBeNull();
  });
  it("every other failure still fails closed: a signature hint, another function's absence, a timeout, a throw", async () => {
    const hinted = { ...absent("waitlist_sms_reconsent_entry", ENTRY_PARAMS), hint: "Perhaps you meant to call the function public.waitlist_sms_reconsent_entry(p_entry_id, p_studio_id)" };
    const cases: Array<ReturnType<typeof db>> = [
      db({ data: null, error: hinted }),
      db({ data: null, error: absent("some_other_function", ENTRY_PARAMS) }),
      db({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout", hint: null } }),
      db({ data: [ENTRY_ROW], error: null }, { data: null, error: { code: "08006", message: "connection failure", hint: null } }),
      { rpc: () => Promise.reject(new Error("socket hang up")) },
    ];
    for (const d of cases) {
      expect(await read(d)).toEqual({ ok: false });
      expect(await textChoiceSkip(() => read(d))).toBe("suppression_check_failed");
    }
  });
});
