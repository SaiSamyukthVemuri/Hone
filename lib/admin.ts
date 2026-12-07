// Platform-admin allowlist for the /admin portal. Membership grants read
// access across all studios via the service-role client.
//
// Two env vars, both comma-separated:
//
//   ADMIN_EMAILS=you@example.com,other@example.com
//   ADMIN_USER_IDS=<auth user uuid>,<auth user uuid>
//
// Admin authority is keyed on verified account ids. `isAdmin` takes the
// authenticated Supabase auth user (from `supabase.auth.getUser()`), never a
// practitioner row or any other application data.
//
//   * ADMIN_USER_IDS set (non-empty): the user is admin only when its id is
//     listed AND its email is in ADMIN_EMAILS. Both must agree. Entries that
//     are not UUIDs are ignored; a value with no valid UUID at all denies
//     everyone (it never falls back to the email-only rule).
//   * ADMIN_USER_IDS unset or blank: the email allowlist alone decides, as it
//     did before ids were introduced. In production a one-time sanitized
//     warning records that the id allowlist is not configured.
//
// Fail-closed in production
// -------------------------
// When NODE_ENV === "production" and ADMIN_EMAILS is unset or empty,
// `isAdmin` returns false for every caller. There is no hardcoded
// production fallback. The previous DEFAULT_ADMIN_EMAILS list (which
// granted admin to a single known address as a lockout-prevention
// crutch) has been removed because it papered over a missing config
// in any environment that booted without ADMIN_EMAILS set. A missing
// env in prod is now visible (admin actions return their early-exit
// path; admin UI routes redirect) and a one-time error is logged so
// the operator can fix the config.
//
// Local development
// -----------------
// DEFAULT_ADMIN_EMAILS is empty: no personal address is kept in the
// repository. To reach /admin locally, set ADMIN_EMAILS in .env.local
// (see .env.local.example). The e2e harness sets it in
// e2e/helpers/local-env.ts. Production fails closed when ADMIN_EMAILS is
// unset, and also requires ADMIN_USER_IDS when that is set.

const DEFAULT_ADMIN_EMAILS: ReadonlyArray<string> = [];

let missingEnvWarned = false;

// Exported for LEAD-ALERT-01: the operator lead alert may only go to an
// address on this same allowlist, read from the env alone (never the
// non-production fallback below).
export function parseAdminEmails(raw: string | undefined): ReadonlyArray<string> {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

function getAdminEmails(): ReadonlyArray<string> {
  const fromEnv = parseAdminEmails(process.env.ADMIN_EMAILS);
  if (fromEnv.length > 0) return fromEnv;

  // Production: fail closed. No fallback admin.
  if (process.env.NODE_ENV === "production") {
    if (!missingEnvWarned) {
      missingEnvWarned = true;
      // Sanitized server-side log so the operator notices a missing
      // env without leaking config details to any user-visible
      // response. No emails or secrets included.
      console.error(
        JSON.stringify({
          event: "admin_emails_missing_in_production",
          environment: process.env.NODE_ENV,
          timestamp: new Date().toISOString(),
        }),
      );
    }
    return [];
  }

  // Non-production: dev fallback so local development does not need
  // an .env entry to hit /admin.
  return DEFAULT_ADMIN_EMAILS;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let missingIdsWarned = false;
let invalidIdsWarned = false;

// Valid auth user ids from ADMIN_USER_IDS, lowercased. Non-UUID entries are
// dropped. Exported for unit tests.
export function parseAdminUserIds(raw: string | undefined): ReadonlyArray<string> {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => UUID_PATTERN.test(entry));
}

function logOnce(event: string): void {
  // Sanitized: no emails, ids or secrets.
  console.warn(
    JSON.stringify({
      event,
      environment: process.env.NODE_ENV,
      timestamp: new Date().toISOString(),
    }),
  );
}

// null: ADMIN_USER_IDS is not configured, so the email allowlist alone
// decides. An array (possibly empty): the id allowlist is configured and is
// required in addition to the email allowlist.
function getAdminUserIds(): ReadonlyArray<string> | null {
  const raw = process.env.ADMIN_USER_IDS;
  if (!raw || raw.replace(/[\s,]/g, "").length === 0) {
    if (process.env.NODE_ENV === "production" && !missingIdsWarned) {
      missingIdsWarned = true;
      logOnce("admin_user_ids_missing_in_production");
    }
    return null;
  }
  const ids = parseAdminUserIds(raw);
  if (ids.length === 0 && !invalidIdsWarned) {
    invalidIdsWarned = true;
    logOnce("admin_user_ids_invalid");
  }
  return ids;
}

export type AdminCandidate = {
  id: string;
  email?: string | null;
};

// `user` must be the authenticated Supabase auth user for this request.
export function isAdmin(user: AdminCandidate | null | undefined): boolean {
  const ids = getAdminUserIds();
  if (!user || !user.id || !user.email) return false;
  if (!getAdminEmails().includes(user.email.toLowerCase())) return false;
  if (ids === null) return true;
  return ids.includes(user.id.toLowerCase());
}
