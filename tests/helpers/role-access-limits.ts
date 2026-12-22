import type { AccessItemId } from "@/lib/team/role-access";

// Every limit the owner reads next to a line of the preview, and where it is proved.
// Rewording a limit fails until the sentence here is changed too. Read the named check before you change it:
//   screens   tests/security/role-access-preview.test.ts runs the real screen or action
//   database  tests/db/role-access-preview.db.test.ts runs the real database command
export type LimitName = `${AccessItemId}, ${"practitioner" | "receptionist"}`;
type Limit = { says: string; provedBy: readonly ("screens" | "database")[] };

export const LIMITS = {
  "calendar-see, receptionist": { says: "Visit time and status, client, service and practitioner only", provedBy: ["screens", "database"] },
  "calendar-book, practitioner": { says: "Only with themselves", provedBy: ["screens"] },
  "calendar-book, receptionist": { says: "Open times only", provedBy: ["screens", "database"] },
  "calendar-change, practitioner": { says: "Can move only their own visits", provedBy: ["database"] },
  "calendar-change, receptionist": { says: "The front desk has no button for this yet", provedBy: ["screens"] },
  "calendar-block, practitioner": { says: "Only their own time", provedBy: ["screens", "database"] },
  "clients-find, receptionist": { says: "Name, with phone and email partly hidden", provedBy: ["screens", "database"] },
  "clients-contact, receptionist": { says: "One booked visit at a time", provedBy: ["screens", "database"] },
} as const satisfies Partial<Record<LimitName, Limit>>;

export type ProvedLimit = keyof typeof LIMITS;

export function limitsProvedBy(where: "screens" | "database"): ProvedLimit[] {
  return (Object.keys(LIMITS) as ProvedLimit[]).filter((name) => (LIMITS[name].provedBy as readonly string[]).includes(where)).sort();
}
