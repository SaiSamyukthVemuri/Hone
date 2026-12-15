import { describe, expect, it } from "vitest";
import { waitlistTextChoiceReader } from "@/lib/sms/waitlist-reconsent-store";

const ENTRY_ROW = { entry_id: "e1", phone: "+16475550123", sms_consent: true };
const STATE = { paused: false, nonce_used: false, email_only: false };
type Answer = { data: unknown; error: unknown };
const absent = {
  code: "PGRST202",
  details: "Searched for the function public.waitlist_sms_texts_agreement_sender with parameters p_entry_id, p_studio_id or with a single unnamed json/jsonb parameter, but no matches were found in the schema cache.",
  hint: null,
  message: "Could not find the function public.waitlist_sms_texts_agreement_sender(p_entry_id, p_studio_id) in the schema cache",
};
const db = (agreement: Answer) => ({
  rpc: (fn: string) =>
    Promise.resolve(
      fn === "waitlist_sms_reconsent_entry"
        ? { data: [ENTRY_ROW], error: null }
        : fn === "waitlist_sms_reconsent_state"
          ? { data: STATE, error: null }
          : fn === "waitlist_sms_texts_agreement_sender"
            ? agreement
            : { data: null, error: { message: `unexpected ${fn}` } },
    ),
});
const read = (d: ReturnType<typeof db>) => waitlistTextChoiceReader(d, { studioId: "s1", entryId: "e1" })();

describe("the waitlist text choice carries the number a texts agreement named (Codex P2, #2015)", () => {
  it("a texts agreement: its number comes back with the choice", async () => {
    expect(await read(db({ data: "+16045550100", error: null }))).toEqual({ ok: true, emailOnly: false, agreementSender: "+16045550100" });
  });
  it("an email-only change after the state check vetoes the send in the final choice snapshot", async () => {
    expect(await read(db({ data: "email_only", error: null }))).toEqual({ ok: true, emailOnly: true });
  });
  it("no texts agreement: no number", async () => {
    expect(await read(db({ data: null, error: null }))).toEqual({ ok: true, emailOnly: false });
  });
  it("the reader not yet applied: no number, the choice reads as before", async () => {
    expect(await read(db({ data: null, error: absent }))).toEqual({ ok: true, emailOnly: false });
  });
  it("any other failure, or a malformed answer, fails closed", async () => {
    expect(await read(db({ data: null, error: { code: "08006", message: "connection failure", hint: null } }))).toEqual({ ok: false });
    expect(await read(db({ data: 42, error: null }))).toEqual({ ok: false });
  });
});
