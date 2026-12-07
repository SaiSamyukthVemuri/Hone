import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MonthView } from "@/app/(app)/calendar/MonthView";

// HON-48 (Team review L1 on #1082): in the MONTH view a no-show was told apart
// from a done or completed visit by nothing but the shared dimming. A no-show
// chip now carries a dashed edge and a leading "No-show" label, and every
// terminal status reaches the chip's hover title. Synthetic data only.

const DAY = "2030-03-04";
const chip = (id: string, status: string, localTime: string, endsAt: string) => ({
  id, status, localTime,
  starts_at: `${DAY}T${localTime}:00Z`,
  ends_at: endsAt,
  service: { id: `synthetic-service-${id}`, name: `Synthetic service ${id}` },
});

const PAST_END = "2030-03-04T10:00:00Z";

function render(appts: ReturnType<typeof chip>[]): string {
  return renderToStaticMarkup(createElement(MonthView, {
    monthAnchor: DAY,
    appointmentsByDate: new Map([[DAY, appts]]) as never,
    blockedByDate: new Map(),
    today: DAY,
    isClosedDate: () => false,
  }));
}

// The chip element whose title starts with `time`.
function chipFor(html: string, time: string): string {
  const at = html.indexOf(`title="${time}`);
  expect(at).toBeGreaterThan(-1);
  const start = html.lastIndexOf("<span", at);
  let depth = 0;
  for (let i = start; i < html.length; i++) {
    if (html.startsWith("<span", i)) depth++;
    if (html.startsWith("</span>", i) && --depth === 0) return html.slice(start, i + 7);
  }
  throw new Error("unterminated chip");
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2030-03-04T12:00:00Z")); });
afterEach(() => { vi.useRealTimers(); });

describe("month view: a no-show chip is distinguishable without colour or opacity", () => {
  const html = () => render([
    chip("noshow", "no_show", "08:00", PAST_END),
    chip("done", "confirmed", "09:00", PAST_END),
    chip("completed", "completed", "07:30", PAST_END),
  ]);

  it("the no-show chip LEADS with its label, before the time and the service", () => {
    const c = chipFor(html(), "8:00");
    const body = c.slice(c.indexOf(">") + 1);
    const label = body.indexOf("No-show");
    expect(label).toBeGreaterThan(-1);
    expect(label).toBeLessThan(body.indexOf("8:00"));
    expect(label).toBeLessThan(body.indexOf("Synthetic service noshow"));
  });

});
