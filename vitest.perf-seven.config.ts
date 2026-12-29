import { defineConfig } from "vitest/config";
import base from "./vitest.config";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [
      "tests/app/calendar/check-practitioner-page.test.ts",
      "tests/app/clients/client-page-reads.test.ts",
      "tests/app/dashboard/unfinished-page.test.ts",
      "tests/app/records/procedure-print-reads.test.ts",
      "tests/app/settings/data/export-entries.test.ts",
      "tests/app/settings/waitlist-invitation-dates.test.ts",
      "tests/app/settings/waitlist-nav-visibility.test.ts",
      "tests/app/waitlist-primary-nav.test.ts",
      "tests/lib/images/linked-photo-counts.test.ts",
      "tests/lib/waitlist/entry-search-history.test.ts",
    ],
  },
});
