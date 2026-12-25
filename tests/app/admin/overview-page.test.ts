import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { OverviewView } from "@/app/admin/overview-view";
import { readFilters } from "@/lib/admin/business/period";
import { buildSample, SAMPLE_NOW } from "@/lib/admin/business/sample";

vi.mock("server-only", () => ({}));
type Props = ComponentProps<typeof OverviewView>;
const { book } = buildSample();
const text = (over: Partial<Props> = {}, params = {}) => {
  const props: Props = { book, sampleGap: null, filters: readFilters(params, new Date(SAMPLE_NOW)), attention: [], unreadAttention: [], controls: null, compare: "COMPARE", loadSample: "LOAD", ...over };
  return renderToStaticMarkup(createElement(OverviewView, props)).replaceAll("<!-- -->", "");
};

describe("Overview", () => {
  it("shows the approved figures from the sample's own rows", () => {
    const html = text();
    for (const part of ["$5,080", "+12.0% over last period", "$4,400", "62 paying studios of 84, all currencies", "$386", "$412 collected, $26 refunded", "248", "200 active in 30 days", "3.3%", "Studio users counts the people of all 89 studios, also suspended and archived ones.", "count the 84 with a subscription or free access", "2 of the 60 studios paying on Dec 1 cancelled.", "December 1–24, 2026"]) expect(html, part).toContain(part);
  });
  it("each figure opens the page behind it with the same period and currency", () => {
    const html = text({}, { period: "30d", currency: "CAD" });
    for (const page of ["revenue", "subscriptions", "taxes"]) expect(html).toContain(`href="/admin/${page}?period=30d&amp;currency=CAD"`);
  });
  it("Auto-renew and Ending open their lists with the same period and currency", () => {
    const html = text({}, { period: "30d", currency: "CAD" });
    for (const show of ["renewing", "ending"]) expect(html).toContain(`href="/admin/subscriptions?period=30d&amp;currency=CAD&amp;show=${show}#studios"`);
    expect(html).toContain('href="/admin/users?period=30d&amp;currency=CAD"');
  });
  it("names money in another currency beside the figures, never inside them", () => {
    const cad = { ...book.entries.find((e) => e.kind === "payment" && e.at > "2026-12-02")!, id: "cad", currency: "CAD", totalCents: 12_345, taxCents: 0, taxes: [] };
    const html = text({ book: { ...book, entries: [...book.entries, cad] } });
    expect(html).toContain("Hone also collected $123.45 CAD in this period. It is in no USD amount on this page.");
    expect(html).toContain("$5,080");
    expect(text()).not.toContain("Hone also collected");
  });
  it("tells a sample that is not loaded from one that could not be read", () => {
    const missing = text({ sampleGap: "missing" });
    expect(missing).toContain("You see the real records of this test site");
    expect(missing).toContain("LOAD");
    const unreadable = text({ sampleGap: "unreadable" });
    expect(unreadable).toContain("The sample data could not be read");
    expect(unreadable).not.toContain("LOAD");
  });
  it("a source that was not read is unknown, never zero and never a quiet day", () => {
    const html = text({ book: { ...book, mode: "live", unread: ["money", "subscriptions"], people: null }, unreadAttention: ["alerts"] });
    expect(html).toContain("Could not read: Hone&#x27;s money, the history of subscriptions");
    expect(html.match(/>Unknown</g)!.length).toBe(4);
    expect(html).toContain("Could not read: alerts");
    expect(html).not.toContain("Nothing right now.");
  });
  it("before the first comparison with Stripe an empty record is unknown and offers the comparison", () => {
    const html = text({ book: { ...book, mode: "live", entries: [], compared: { state: "never", at: null, coversFrom: null } } });
    expect(html).toContain("Hone has not compared its record with Stripe yet");
    expect(html).toContain("COMPARE");
    expect(html).toContain(">Unknown<");
  });
  it("after a refused read of Stripe an empty record is unknown too, and says up to when it is complete", () => {
    const html = text({ book: { ...book, mode: "live", entries: [], compared: { state: "failed", at: "2026-12-01T12:00:00.000Z", coversFrom: null } } });
    expect(html).toContain("Hone could not read everything from Stripe");
    expect(html).toContain("The figures are complete up to");
    expect(html).not.toContain("over last period");
    expect(html).not.toMatch(/>\$0(\.00)?</);
  });
  it.each(["never", "failed"] as const)("sample off, comparison %s and nothing recorded: no count and no zero", (state) => {
    const html = text({ book: { ...book, mode: "live", entries: [], changes: [], compared: { state, at: null, coversFrom: null } } });
    for (const part of ["paying studios of", "0 paying", "None yet", "No studio was paying", "Auto-renew"]) expect(html, part).not.toContain(part);
    expect(html).not.toMatch(/>\$?0(\.00)?</);
    expect(html.match(/>Unknown</g)).toHaveLength(3);
    expect(html, "people are read from Hone's own record").toContain("200 active in 30 days");
    expect(html).toContain("How many have a subscription or free access is not known yet.");
    expect(html).toContain("Unknown. Not confirmed with Stripe yet.");
  });
  it("a verified zero is a zero, and a quiet day says so", () => {
    const html = text({ book: { ...book, mode: "live", entries: [] } });
    expect(html).toContain(">$0<");
    expect(html).toContain("Nothing right now.");
  });
});
