import type { InvitationRole } from "@/lib/types/database";

export type AccessLevel = "yes" | "some" | "no";

export type LiveGate = "clientBilling" | "moneyReports" | "blockTime" | "ownHours" | "studioSettings" | "team" | "studioDownload";

type Staff = "everyone" | "owner" | { gate: LiveGate };

type AccessItem = {
  id: string;
  label: string;
  staff: Staff;
  practitionerNote?: string;
  desk?: string;
  deskRefusal?: string;
};

type AccessArea = { id: string; label: string; items: readonly AccessItem[] };

export const ACCESS_AREAS = [
  {
    id: "scheduling",
    label: "Scheduling",
    items: [
      { id: "calendar-see", label: "See the studio calendar", staff: "everyone", desk: "Visit time and status, client, service and practitioner only" },
      { id: "calendar-book", label: "Book a visit", staff: "everyone", practitionerNote: "Only with themselves", desk: "Open times only" },
      {
        id: "calendar-change",
        label: "Move, cancel or complete a visit",
        staff: "everyone",
        practitionerNote: "Can move only their own visits",
        deskRefusal: "The front desk has no button for this yet",
      },
      { id: "calendar-outcome", label: "Correct a visit already marked completed, cancelled or no-show", staff: "owner" },
      { id: "calendar-block", label: "Block time on the calendar", staff: { gate: "blockTime" }, practitionerNote: "Only their own time" },
      { id: "calendar-override", label: "Book outside open hours, or give a visit to someone else", staff: "owner" },
    ],
  },
  {
    id: "clients",
    label: "Client contact information",
    items: [
      { id: "clients-find", label: "Find a client", staff: "everyone", desk: "Name, with phone and email partly hidden" },
      { id: "clients-contact", label: "See phone and email", staff: "everyone", desk: "One booked visit at a time" },
      { id: "clients-edit", label: "Add, edit or message a client", staff: "everyone" },
      { id: "clients-lists", label: "See clients with no next booking, and possible duplicates", staff: "owner" },
    ],
  },
  {
    id: "clinical",
    label: "Clinical records",
    items: [
      { id: "clinical-chart", label: "Read and write treatment records and notes", staff: "everyone" },
      { id: "clinical-forms", label: "Read health forms and consent", staff: "everyone" },
      { id: "clinical-logs", label: "Keep sterile, disinfectant and incident records", staff: "everyone" },
      { id: "clinical-link", label: "Link a chart to its visit", staff: "owner" },
      { id: "clinical-ask", label: "Ask a client by email to sign consent forms", staff: "owner" },
      { id: "clinical-restricted", label: "Read past exposure incidents, or remove a pinned note", staff: "owner" },
    ],
  },
  {
    id: "photos",
    label: "Photographs",
    items: [
      { id: "photos-see", label: "See treatment photos", staff: "everyone" },
      { id: "photos-change", label: "Add or archive photos", staff: "everyone" },
    ],
  },
  {
    id: "payments",
    label: "Payments",
    items: [
      { id: "payments-take", label: "Take a payment or give a refund", staff: "owner" },
      { id: "payments-history", label: "See what a client has paid, and their receipts", staff: { gate: "clientBilling" } },
    ],
  },
  {
    id: "reports",
    label: "Financial reports",
    items: [
      { id: "reports-see", label: "See income, spending and statements", staff: { gate: "moneyReports" } },
      { id: "reports-download", label: "Download money reports", staff: "owner" },
    ],
  },
  {
    id: "settings",
    label: "Settings",
    items: [
      { id: "settings-own", label: "Change their own profile", staff: "everyone" },
      { id: "settings-hours", label: "Set their own hours, days off and breaks", staff: { gate: "ownHours" } },
      { id: "settings-studio", label: "Change studio settings", staff: { gate: "studioSettings" } },
      { id: "settings-team", label: "Invite or remove team members", staff: { gate: "team" } },
      { id: "settings-waitlist", label: "Manage the waitlist", staff: "owner" },
      { id: "settings-download", label: "Download all studio data", staff: { gate: "studioDownload" } },
    ],
  },
] as const satisfies readonly AccessArea[];

export type AccessItemId = (typeof ACCESS_AREAS)[number]["items"][number]["id"];
export type AccessAreaId = (typeof ACCESS_AREAS)[number]["id"];

export type LiveAccess = {
  deskOpen: boolean;
  gates: Record<"owner" | "practitioner", Record<LiveGate, boolean>>;
  settingsPages: Record<"owner" | "practitioner", readonly string[]>;
};

export type RoleAccess = {
  role: InvitationRole;
  summary: string;
  areas: { id: AccessAreaId; label: string; level: AccessLevel; items: { id: AccessItemId; label: string; level: AccessLevel; note?: string }[] }[];
  settingsPages: readonly string[];
};

export type RoleAccessByRole = Record<InvitationRole, RoleAccess>;

const SUMMARY = {
  owner: "An owner can do everything you can, including money and settings. An owner cannot be removed on this page.",
  practitioner: "A practitioner sees every client and treatment record in the studio. They do not see money or studio settings.",
  receptionist: "A receptionist only uses the front desk. They see the calendar, book visits, and look up contact details for a booked visit.",
  receptionistClosed: "The front desk is not switched on, so a receptionist would not see anything yet.",
} as const;

function itemFor(item: AccessItem, role: InvitationRole, live: LiveAccess): { level: AccessLevel; note?: string } {
  if (role === "receptionist") {
    if (!live.deskOpen) return { level: "no" };
    return item.desk ? { level: "some", note: item.desk } : { level: "no", note: item.deskRefusal };
  }
  const allowed = typeof item.staff === "object" ? live.gates[role][item.staff.gate] : role === "owner" || item.staff === "everyone";
  if (!allowed) return { level: "no" };
  return role === "practitioner" && item.practitionerNote ? { level: "some", note: item.practitionerNote } : { level: "yes" };
}

function overall(levels: readonly AccessLevel[]): AccessLevel {
  if (levels.every((level) => level === "yes")) return "yes";
  return levels.every((level) => level === "no") ? "no" : "some";
}

export function roleAccess(role: InvitationRole, live: LiveAccess): RoleAccess {
  return {
    role,
    summary: role === "receptionist" && !live.deskOpen ? SUMMARY.receptionistClosed : SUMMARY[role],
    settingsPages: role === "receptionist" ? [] : live.settingsPages[role],
    areas: ACCESS_AREAS.map((area) => {
      const items = area.items.map((item) => ({ id: item.id, label: item.label, ...itemFor(item, role, live) }));
      return { id: area.id, label: area.label, items, level: overall(items.map((item) => item.level)) };
    }),
  };
}

export function roleAccessByRole(live: LiveAccess): RoleAccessByRole {
  return { owner: roleAccess("owner", live), practitioner: roleAccess("practitioner", live), receptionist: roleAccess("receptionist", live) };
}
