import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "crypto";
import { FROM_ADDRESS, resend, getResendTransport } from "./client";
import {
  localRefusal,
  normalizeProviderRefusalCode,
  type RefusalCode,
} from "./send-refusals";
export {
  LOCAL_REFUSAL_CODES,
  PROVIDER_REFUSAL_CODES,
  isLocalRefusalCode,
  localRefusal,
  normalizeProviderRefusalCode,
} from "./send-refusals";
export type { LocalRefusalCode, ProviderRefusalCode, RefusalCode } from "./send-refusals";
import {
  buildFromHeader,
  type StudioEmailIdentity,
} from "@/lib/email/studio-identity";

export type WaitlistKeyNamespace = "studio" | "client";
const KEY_PREFIX: Record<WaitlistKeyNamespace, string> = {
  studio: "hone-waitlist-studio-v2",
  client: "hone-waitlist-client-v2",
};

export const IDEMPOTENCY_KEY_MAX = 256;

export type ProviderPayload = {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
};

function canonicalPayload(p: ProviderPayload): string {
  const fields = [p.from, p.to, p.subject, p.html, p.text];
  if (p.replyTo) fields.push(p.replyTo);
  return fields.map((f) => `${f.length}:${f}`).join("");
}

export function waitlistIdempotencyKey(
  namespace: WaitlistKeyNamespace,
  studioId: string,
  payload: ProviderPayload,
  eventScope?: string | null,
): string {
  const payloadHash = createHash("sha256")
    .update(canonicalPayload(payload), "utf8")
    .digest("hex");
  const scope = typeof eventScope === "string" && eventScope.length > 0
    ? `${eventScope}/`
    : "";
  return `${KEY_PREFIX[namespace]}/${studioId}/${scope}${payloadHash}`;
}

export function waitlistEventOnlyIdempotencyKey(
  namespace: WaitlistKeyNamespace,
  studioId: string,
  eventScope: string,
): string {
  return `${KEY_PREFIX[namespace]}/${studioId}/${eventScope}/no-payload-digest`;
}

export type WaitlistSendOutcome =
  | { status: "accepted"; messageId: string }
  | { status: "rejected"; code: RefusalCode | null }
  | { status: "ambiguous"; reason: "timeout" | "concurrent" | "no_message_id" | "notice_unconfirmed" | "provider_unknown" };

const SEND_TIMEOUT_MS = 15_000;

const CONCURRENT_ERROR = "concurrent_idempotent_requests";

type ProviderResult = {
  data: { id?: string } | null;
  error: { name?: string; message?: string; statusCode?: number | null } | null;
} | undefined;

export type IdempotentEmailTransport = {
  emails: {
    send: (
      payload: ProviderPayload,
      options?: { idempotencyKey?: string },
    ) => Promise<ProviderResult>;
  };
};

async function attempt(
  transport: IdempotentEmailTransport,
  payload: ProviderPayload,
  idempotencyKey: string,
  notice = false,
): Promise<WaitlistSendOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<"__timeout__">((resolve) => {
      timer = setTimeout(() => resolve("__timeout__"), SEND_TIMEOUT_MS);
    });
    const raced = await Promise.race([
      transport.emails.send(payload, { idempotencyKey }),
      timeout,
    ]);
    if (raced === "__timeout__") {
      return { status: "ambiguous", reason: "timeout" };
    }
    const result = raced as ProviderResult;
    if (!result) return { status: "ambiguous", reason: "no_message_id" };
    if (result.error) {
      const name = normalizeProviderRefusalCode(result.error.name);
      if (name === CONCURRENT_ERROR) {
        return { status: "ambiguous", reason: "concurrent" };
      }
      if (notice && !(result.data === null &&
          ((name === "validation_error" && result.error.statusCode === 422) ||
           (name === "rate_limit_exceeded" && result.error.statusCode === 429)))) {
        return { status: "ambiguous", reason: "provider_unknown" };
      }
      return { status: "rejected", code: name };
    }
    const id = typeof result.data?.id === "string" ? result.data.id.trim() : "";
    if (id.length === 0) {
      return { status: "ambiguous", reason: "no_message_id" };
    }
    return { status: "accepted", messageId: id };
  } catch {
    return { status: "ambiguous", reason: "timeout" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export { attempt as sendOnceWithIdempotencyKey };

export type WaitlistNotice = { admin: SupabaseClient; purpose: "waitlist_join_acknowledgement" | "waitlist_invitation" };

export async function sendWaitlistEmailIdempotent(args: {
  notice?: WaitlistNotice;
  namespace: WaitlistKeyNamespace;
  studioId: string;
  eventScope?: string | null;
  to: string;
  subject: string;
  html: string;
  text: string;
  studioIdentity?: StudioEmailIdentity;
  payloadCarriesSecret?: boolean;
  eventOnlyKey?: boolean;
  transport?: IdempotentEmailTransport | null;
}): Promise<WaitlistSendOutcome> {
  const transport =
    args.transport !== undefined
      ? args.transport
      : ((getResendTransport() ??
          (resend as unknown)) as IdempotentEmailTransport | null);

  const notConfigured = (): WaitlistSendOutcome => {
    return localRefusal("not_configured");
  };
  if (!transport && !args.notice) return notConfigured();
  if (!args.to || !args.to.includes("@")) {
    return localRefusal("invalid_recipient");
  }
  if (!args.studioId) {
    return localRefusal("missing_tenant_scope");
  }
  const eventScopeValue =
    typeof args.eventScope === "string" && args.eventScope.length > 0
      ? args.eventScope
      : null;
  const needsScope = args.payloadCarriesSecret || args.eventOnlyKey || args.notice;
  if ((needsScope && !eventScopeValue) || (args.notice && args.namespace !== "client")) {
    return localRefusal("missing_event_scope");
  }

  const payload: ProviderPayload = {
    from: args.studioIdentity
      ? buildFromHeader(args.studioIdentity.displayName)
      : FROM_ADDRESS,
    to: args.to,
    subject: args.subject,
    html: args.html,
    text: args.text,
    ...(args.studioIdentity?.replyTo ? { replyTo: args.studioIdentity.replyTo } : {}),
  };
  const idempotencyKey = args.payloadCarriesSecret || args.eventOnlyKey
    ? waitlistEventOnlyIdempotencyKey(
        args.namespace,
        args.studioId,
        eventScopeValue as string,
      )
    : waitlistIdempotencyKey(
        args.namespace,
        args.studioId,
        payload,
        args.eventScope,
      );

  const handoff = async (): Promise<WaitlistSendOutcome> => {
    if (!transport) return notConfigured();
    const first = await attempt(transport, payload, idempotencyKey, !!args.notice);
    if (first.status !== "ambiguous" || first.reason === "provider_unknown") return first;
    const second = await attempt(transport, payload, idempotencyKey);
    if (second.status === "accepted") return second;
    return { status: "ambiguous", reason: first.reason };
  };
  if (!args.notice) return handoff();
  const { sendWaitlistNotice } = await import("./client-notice");
  return sendWaitlistNotice(args.notice.admin, {
    studioId: args.studioId, subjectId: eventScopeValue as string, purpose: args.notice.purpose,
  }, payload.to, handoff);
}
