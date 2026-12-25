import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { OverviewView } from "@/app/admin/overview-view";
import { attentionRows, type Attention } from "@/lib/admin/attention";
import { readFilters } from "@/lib/admin/business/period";
import { buildSample, SAMPLE_NOW } from "@/lib/admin/business/sample";

vi.mock("server-only", () => ({}));
type Props = ComponentProps<typeof OverviewView>;
const { book } = buildSample();
const text = (over: Partial<Props> = {}, params = {}) => {
  const props: Props = { book, sampleMissing: false, filters: readFilters(params, new Date(SAMPLE_NOW)), attention: [], unreadAttention: [], controls: null, compare: "COMPARE", loadSample: "LOAD", ...over };
  return renderToStaticMarkup(createElement(OverviewView, props)).replaceAll("<!-- -->", "");
};

describe("Overview", () => {
  it("shows the approved figures from the sample's own rows", () => {
    const html = text();
    for (const part of ["$5,080", "+12.0% over last period", "$4,400", "62 paying studios of 84", "$386", "$412 collected, $26 refunded", "248", "203 active in 30 days", "3.3%", "2 of the 60 studios paying on Dec 1 cancelled.", "December 1–24, 2026"]) expect(html, part).toContain(part);
  });
  it("each figure opens the page behind it with the same period and currency", () => {
    const html = text({}, { period: "30d", currency: "CAD" });
    for (const page of ["revenue", "subscriptions", "taxes"]) expect(html).toContain(`href="/admin/${page}?period=30d&amp;currency=CAD"`);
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
  it("a verified zero is a zero, and a quiet day says so", () => {
    const html = text({ book: { ...book, mode: "live", entries: [] } });
    expect(html).toContain(">$0<");
    expect(html).toContain("Nothing right now.");
  });
});

describe("the rows that need attention", () => {
  const item = (kind: string, n: number, tone: Attention["tone"] = "warning"): Attention => ({ key: kind + n, kind, tone, title: "Studio " + n, facts: [], href: "/admin/studios/" + n });
  it("one kind of problem is one row with its count, its worst urgency and one action", () => {
    const rows = attentionRows([item("unpaid", 1), item("unpaid", 2, "danger"), item("lapses", 3)], "$148");
    expect(rows).toMatchObject([{ title: "Payments past due", detail: "2 studios owe $148", tone: "danger", href: "/admin/subscriptions?show=past_due" }, { title: "Invitations expiring", detail: "Studio 3", href: "/admin/studios/3" }]);
  });
  it("an alert without a group keeps its own title and link", () => {
    expect(attentionRows([{ key: "alerts", tone: "danger", title: "3 critical alerts", facts: [], href: "/admin/ops-alerts" }])).toMatchObject([{ title: "3 critical alerts", href: "/admin/ops-alerts" }]);
  });
});
