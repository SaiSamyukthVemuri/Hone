// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { CASES, actAsBrowser, actAsServer, instant } from "../helpers/browser-clock";
import { inStudio } from "../helpers/studio-shell";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { describeSameDay } from "@/lib/booking/same-day-shared";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => { actAsServer(); document.body.replaceChildren(); });

it("the last public booking step, which asks about a second visit on one day, has the studio's clock", () => {
  const page = readFileSync("app/book/[slug]/visit/finish/page.tsx", "utf8");
  expect(page).toMatch(/<StudioClockProvider clock=\{studioClockTable\(studio\.timezone\)\}>\s*<FinishSign\b/);
});

describe.each(CASES)("$tz on $day in a browser whose clock rules are $browser", ({ tz, day, offset, believed }) => {
  const at = instant(day, "10:20", offset);
  async function show() {
    const page = inStudio(tz, createElement(FormattedDateTime, { iso: at, format: "visit", timeZone: tz }));
    const host = document.body.appendChild(document.createElement("div"));
    actAsBrowser(tz, believed);
    await act(async () => createRoot(host).render(page));
    return host.textContent ?? "";
  }

  it("a visit that names its zone shows the studio's hour, and the offset instead of a name the browser has wrong", async () => {
    const text = await show();
    expect(text).toMatch(/10:20\sAM/);
    const wrongHour = !/10:20/.test(new Intl.DateTimeFormat("en-US", { timeZone: believed, timeStyle: "short" }).format(new Date(at)));
    if (wrongHour) expect(text).toMatch(new RegExp(`10:20\\sAM GMT${offset}$`));
    expect(text).toMatch(/10:20\sAM\s\S+$/);
  });

  it("the question about a second visit on one day shows the studio's hour", async () => {
    await show();
    const words = describeSameDay({ timezone: tz, localDate: day, existing: [{ startsAt: at, durationMinutes: 30 }], proposed: { startsAt: at, durationMinutes: 30 }, ack: "a" }, "staff");
    expect(JSON.stringify(words)).toMatch(/10:20\sAM/);
  });
});
