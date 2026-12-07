const DEFAULT_ADMIN_EMAILS: ReadonlyArray<string> = [];

let missingEnvWarned = false;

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

  if (process.env.NODE_ENV === "production") {
    if (!missingEnvWarned) {
      missingEnvWarned = true;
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

  return DEFAULT_ADMIN_EMAILS;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let missingIdsWarned = false;
let invalidIdsWarned = false;

export function parseAdminUserIds(raw: string | undefined): ReadonlyArray<string> {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => UUID_PATTERN.test(entry));
}

function logOnce(event: string): void {
  console.warn(
    JSON.stringify({
      event,
      environment: process.env.NODE_ENV,
      timestamp: new Date().toISOString(),
    }),
  );
}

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

export function isAdmin(user: AdminCandidate | null | undefined): boolean {
  const ids = getAdminUserIds();
  if (!user || !user.id || !user.email) return false;
  if (!getAdminEmails().includes(user.email.toLowerCase())) return false;
  if (ids === null) return true;
  return ids.includes(user.id.toLowerCase());
}
