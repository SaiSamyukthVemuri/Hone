// Security: only these named objects may read as not applied; any other error fails closed.
export const SMS_STACK_FUNCTIONS = [
  "sms_send_permission_facts",
  "record_sms_keyword",
  "record_sms_consent",
  "sms_stop_event_state",
  "record_sms_provider_stop",
  "record_sms_stop_holds",
] as const;

export const SMS_STACK_TABLES = ["sms_keyword_events", "sms_inbound_receipts", "sms_consent_events", "sms_stop_holds"] as const;

export type SmsStackObject = (typeof SMS_STACK_FUNCTIONS)[number] | (typeof SMS_STACK_TABLES)[number];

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
    if (code === "PGRST202" && message.includes(named)) return hint.includes(named) ? "signature" : "absent";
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
