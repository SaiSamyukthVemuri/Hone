import { describe, expect, it } from "vitest";
import { firstVisitMatchFor } from "@/lib/clients/first-visit-match";

describe("firstVisitMatchFor", () => {
  it("shows a possible existing client until the address owner signs in", () => {
    expect(firstVisitMatchFor({ first_visit_isolated_at: "2026-12-15T00:00:00Z", first_visit_match_client_id: "c1" }))
      .toEqual({ clientId: "c1", linked: false });
  });
  it("shows the client the booking moved to once linked", () => {
    expect(firstVisitMatchFor({ first_visit_isolated_at: "x", first_visit_match_client_id: "c1", first_visit_linked_client_id: "c1" }))
      .toEqual({ clientId: "c1", linked: true });
  });
  it("shows nothing for an ordinary client or an unmatched first visit", () => {
    expect(firstVisitMatchFor({ first_visit_match_client_id: "c1" })).toBeNull();
    expect(firstVisitMatchFor({ first_visit_isolated_at: "x" })).toBeNull();
    expect(firstVisitMatchFor(null)).toBeNull();
  });
});
