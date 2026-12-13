import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const FILES = [
  "app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx",
  "app/(app)/clients/[id]/_profile/tabs/PhotosTab.tsx",
  "app/(app)/clients/[id]/_profile/tabs/HealthTab.tsx",
  "app/(app)/clients/[id]/_profile/tabs/MessagesTab.tsx",
  "app/(app)/clients/[id]/_profile/tabs/BillingTab.tsx",
  "app/(app)/clients/[id]/_profile/tabs/billing-data.ts",
  "app/(app)/clients/[id]/_profile/tabs/tab-layout.tsx",
  "components/last-visit-card.tsx",
  "components/treatment-intelligence-card.tsx",
  "components/client-appointment-timeline.tsx",
  "lib/machines/recorded-summary.ts",
  "lib/sessions/machine-setup-line.ts",
];

describe("client profile tabs follow the owner's copy rules", () => {
  it.each(FILES)("%s has no em dash", (file) => {
    expect(readFileSync(file, "utf8")).not.toContain("—");
  });
});
