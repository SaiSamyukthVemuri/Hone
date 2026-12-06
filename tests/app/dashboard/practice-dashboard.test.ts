import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  summarizeAppointments,
  summarizeProcedureCompleteness,
} from "@/lib/dashboard/practice-metrics";
import { resolvePeriodRange } from "@/lib/booking/reporting-period";
import type { ClientProcedureRecord } from "@/lib/record-keeping/queries";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
describe("resolvePeriodRange", () => {
  it("today is a single local day", () => {
    expect(resolvePeriodRange("2026-06-11", "today")).toEqual({
      startLocal: "2026-06-11",
      endLocalExclusive: "2026-06-12",
      label: "today",
    });
  });
  it("week starts Sunday (2026-06-11 is a Thursday)", () => {
    expect(resolvePeriodRange("2026-06-11", "week")).toEqual({
      startLocal: "2026-06-07",
      endLocalExclusive: "2026-06-14",
      label: "this week",
    });
  });
  it("a Sunday starts its own week; the following Saturday belongs to it", () => {
    expect(resolvePeriodRange("2026-06-07", "week").startLocal).toBe(
      "2026-06-07",
    );
    expect(resolvePeriodRange("2026-06-13", "week").startLocal).toBe(
      "2026-06-07",
    );
    expect(resolvePeriodRange("2026-06-14", "week").startLocal).toBe(
      "2026-06-14",
    );
  });
  it("month spans the calendar month, including December rollover", () => {
    expect(resolvePeriodRange("2026-06-11", "month")).toEqual({
      startLocal: "2026-06-01",
      endLocalExclusive: "2026-07-01",
      label: "this month",
    });
    expect(resolvePeriodRange("2026-12-15", "month").endLocalExclusive).toBe(
      "2027-01-01",
    );
  });
});
const NOW = "2026-06-11T12:00:00.000Z";
describe("summarizeAppointments", () => {
  it("counts statuses and values from service prices", () => {
    const m = summarizeAppointments(
      [
        { status: "completed", starts_at: "2026-06-09T10:00:00Z", cancellation_reason: null, price_cents: 6000 },
        { status: "completed", starts_at: "2026-06-10T10:00:00Z", cancellation_reason: null, price_cents: 12000 },
        { status: "confirmed", starts_at: "2026-06-12T10:00:00Z", cancellation_reason: null, price_cents: 6000 },
        { status: "confirmed", starts_at: "2026-06-10T09:00:00Z", cancellation_reason: null, price_cents: 6000 },
        { status: "cancelled", starts_at: "2026-06-11T10:00:00Z", cancellation_reason: "late_cancellation", price_cents: 6000 },
        { status: "cancelled", starts_at: "2026-06-11T11:00:00Z", cancellation_reason: "client_request", price_cents: 6000 },
        { status: "no_show", starts_at: "2026-06-09T15:00:00Z", cancellation_reason: null, price_cents: 6000 },
      ],
      NOW,
    );
    expect(m.total).toBe(7);
    expect(m.completed).toBe(2);
    expect(m.upcoming).toBe(1);
    expect(m.cancelled).toBe(2);
    expect(m.lateCancellations).toBe(1);
    expect(m.noShows).toBe(1);
    expect(m.bookedValueCents).toBe(6000 + 12000 + 6000 + 6000);
    expect(m.completedValueCents).toBe(18000);
  });
  it("missing service price contributes nothing and never crashes", () => {
    const m = summarizeAppointments(
      [
        { status: "completed", starts_at: "2026-06-09T10:00:00Z", cancellation_reason: null, price_cents: null },
      ],
      NOW,
    );
    expect(m.completed).toBe(1);
    expect(m.bookedValueCents).toBe(0);
    expect(m.completedValueCents).toBe(0);
  });
});
function record(over: Partial<ClientProcedureRecord>): ClientProcedureRecord {
  return {
    sessionId: "s",
    clientId: "c",
    startedAt: "2026-06-10T10:00:00Z",
    modality: "electrolysis",
    clientName: "Chloe Testing",
    dateOfBirth: "1990-01-01",
    phone: "555",
    email: "c@example.com",
    address: "1 Main St",
    operatorName: "Chloe Vemuri LE",
    aftercareExplainedAt: "2026-06-10T11:00:00Z",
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
    const m = summarizeProcedureCompleteness([record({}), record({ operatorName: null })]);
    expect(m.recordsMissingDetails).toBe(1);
    expect(m.detailGaps).toHaveLength(m.recordsMissingDetails);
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
describe("action metrics + Today section", () => {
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
});
