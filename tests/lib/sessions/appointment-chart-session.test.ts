import { describe, expect, it } from "vitest";
import { pickChartSession } from "@/lib/sessions/appointment-chart-session";

// HON-48 (Codex P1 on #1976): after a handover, the covering practitioner must chart in THEIR OWN session. The
// original practitioner's session stays theirs (start_session never reuses another author's session), so the
// appointment's "Chart" link must point at the CURRENT assignee's session, or at a new one, never at the
// earlier author's.

const pat = "pat";
const quinn = "quinn";
const s = (id: string, practitionerId: string, startedAt: string) => ({ id, practitionerId, startedAt });

describe("pickChartSession", () => {
  it("before a handover, the assignee's own session", () => {
    expect(pickChartSession([s("a", pat, "2031-01-01T10:00:00Z")], pat, "confirmed")?.id).toBe("a");
  });

  it("after a handover with the original practitioner's chart open: none, so the covering practitioner starts their own", () => {
    expect(pickChartSession([s("a", pat, "2031-01-01T10:00:00Z")], quinn, "confirmed")).toBeNull();
  });

  it("once the covering practitioner charts, their session, even though the earlier one is older or newer", () => {
    const rows = [s("a", pat, "2031-01-01T10:05:00Z"), s("b", quinn, "2031-01-01T10:01:00Z")];
    expect(pickChartSession(rows, quinn, "confirmed")?.id).toBe("b");
  });

  it("the assignee's NEWEST session when they have several", () => {
    const rows = [s("old", quinn, "2031-01-01T10:00:00Z"), s("new", quinn, "2031-01-01T11:00:00Z")];
    expect(pickChartSession(rows, quinn, "confirmed")?.id).toBe("new");
  });

  it("an unassigned appointment: the newest session (anyone may chart it)", () => {
    const rows = [s("a", pat, "2031-01-01T10:00:00Z"), s("b", quinn, "2031-01-01T11:00:00Z")];
    expect(pickChartSession(rows, null, "confirmed")?.id).toBe("b");
  });

  it("a completed visit whose assignee never charted still shows its chart (billing must find it)", () => {
    expect(pickChartSession([s("a", pat, "2031-01-01T10:00:00Z")], quinn, "completed")?.id).toBe("a");
  });

  it("no sessions: none", () => {
    expect(pickChartSession([], pat, "confirmed")).toBeNull();
  });
});
