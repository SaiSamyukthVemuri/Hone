import { COMPOSED_DASHBOARD } from "./helpers/composed-dashboard";
import { describe, expect, it } from "vitest";
import {
  buildClientsNeedingAttention,
  type AttentionBlockInput,
  type AttentionSessionInput,
} from "@/lib/dashboard/clients-needing-attention";
const PAGE = COMPOSED_DASHBOARD;
function session(
  id: string,
  clientId: string,
  startedAt: string,
  note: string | null = null,
): AttentionSessionInput {
  return {
    id,
    client_id: clientId,
    client_name: `Client ${clientId}`,
    started_at: startedAt,
    next_session_note: note,
  };
}
function block(
  sessionId: string,
  over: Partial<AttentionBlockInput> = {},
): AttentionBlockInput {
  return {
    session_id: sessionId,
    caution_for_next_session: false,
    caution_note: null,
    reaction_type: null,
    tolerance_rating: null,
    ...over,
  };
}
describe("buildClientsNeedingAttention", () => {
  it("watch note includes a client; a plan alone does NOT; overlap counts ONCE", () => {
    const out = buildClientsNeedingAttention(
      [
        session("s1", "watchy", "2026-06-10T10:00:00Z"),
        session("s2", "planny", "2026-06-09T10:00:00Z", "Plan text."),
        session("s3", "both", "2026-06-08T10:00:00Z", "Plan too."),
      ],
      [
        block("s1", { caution_for_next_session: true, caution_note: "go easy" }),
        block("s3", { caution_note: "watch this" }),
      ],
    );
    expect(out.totalClients).toBe(2);
    expect(out.clients.map((c) => c.clientId)).not.toContain("planny");
    const both = out.clients.find((c) => c.clientId === "both")!;
    expect(both.hasWatch).toBe(true);
    expect(both.hasPlan).toBe(true);
    expect(out.clients.filter((c) => c.clientId === "both")).toHaveLength(1);
  });
  it("clients with no watch/plan/notable reaction are excluded", () => {
    const out = buildClientsNeedingAttention(
      [session("s1", "quiet", "2026-06-10T10:00:00Z")],
      [block("s1", { reaction_type: "none", tolerance_rating: 5 })],
    );
    expect(out.totalClients).toBe(0);
  });
  it("notable reaction on the most recent charted session includes the client", () => {
    const out = buildClientsNeedingAttention(
      [
        session("new", "c1", "2026-06-10T10:00:00Z"),
        session("old", "c1", "2026-06-01T10:00:00Z"),
      ],
      [
        block("new", { reaction_type: "swelling" }),
        block("old", { caution_note: null, reaction_type: "irritation" }),
      ],
    );
    expect(out.totalClients).toBe(1);
    expect(out.clients[0].notableReactionLabel).toBe("Swelling");
  });
  it("an old notable reaction superseded by a calm newer charted session does not flag", () => {
    const out = buildClientsNeedingAttention(
      [
        session("new", "c1", "2026-06-10T10:00:00Z"),
        session("old", "c1", "2026-06-01T10:00:00Z"),
      ],
      [
        block("new", { reaction_type: "mild_redness" }),
        block("old", { reaction_type: "swelling" }),
      ],
    );
    expect(out.totalClients).toBe(0);
  });
  it("newest WATCH source wins per client (PR #203 rule)", () => {
    const freshWatch = buildClientsNeedingAttention(
      [
        session("new", "c1", "2026-06-10T10:00:00Z"),
        session("old", "c1", "2026-06-01T10:00:00Z"),
      ],
      [
        block("new", { caution_note: "Newest caution." }),
        block("old", { caution_note: "Stale caution." }),
      ],
    );
    const c = freshWatch.clients[0];
    expect(c.hasWatch).toBe(true);
    expect(c.previewLine).toBe("Newest caution.");
  });
  it("a plan-only newer session does NOT suppress an older watch note", () => {
    const out = buildClientsNeedingAttention(
      [
        session("new", "c1", "2026-06-10T10:00:00Z", "Plan for next visit."),
        session("old", "c1", "2026-06-01T10:00:00Z"),
      ],
      [block("old", { caution_note: "Go gentler on the chin." })],
    );
    expect(out.totalClients).toBe(1);
    const c = out.clients[0];
    expect(c.hasWatch).toBe(true);
    expect(c.previewLine).toBe("Go gentler on the chin.");
    expect(c.hasPlan).toBe(true);
    expect(JSON.stringify(out)).not.toContain("Plan for next visit.");
  });
  it("a newer CAUTION still supersedes an older one, and plans do not interfere", () => {
    const out = buildClientsNeedingAttention(
      [
        session("new", "c1", "2026-06-10T10:00:00Z", "A plan."),
        session("mid", "c1", "2026-06-05T10:00:00Z"),
        session("old", "c1", "2026-06-01T10:00:00Z"),
      ],
      [
        block("mid", { caution_note: "Middle caution." }),
        block("old", { caution_note: "Oldest caution." }),
      ],
    );
    expect(out.clients[0].previewLine).toBe("Middle caution.");
  });
  it("sorting: watch first, then date desc; a plan-only client never consumes the cap", () => {
    const out = buildClientsNeedingAttention(
      [
        session("p1", "planA", "2026-06-12T10:00:00Z", "p"), // newest of all
        session("w1", "watchA", "2026-06-01T10:00:00Z"), // oldest of all
        session("r1", "reactB", "2026-06-11T10:00:00Z"),
        session("r2", "reactC", "2026-06-10T10:00:00Z"),
      ],
      [
        block("w1", { caution_note: "w" }),
        block("r1", { reaction_type: "swelling" }),
        block("r2", { reaction_type: "irritation" }),
      ],
      { limit: 2 },
    );
    expect(out.clients.map((c) => c.clientId)).toEqual(["watchA", "reactB"]);
    expect(out.totalClients).toBe(3);
    expect(out.totalClients).not.toBe(4);
  });
  it("latest tolerance is surfaced only alongside another reason", () => {
    const out = buildClientsNeedingAttention(
      [session("s1", "c1", "2026-06-10T10:00:00Z")],
      [block("s1", { caution_note: "watch", tolerance_rating: 2 })],
    );
    expect(out.clients[0].latestToleranceRating).toBe(2);
    const lowOnly = buildClientsNeedingAttention(
      [session("s1", "c1", "2026-06-10T10:00:00Z")],
      [block("s1", { tolerance_rating: 1 })],
    );
    expect(lowOnly.totalClients).toBe(0);
  });
});
describe("placement + UI", () => {
  it("the dashboard panel omits clinical watch reminders", () => {
    expect(PAGE).not.toContain("getClientsNeedingAttention(");
    expect(PAGE).toMatch(/<NeedsAttentionPanel\s+needs=\{v\.shown\}/);
  });
});
