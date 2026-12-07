import { getNewClientReadiness } from "@/lib/booking/new-client-readiness";
import { isLaunchComplete } from "@/lib/settings/launch-completion";
import type { SettingsNavEntry } from "@/lib/settings/nav";

export const launchNav: ReadonlyArray<SettingsNavEntry> = [
  {
    id: "launch",
    group: "setup",
    label: "Setup",
    href: "/settings/launch",
    roles: ["owner"],
    visibleWhen: async ({ studio }) =>
      !isLaunchComplete(await getNewClientReadiness(studio), studio),
    order: 10,
  },
];
