import type { SettingsNavEntry } from "@/lib/settings/nav";
import { personalCalendarSlot } from "./personal-slot";

export const calendarNav: ReadonlyArray<SettingsNavEntry> = [
  {
    id: "calendar",
    group: "personal",
    label: "Calendar",
    href: "/settings/calendar",
    roles: ["owner", "practitioner"],
    children: [
      {
        id: "calendar-display",
        label: "Display preferences",
        href: "/settings/calendar/display",
        roles: ["owner"],
      },
      ...(personalCalendarSlot?.views ?? []).map((v) => ({
        id: `calendar-${v.slug}`,
        label: v.label,
        href: `/settings/calendar/${v.slug}`,
      })),
    ],
    order: 20,
  },
];
