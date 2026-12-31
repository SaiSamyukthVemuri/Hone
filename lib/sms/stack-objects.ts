// Security: only these named objects may read as not applied; any other error fails closed.
export const SMS_STACK_FUNCTIONS = [
  "appointment_change_sms_legacy_confirmation",
  "sms_send_permission_facts",
  "record_sms_keyword",
  "record_signed_sms_keyword",
  "record_sms_consent",
  "sms_stop_event_state",
  "record_sms_provider_stop",
  "resolve_approved_studio_sms_sender",
  "studio_sms_pause_state",
  "sms_legacy_stop_sender",
  "studio_sms_shared_fallback_refused",
  "purge_expired_studio_sms_test_verifications",
  "waitlist_sms_reconsent_entry",
  "waitlist_sms_reconsent_state",
  "waitlist_sms_texts_agreement_sender",
  "record_sms_stop_holds",
  "studio_sms_sender_account",
  "studio_twilio_account",
  "note_unchecked_twilio_inbound",
  "claim_twilio_inbound_check",
  "shared_texting_state",
  "shared_texting_limit_state",
  "reserve_shared_texts",
  "texting_limit_state",
  "reserve_studio_texts",
  "reserve_scoped_studio_texts",
  "scoped_studio_text_still_permitted",
  "texting_cost_reads_due",
  "save_studio_texting_costs",
  "finish_twilio_inbound_check",
  "unrecorded_twilio_messages",
] as const;

export const SMS_STACK_TABLES = ["sms_keyword_events", "sms_inbound_receipts", "sms_consent_events", "sms_stop_holds"] as const;

export type SmsStackFunction = (typeof SMS_STACK_FUNCTIONS)[number];
export type SmsStackObject = SmsStackFunction | (typeof SMS_STACK_TABLES)[number];

export type StackErrorKind = "absent" | "signature" | "other";

type ErrorShape = { code?: unknown; message?: unknown; hint?: unknown } | null | undefined;

const text = (v: unknown) => (typeof v === "string" ? v : "");

export function classifySmsStackError(error: ErrorShape, object: SmsStackObject): StackErrorKind {
  if (!error || typeof error !== "object") return "other";
  const code = text(error.code);
  const message = text(error.message);
  const hint = text(error.hint);
  const isFunction = (SMS_STACK_FUNCTIONS as ReadonlyArray<string>).includes(object);
  if (isFunction) {
    const named = `public.${object}(`;
    const searched = message.includes(named) || message.includes(`public.${object} without parameters`);
    if (code === "PGRST202" && searched) return hint.includes(named) ? "signature" : "absent";
    if (code === "42883" && message.startsWith(`function ${named}`)) return "absent";
    return "other";
  }
  if (code === "PGRST205" && message.includes(`'public.${object}'`)) return "absent";
  if (code === "42P01" && message.includes(`"public.${object}"`)) return "absent";
  return "other";
}

export function smsStackObjectAbsent(error: ErrorShape, object: SmsStackObject): boolean {
  return classifySmsStackError(error, object) === "absent";
}

type RpcCaller = { rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };
export type StackRpcResult = { ok: true; data: unknown } | { ok: false; notApplied: boolean; code: string | null };
const codeOf = (error: unknown): string | null => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
};

export async function rpcAcrossStackSignatures(
  admin: RpcCaller,
  fn: SmsStackFunction,
  signatures: ReadonlyArray<Record<string, unknown> | undefined>,
): Promise<StackRpcResult> {
  let allAbsent = true;
  let lastCode: string | null = null;
  for (const args of signatures) {
    let answer: { data: unknown; error: unknown };
    try {
      answer = await admin.rpc(fn, args);
    } catch {
      return { ok: false, notApplied: false, code: null };
    }
    if (!answer.error) return { ok: true, data: answer.data };
    const kind = classifySmsStackError(answer.error as never, fn);
    if (kind === "other") return { ok: false, notApplied: false, code: codeOf(answer.error) };
    if (kind === "signature") allAbsent = false;
    lastCode = codeOf(answer.error);
  }
  return { ok: false, notApplied: allAbsent && signatures.length > 0, code: lastCode };
}
