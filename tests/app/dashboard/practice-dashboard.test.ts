import { describe, expect, it } from "vitest";
import { dayHeading, emptyDayMessage } from "@/lib/dashboard/day-navigation";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  summarizeAppointments,
  summarizeProcedureCompleteness,
} from "@/lib/dashboard/practice-metrics";
import type { ClientProcedureRecord } from "@/lib/record-keeping/queries";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const PAGE = read("app/(app)/dashboard/page.tsx");
const SNAPSHOT = read("app/(app)/dashboard/practice-snapshot.tsx");
const METRICS = read("lib/dashboard/practice-metrics.ts");
const LAYOUT = read("app/(app)/layout.tsx");
const NOW = "2026-06-11T12:00:00.000Z";
describe("summarizeAppointments", () => {
  it("counts statuses", () => {
    const m = summarizeAppointments(
      [
        { status: "completed", starts_at: "2026-06-09T10:00:00Z", cancellation_reason: null },
        { status: "completed", starts_at: "2026-06-10T10:00:00Z", cancellation_reason: null },
        { status: "confirmed", starts_at: "2026-06-12T10:00:00Z", cancellation_reason: null },
        { status: "confirmed", starts_at: "2026-06-10T09:00:00Z", cancellation_reason: null },
        { status: "cancelled", starts_at: "2026-06-11T10:00:00Z", cancellation_reason: "late_cancellation" },
        { status: "cancelled", starts_at: "2026-06-11T11:00:00Z", cancellation_reason: "client_request" },
        { status: "no_show", starts_at: "2026-06-09T15:00:00Z", cancellation_reason: null },
      ],
      NOW,
    );
    expect(m.total).toBe(7);
    expect(m.completed).toBe(2);
    expect(m.upcoming).toBe(1);
    expect(m.cancelled).toBe(2);
    expect(m.lateCancellations).toBe(1);
    expect(m.noShows).toBe(1);
    expect(Object.keys(m).sort()).toEqual(["cancelled", "completed", "lateCancellations", "noShows", "total", "upcoming"]);
  });
});
function record(over: Partial<ClientProcedureRecord>): ClientProcedureRecord {
  return {
    sessionId: "s",
    clientId: "c",
    clientRead: true,
    startedAt: "2026-06-10T10:00:00Z",
    modality: "electrolysis",
    clientName: "Chloe Testing",
    clientPreferredName: null,
    dateOfBirth: "1990-01-01",
    phone: "555",
    email: "c@example.com",
    address: "1 Main St",
    operatorId: "p-me",
    operatorName: "Chloe Vemuri LE",
    aftercareExplainedAt: "2026-06-10T11:00:00Z",
    readOnly: false,
    areas: [
      { name: "Chin", probeLabel: "F3", probeLotNumber: "460941", minutesPerformed: 15, machineFrequency: null },
    ],
    ...over,
  };
}
describe("summarizeProcedureCompleteness", () => {
  it("a fully complete record counts nowhere", () => {
    const m = summarizeProcedureCompleteness([record({})]);
    expect(m).toEqual({
      reviewedSessions: 1,
      incompleteRecords: 0,
      missingProbeLots: 0,
      aftercareNotMarked: 0,
      recordsMissingDetails: 0,
      detailGaps: [],
    });
  });
  it("detailGaps itemizes exactly the records recordsMissingDetails counts", () => {
    const m = summarizeProcedureCompleteness([record({}), record({ operatorId: null, operatorName: null })]);
    expect(m.recordsMissingDetails).toBe(1);
    expect(m.detailGaps).toHaveLength(m.recordsMissingDetails);
  });
  it("HON-48 B1: each detail gap carries its session's practitioner, so Mine can keep the viewer's own", () => {
    const m = summarizeProcedureCompleteness([
      record({ sessionId: "s1", operatorId: null, operatorName: null, practitionerId: "p-me" }),
      record({ sessionId: "s2", operatorId: null, operatorName: null, practitionerId: "p-other" }),
    ]);
    expect(m.detailGaps?.map((g) => [g.sessionId, g.practitionerId])).toEqual([["s1", "p-me"], ["s2", "p-other"]]);
  });
  it("missing lot, aftercare, or demographics flag the record", () => {
    const m = summarizeProcedureCompleteness([
      record({
        areas: [
          { name: "Chin", probeLabel: null, probeLotNumber: null, minutesPerformed: null, machineFrequency: null },
          { name: "Lip", probeLabel: null, probeLotNumber: "1", minutesPerformed: null, machineFrequency: null },
        ],
      }),
      record({ aftercareExplainedAt: null }),
      record({ dateOfBirth: null }),
      record({}),
    ]);
    expect(m.reviewedSessions).toBe(4);
    expect(m.incompleteRecords).toBe(3);
    expect(m.missingProbeLots).toBe(1);
    expect(m.aftercareNotMarked).toBe(1);
  });
});
describe("dashboard placement", () => {
  it("top-level Dashboard nav exists; Record Keeping stays separate", () => {
    expect(LAYOUT).toMatch(/>\s*Dashboard\s*</);
    expect(LAYOUT).toMatch(/href="\/dashboard"/);
    expect(LAYOUT).toMatch(/href="\/records"/);
    expect(() => read("app/(app)/settings/dashboard/page.tsx")).toThrow();
    expect(() => read("app/(app)/records/dashboard/page.tsx")).toThrow();
  });
  it("the page is protected (server component resolving studio) and is the login landing", () => {
    expect(PAGE).toMatch(/requirePractitionerWithStudio/);
    expect(PAGE).not.toMatch(/^"use client"/);
  });
  it("period filters render with This week as the default", () => {
    expect(SNAPSHOT).toMatch(/label: "Today"/);
    expect(SNAPSHOT).toMatch(/label: "This week"/);
    expect(SNAPSHOT).toMatch(/label: "This month"/);
    expect(PAGE).toMatch(/:\s*"week";/);
  });
});
describe("action metrics + Today section", () => {
  it("the three action COUNT TILES are gone; their work is itemized instead", () => {
    const MODEL = read("lib/dashboard/todo-model.ts");
    expect(SNAPSHOT).not.toMatch(/Incomplete procedure records/);
    expect(SNAPSHOT).not.toMatch(/Missing probe lot numbers/);
    expect(SNAPSHOT).not.toMatch(/href="\/records\?section=procedures"/);
    expect(MODEL).toMatch(/records_details:studio/);
    expect(MODEL).toMatch(/missing client or operator details/);
    expect(MODEL).toMatch(/href: "\/records\?section=procedures"/);
    expect(
      MODEL.match(/records_details:studio/g)?.length,
      "the roll-up must be emitted exactly once",
    ).toBe(1);
  });
  it("recordsMissingDetails excludes the two itemized gaps", () => {
    const aftercareOnly = summarizeProcedureCompleteness([
      record({ aftercareExplainedAt: null }),
    ]);
    expect(aftercareOnly.incompleteRecords).toBe(1);
    expect(aftercareOnly.aftercareNotMarked).toBe(1);
    expect(aftercareOnly.recordsMissingDetails).toBe(0);
    const lotOnly = summarizeProcedureCompleteness([
      record({
        areas: [
          { name: "Chin", probeLabel: "F3", probeLotNumber: null, minutesPerformed: 15, machineFrequency: null },
        ],
      }),
    ]);
    expect(lotOnly.incompleteRecords).toBe(1);
    expect(lotOnly.missingProbeLots).toBe(1);
    expect(lotOnly.recordsMissingDetails).toBe(0);
    const details = summarizeProcedureCompleteness([record({ dateOfBirth: null })]);
    expect(details.incompleteRecords).toBe(1);
    expect(details.recordsMissingDetails).toBe(1);
  });
  it("clients-with-watch-notes is explicitly deferred (not silently dropped)", () => {
    const DOCS = read("docs/13_BACKLOG_AND_DECISIONS.md");
    expect(DOCS).toMatch(/[Cc]lients (with watch notes|needing attention).*defer/s);
  });
  it("Today roster remains with its empty state", () => {
    const d = "2026-08-20";
    expect(PAGE).toMatch(/<h2[^>]*>\s*\{dayHeading\(selectedDayLocal, todayLocal\)\}/);
    expect(dayHeading(d, d)).toBe("Today");
    expect(PAGE).toMatch(
      /<EmptyDayState selectedDay=\{selectedDayLocal\} todayLocal=\{todayLocal\} \/>/,
    );
    expect(emptyDayMessage(d, d)).toBe("No appointments today.");
  });
});
describe("data behavior safety", () => {
  it("metrics are read-only and never read a payment or a price", () => {
    expect(METRICS).not.toMatch(/\.insert\(|\.update\(|\.delete\(/);
    expect(METRICS).not.toMatch(/payment_charge_attempts|price_cents|stripe/i);
  });
});
