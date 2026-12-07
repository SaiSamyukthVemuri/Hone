export const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DIGIT_SEGMENT = /^\d+$/;
export const OPAQUE_SEGMENT = /^(?:(?=.*\d)[A-Za-z0-9_-]{20,}|[A-Za-z0-9_-]{32,})$/;
const EMBEDDED_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const SEPARATOR = /[\\/]/;
const ENCODED = /%[0-9a-f]{2}/i;
const MAX_DECODE_ROUNDS = 4;

function redactOnePart(part: string): string {
  if (UUID_SEGMENT.test(part) || DIGIT_SEGMENT.test(part)) return "[id]";
  if (OPAQUE_SEGMENT.test(part)) return "[token]";
  return part.replace(EMBEDDED_UUID, "[id]");
}

const SAFE_PART = /^[A-Za-z0-9._~-]*$/;

function emitPart(part: string): string {
  const redacted = redactOnePart(part);
  if (redacted === "[id]" || redacted === "[token]") return redacted;
  return SAFE_PART.test(redacted.replace(/\[id\]/g, "")) ? redacted : "[token]";
}

const NON_UNRESERVED = /[^A-Za-z0-9._~-]+/;
function holdsId(part: string): boolean {
  if (part === "") return false;
  if (redactOnePart(part) !== part) return true;
  return part.split(NON_UNRESERVED).some((run) => run !== "" && redactOnePart(run) !== run);
}

export function redactIdSegment(segment: string): string {
  return segment
    .split(SEPARATOR)
    .map((part) => (part === "" ? part : emitPart(part)))
    .join("/");
}

export function redactEncodedSegment(segment: string): string {
  if (segment === "") return segment;
  let decoded = segment;
  for (let i = 0; i < MAX_DECODE_ROUNDS && ENCODED.test(decoded); i += 1) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return "[token]";
    }
    if (next === decoded) break;
    decoded = next;
  }
  if (ENCODED.test(decoded)) return "[token]";
  if (!decoded.split(SEPARATOR).some(holdsId)) {
    return segment;
  }
  const out = redactIdSegment(decoded);
  return /[?#@%\s]/.test(out) ? "[token]" : out;
}

export function decodeBounded(value: string): string | null {
  let decoded = value;
  for (let i = 0; i < MAX_DECODE_ROUNDS && ENCODED.test(decoded); i += 1) {
    let next: string;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return null;
    }
    if (next === decoded) break;
    decoded = next;
  }
  return ENCODED.test(decoded) ? null : decoded;
}

export function redactIdsInValue(value: string): string {
  const decoded = decodeBounded(value);
  if (decoded === null) return "[token]";
  const redacted = decoded.replace(EMBEDDED_UUID, "[id]");
  return redacted === decoded ? value : redacted;
}

export function redactIdsInPath(pathname: string): string {
  return pathname.split("/").map(redactEncodedSegment).join("/");
}
