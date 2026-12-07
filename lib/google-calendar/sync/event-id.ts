import "server-only";
import { createHash } from "node:crypto";

const EVENT_ID_PREFIX = "hone1";
export const EVENT_ID_TOTAL_LENGTH = 57;
export const EVENT_ID_DIGEST_LENGTH = 52;

const BASE32HEX = "0123456789abcdefghijklmnopqrstuv";

function base32hexNoPad(bytes: Buffer): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += BASE32HEX[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32HEX[(value << (5 - bits)) & 31];
  }
  return out;
}

function sha256(input: string): Buffer {
  return createHash("sha256").update(input, "utf8").digest();
}

export function deriveEventId(studioId: string, linkId: string): string {
  const digest = base32hexNoPad(sha256(`${studioId}:${linkId}`));
  const id = EVENT_ID_PREFIX + digest;
  if (id.length !== EVENT_ID_TOTAL_LENGTH) {
    throw new Error("derived event id has an unexpected length");
  }
  return id;
}

export const MARKER_OWNER_KEY = "hone";
export const MARKER_OWNER_VALUE = "1";
export const MARKER_LINK_KEY = "hlk";

export function deriveLinkFingerprint(linkId: string): string {
  return base32hexNoPad(sha256(linkId));
}

export function buildEventMarker(linkId: string): Record<string, string> {
  return {
    [MARKER_OWNER_KEY]: MARKER_OWNER_VALUE,
    [MARKER_LINK_KEY]: deriveLinkFingerprint(linkId),
  };
}

export type MarkerVerdict = "match" | "mismatch" | "absent";

export function verifyEventMarker(
  privateProps: Record<string, unknown> | null | undefined,
  linkId: string,
): MarkerVerdict {
  if (!privateProps || typeof privateProps !== "object") return "absent";
  const owner = privateProps[MARKER_OWNER_KEY];
  const hlk = privateProps[MARKER_LINK_KEY];
  if (owner !== MARKER_OWNER_VALUE || typeof hlk !== "string") return "absent";
  return hlk === deriveLinkFingerprint(linkId) ? "match" : "mismatch";
}
