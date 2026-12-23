// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { actAsBrowser, actAsServer } from "../helpers/browser-clock";
import { inStudio } from "../helpers/studio-shell";
import { FormattedDateTime } from "@/components/formatted-date-time";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => actAsServer());
it.each([
  ["America/Vancouver", "America/Los_Angeles", "2027-01-15T17:00:00Z", /10:00 AM GMT-7$/],
  ["America/Vancouver", "America/Vancouver", "2027-01-15T17:00:00Z", /10:00 AM (PDT|MST|PST|GMT-7)$/],
  ["America/Toronto", "America/Toronto", "2027-01-15T17:00:00Z", /12:00 PM EST$/],
  ["America/St_Johns", "America/Halifax", "2027-01-15T17:00:00Z", /1:30 PM GMT-3:30$/],
])("%s read by a browser with the rules of %s", async (tz, believed, iso, want) => {
  const page = inStudio(tz, h(FormattedDateTime, { iso, timeZone: tz }));
  actAsBrowser(tz, believed);
  const host = document.createElement("div");
  await act(async () => createRoot(host).render(page));
  const text = (host.textContent ?? "").replace(/\s+/g, " ");
  console.info("LABEL", tz, believed, text);
  expect(text).toMatch(want);
});
