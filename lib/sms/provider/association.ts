import type { NumberAssociation } from "./types";

export function classifyAssociation(
  holders: readonly string[],
  expectedMessagingServiceSid: string,
): NumberAssociation {
  const unique = [...new Set(holders)];
  if (unique.length === 0) return { kind: "not_associated" };
  if (unique.length > 1) {
    return { kind: "ambiguous", messagingServiceSids: unique };
  }
  const only = unique[0];
  return only === expectedMessagingServiceSid
    ? { kind: "in_expected_service", messagingServiceSid: only }
    : { kind: "in_other_service", messagingServiceSid: only };
}

export function safeResourceId(sid: string | null | undefined): string {
  if (typeof sid !== "string" || sid.length < 6) return "unknown";
  return `${sid.slice(0, 2)}…${sid.slice(-4)}`;
}
