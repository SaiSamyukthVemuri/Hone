import "server-only";

import { practitionerHoursOn } from "@/lib/booking/practitioner-hours";
import { canViewClientBilling } from "@/lib/clients/profile-tabs";
import { isDeskEnabled } from "@/lib/desk/flag";
import { NAV_ENTRIES, isNavEntryVisible } from "@/lib/search/navigation-registry";
import type { SettingsNavContext } from "@/lib/settings/nav";
import { getSettingsNavigation } from "@/lib/settings/nav-registry";
import { roleAccessByRole, type LiveAccess, type LiveGate, type RoleAccessByRole } from "./role-access";

type Staff = "owner" | "practitioner";

async function staffAccess(role: Staff, studio: SettingsNavContext["studio"]) {
  const { items } = await getSettingsNavigation(role, studio);
  const studioItems = items.filter((item) => item.group === "studio");
  const has = (id: string) => items.some((item) => item.id === id);
  const reports = NAV_ENTRIES.filter((entry) => entry.href.startsWith("/financials"));
  const gates: Record<LiveGate, boolean> = {
    clientBilling: canViewClientBilling(role),
    moneyReports: reports.some((entry) => isNavEntryVisible(entry, { isOwner: role === "owner", googleCalendarEnabled: false })),
    blockTime: role === "owner" || studio.practitioner_capacity_enabled === true,
    ownHours: role === "owner" || practitionerHoursOn(studio),
    studioSettings: studioItems.length > 0,
    team: has("team"),
    studioDownload: has("data"),
  };
  return { gates, pages: items.map((item) => item.label) };
}

export async function readRoleAccess(studio: SettingsNavContext["studio"]): Promise<RoleAccessByRole | null> {
  try {
    const [owner, practitioner] = await Promise.all([staffAccess("owner", studio), staffAccess("practitioner", studio)]);
    const live: LiveAccess = {
      deskOpen: isDeskEnabled(),
      gates: { owner: owner.gates, practitioner: practitioner.gates },
      settingsPages: { owner: owner.pages, practitioner: practitioner.pages },
    };
    return roleAccessByRole(live);
  } catch {
    return null;
  }
}
