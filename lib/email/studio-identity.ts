export const SENDER_ADDRESS = "hello@hone.care";

export const FALLBACK_DISPLAY_NAME = "Hone";

export const MAX_DISPLAY_NAME_LENGTH = 60;

export function sanitizeStudioDisplayName(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    // C0 + DEL + C1 controls, which is where CR and LF live.
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    // RFC 5322 specials that would otherwise require quoting.
    .replace(/[<>()[\]:;@\\,"]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_DISPLAY_NAME_LENGTH)
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

export function buildFromHeader(studioName: string | null | undefined): string {
  const safe = sanitizeStudioDisplayName(studioName);
  const display = safe ? `${safe} via Hone` : FALLBACK_DISPLAY_NAME;
  return `${display} <${SENDER_ADDRESS}>`;
}

const ATEXT = "A-Za-z0-9!#$%&'*+/=?^_`{|}~-";

const LOCAL_DOT_ATOM = new RegExp(`^[${ATEXT}]+(?:\\.[${ATEXT}]+)*$`);

const DOMAIN_DOT_ATOM =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

export function isSafeReplyToAddress(raw: string | null | undefined): raw is string {
  if (typeof raw !== "string") return false;
  const v = raw.trim();
  if (v.length === 0 || v.length > 254) return false;
  if (/[\u0000-\u001f\u007f-\u009f\s,;<>()[\]\\"]/.test(v)) return false;
  const at = v.lastIndexOf("@");
  if (at <= 0 || at === v.length - 1) return false;
  const local = v.slice(0, at);
  const domain = v.slice(at + 1);
  if (local.length > 64 || domain.length > 253) return false;
  return LOCAL_DOT_ATOM.test(local) && DOMAIN_DOT_ATOM.test(domain);
}

export function resolveReplyTo(studioContactEmail: string | null | undefined): string | null {
  const v = typeof studioContactEmail === "string" ? studioContactEmail.trim() : "";
  return isSafeReplyToAddress(v) ? v : null;
}

export function studioClientContactEmail(studio: {
  postcare_contact_email?: string | null;
  owner_email?: string | null;
}): string | null {
  const override = studio.postcare_contact_email?.trim();
  if (isSafeReplyToAddress(override)) return override;
  const fallback = studio.owner_email?.trim();
  if (isSafeReplyToAddress(fallback)) return fallback;
  return null;
}

export type StudioEmailIdentity = {
  displayName: string | null;
  replyTo: string | null;
};

export function studioEmailIdentity(studio: {
  name?: string | null;
  postcare_contact_email?: string | null;
  owner_email?: string | null;
}): StudioEmailIdentity {
  return {
    displayName: studio.name ?? null,
    replyTo: resolveReplyTo(studioClientContactEmail(studio)),
  };
}
