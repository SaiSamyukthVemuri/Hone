export type DirectoryRole = "owner" | "practitioner" | "receptionist";

export type DirectorySourceClient = {
  id: string;
  name: string;
  preferred_name?: string | null;
  pronouns: string | null;
  email: string | null;
  phone: string | null;
  archived_at: string | null;
};

export type DirectoryIdentityRow = {
  id: string;
  displayName: string;
  nameOnFile: boolean;
  pronouns: string | null;
  email: string | null;
  phone: string | null;
  archivedAt: string | null;
};

export const NAME_ON_FILE_LABEL = "Name on file";

function clean(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export function normalizeDirectoryRole(role: unknown): DirectoryRole {
  return role === "owner" || role === "practitioner" ? role : "receptionist";
}

export function isStaffRole(role: unknown): role is "owner" | "practitioner" {
  return role === "owner" || role === "practitioner";
}

function project(c: DirectorySourceClient): DirectoryIdentityRow {
  const preferred = clean(c.preferred_name);
  const stored = clean(c.name);
  return {
    id: c.id,
    displayName: preferred || stored,
    nameOnFile: preferred.length === 0,
    pronouns: c.pronouns,
    email: c.email,
    phone: c.phone,
    archivedAt: c.archived_at,
  };
}

export function projectStaffRow(c: DirectorySourceClient): DirectoryIdentityRow {
  return project(c);
}

export function projectReceptionistRow(c: DirectorySourceClient): DirectoryIdentityRow {
  const row = project(c);
  const blank = row.displayName.length === 0;
  return { ...row, displayName: blank ? NAME_ON_FILE_LABEL : row.displayName, nameOnFile: blank, pronouns: null };
}

export function projectRowForRole(role: unknown, c: DirectorySourceClient): DirectoryIdentityRow {
  return normalizeDirectoryRole(role) === "receptionist" ? projectReceptionistRow(c) : projectStaffRow(c);
}
