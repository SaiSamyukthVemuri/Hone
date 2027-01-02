import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const COMPONENT_PATH = path.resolve(
  __dirname,
  "../../components/client-appointment-timeline.tsx",
);
const SOURCE = readFileSync(COMPONENT_PATH, "utf8");
describe("ClientAppointmentTimeline classification rules", () => {
  it("routes cancelled status to the Cancelled bucket regardless of starts_at", () => {
    expect(SOURCE).toMatch(
      /if \(row\.status === "cancelled"\) return "cancelled";/,
    );
  });
  it("routes no_show status to the No-show bucket regardless of starts_at", () => {
    expect(SOURCE).toMatch(
      /if \(row\.status === "no_show"\) return "noShow";/,
    );
  });
  it("upcoming = confirmed AND starts_at > now", () => {
    expect(SOURCE).toMatch(
      /startMs > nowMs && row\.status === "confirmed"[\s\S]*?return "upcoming";/,
    );
  });
  it("needsCharting = past + (confirmed/completed) + no linked session, or a finished visit whose linked chart is empty (HON-11)", () => {
    expect(SOURCE).toMatch(/if \(row\.linked_session && \(row\.linked_session\.charted !== false \|\| row\.status !== "completed"\)\) return "charted";/);
    expect(SOURCE).toMatch(/return "needsCharting";/);
  });
});
describe("link shapes", () => {
  it("Chart session links to /clients/<clientId>/sessions/new?appointment_id=<row.id>", () => {
    expect(SOURCE).toMatch(
      /\/clients\/\$\{clientId\}\/sessions\/new\?appointment_id=\$\{encodeURIComponent\(row\.id\)\}/,
    );
  });
  it("View session links to /clients/<clientId>/sessions/<linkedSession.id>", () => {
    expect(SOURCE).toMatch(
      /\/clients\/\$\{clientId\}\/sessions\/\$\{row\.linked_session\.id\}/,
    );
  });
  it("Open appointment links to /calendar/<row.id>", () => {
    expect(SOURCE).toMatch(/\/calendar\/\$\{row\.id\}/);
  });
});
describe("affordance rules per bucket", () => {
  it("cancelled and noShow do NOT render a Chart session link", () => {
    const cancelBranch =
      SOURCE.match(
        /if \(bucket === "cancelled" \|\| bucket === "noShow"\)[\s\S]*?\n  \}/,
      )?.[0] ?? "";
    expect(cancelBranch).not.toMatch(/Chart session/);
    expect(cancelBranch).toMatch(/Open appointment/);
  });
  it("upcoming does NOT render a Chart session link (calendar detail is the right place)", () => {
    const trail = SOURCE.slice(SOURCE.lastIndexOf("\n  return ("));
    expect(trail).not.toMatch(/Chart session/);
    expect(trail).toMatch(/Open appointment/);
  });
  it("needsCharting renders Chart session AS PRIMARY", () => {
    const needsBranch =
      SOURCE.match(/if \(bucket === "needsCharting"\)[\s\S]*?\n  \}/)?.[0] ?? "";
    expect(needsBranch).toMatch(/Chart session/);
    expect(needsBranch).toMatch(/variant: "primary"/);
  });
  it("charted renders View session AS PRIMARY", () => {
    const chartedBranch =
      SOURCE.match(
        /if \(bucket === "charted" && row\.linked_session\)[\s\S]*?\n  \}/,
      )?.[0] ?? "";
    expect(chartedBranch).toMatch(/View session/);
        expect(chartedBranch).toMatch(/variant: "primary"/);
  });
});
describe("cancelled metadata rendering", () => {
  it("renders cancelled_at and cancellation_reason when present", () => {
    expect(SOURCE).toMatch(/Cancelled <FormattedDateTime iso=\{cancelledAt\}/);
    expect(SOURCE).toMatch(/Reason: \{reason\}/);
  });
  it("safely renders nothing when cancelled_at and reason are both null", () => {
    expect(SOURCE).toMatch(/if \(!cancelledAt && !reason\) return null;/);
  });
});
describe("date/time formatting goes through <FormattedDateTime>", () => {
  it("uses the shared component for the starts_at row label", () => {
    expect(SOURCE).toMatch(/<FormattedDateTime iso=\{row\.starts_at\}/);
  });
  it("uses format=\"time\" for the trailing ends_at portion of the row", () => {
    expect(SOURCE).toMatch(
      /<FormattedDateTime iso=\{row\.ends_at\} format="time"/,
    );
  });
});
const PAGE_PATH = path.resolve(
  __dirname,
  "../../app/(app)/clients/[id]/page.tsx",
);
const PAGE_SOURCE = readFileSync(PAGE_PATH, "utf8");
describe("client profile Sessions tab embeds the appointment timeline", () => {
  // The Sessions tab body moved into SessionsTab; page.tsx loads the rows and mounts it.
  const TAB_SOURCE = readFileSync(path.resolve(__dirname, "../../app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx"), "utf8");
  it("imports ClientAppointmentTimeline", () => {
    expect(TAB_SOURCE).toMatch(
      /import \{ ClientAppointmentTimeline \} from "@\/components\/client-appointment-timeline"/,
    );
  });
  it("calls getAppointmentsForClientProfile with the resolved studio + client ids", () => {
    expect(PAGE_SOURCE).toMatch(
      /getAppointmentsForClientProfile\(\s*studio\.id,\s*client\.id,?\s*\)/,
    );
  });
  it("renders appointments outside the treatment timeline with the resolved client id", () => {
    expect(TAB_SOURCE).toMatch(
      /<ClientAppointmentTimeline clientId=\{clientId\} rows=\{timeline\.otherAppointments\} attribution=\{props\.bookingAttribution\} canEdit=\{props\.isOwner\} \/>/,
    );
    expect(PAGE_SOURCE).toMatch(
      /planSessionTimeline\(sessions, appointmentTimeline, visitNowMs, sp\.sessions_page\)/,
    );
    expect(PAGE_SOURCE).toMatch(
      /<SessionsTab[\s\S]*?clientId=\{client\.id\}[\s\S]*?timeline=\{sessionTimeline\}/,
    );
  });
  it("no longer renders the legacy 'Visits awaiting charting' section", () => {
    expect(PAGE_SOURCE).not.toMatch(/Visits awaiting charting/);
  });
  it("top-level + Log session button carries the secondary-path helper text", () => {
    expect(PAGE_SOURCE).toMatch(/Log session is for walk-ins\. For booked appointments, chart from the\s+appointment row in Sessions\./);
  });
});

describe("a timeline row lays out at phone width (390px)", () => {
  const row = SOURCE.slice(SOURCE.indexOf("function TimelineRow"), SOURCE.indexOf("function StatusBadge"));
  it("the details column has a real flex basis, so the actions wrap below it instead of squeezing it", () => {
    const li = row.match(/<li className="([^"]+)"/)![1]!;
    expect(li.split(" ")).toContain("flex-wrap");
    const details = row.match(/<li [^>]*>\s*<div className="([^"]+)"/)![1]!.split(" ");
    expect(details).not.toContain("flex-1");
    expect(details).toContain("basis-64");
    expect(details).toContain("grow");
  });
  it("the start date-time and the end time never break inside themselves", () => {
    expect(row).toMatch(/<span className="whitespace-nowrap">\s*<FormattedDateTime iso=\{row\.starts_at\} \/>\s*<\/span>/);
    expect(row).toMatch(/<span className="whitespace-nowrap">\s*<span className="font-normal text-fg-muted"> to <\/span>\s*<FormattedDateTime iso=\{row\.ends_at\} format="time" \/>/);
  });
  it("the status badge stays on one line", () => {
    const badge = SOURCE.slice(SOURCE.indexOf("function StatusBadge"), SOURCE.indexOf("function CancelledMeta"));
    expect(badge).toMatch(/className=\{`[^`]*whitespace-nowrap/);
  });
});
