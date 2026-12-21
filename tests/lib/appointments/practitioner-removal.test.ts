import { describe, expect, it } from "vitest";
import {
  CHECK_REASON_TEXT,
  classifyForCheck,
  upcomingForRemoval,
  type OpenAppointment,
  type PractitionerLite,
} from "@/lib/appointments/check-practitioner";

const OWNER = "p-owner", ANN = "p-ann", GONE = "p-gone";
const NOW = new Date("2031-01-01T12:00:00Z");
const team: PractitionerLite[] = [
  { id: OWNER, role: "owner", active: true, displayName: "Olive" },
  { id: ANN, role: "practitioner", active: true, displayName: "Ann" },
  { id: GONE, role: "practitioner", active: false, displayName: "Gil" },
];
const appt = (o: Partial<OpenAppointment> & { id: string }): OpenAppointment => ({
  startsAt: "2031-02-01T10:00:00Z", practitionerId: ANN, createdByPractitionerId: null, performedBy: [], ...o,
});

describe("PD-P22-01: an open appointment left on a removed practitioner is listed for review", () => {
  it("a future appointment on an inactive practitioner is listed as reassignable, with a plain reason", () => {
    const out = classifyForCheck([appt({ id: "g1", practitionerId: GONE })], team, NOW);
    expect(out.map((i) => [i.id, i.phase])).toEqual([["g1", "upcoming"]]);
    expect(out[0].reasons).toEqual(["inactive_practitioner"]);
    expect(CHECK_REASON_TEXT.inactive_practitioner).toBe("The recorded practitioner is no longer on the team.");
  });
  it("a practitioner id that is not in the studio at all is treated the same way", () => {
    expect(classifyForCheck([appt({ id: "g2", practitionerId: "p-unknown" })], team, NOW)[0].reasons).toEqual(["inactive_practitioner"]);
  });
  it("an appointment on an active practitioner is still not listed", () => {
    expect(classifyForCheck([appt({ id: "a1" })], team, NOW)).toEqual([]);
  });
});

describe("upcomingForRemoval: what an owner must resolve before removing someone", () => {
  const rows = [
    appt({ id: "later", startsAt: "2031-03-01T10:00:00Z" }),
    appt({ id: "soon", startsAt: "2031-01-02T10:00:00Z" }),
    appt({ id: "charted", startsAt: "2031-01-05T10:00:00Z", linkedSessionCount: 1, treatmentStartedAt: "2030-12-31T09:00:00Z" }),
    appt({ id: "past", startsAt: "2030-12-30T10:00:00Z" }),
    appt({ id: "other", practitionerId: OWNER }),
  ];
  it("lists only that practitioner's appointments that have not started, earliest first", () => {
    expect(upcomingForRemoval(rows, ANN, NOW).map((i) => i.id)).toEqual(["soon", "charted", "later"]);
  });
  it("an appointment with treatment recorded is marked so, because it is not reassigned from the review list", () => {
    const out = upcomingForRemoval(rows, ANN, NOW);
    expect(out.find((i) => i.id === "charted")).toMatchObject({ phase: "treatment_recorded", treatmentStartedAt: "2030-12-31T09:00:00Z" });
    expect(out.find((i) => i.id === "soon")?.phase).toBe("upcoming");
  });
  it("lists every upcoming appointment, even those the general review would not flag", () => {
    expect(classifyForCheck(rows, team, NOW).map((i) => i.id)).not.toContain("soon");
    expect(upcomingForRemoval(rows, ANN, NOW).map((i) => i.id)).toContain("soon");
  });
  it("past appointments are left alone: removal never touches history", () => {
    expect(upcomingForRemoval(rows, ANN, NOW).map((i) => i.id)).not.toContain("past");
  });
});
