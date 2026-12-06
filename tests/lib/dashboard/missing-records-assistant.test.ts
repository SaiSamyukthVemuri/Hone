import { COMPOSED_DASHBOARD } from "../../app/dashboard/helpers/composed-dashboard";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildMissingRecordsAssistant,
  type IncompleteIntake,
  type MissingRecordsInput,
  type RecordedSession,
  type UnchartedAppointment,
} from "@/lib/dashboard/missing-records-assistant";

function appt(over: Partial<UnchartedAppointment> = {}): UnchartedAppointment {
  return {
    appointmentId: "ap1",
    clientId: "c1",
    clientName: "Maya R.",
    startedAt: "2026-06-10T15:00:00.000Z",
    ...over,
  };
}

function session(over: Partial<RecordedSession> = {}): RecordedSession {
  return {
    sessionId: "s1",
    clientId: "c1",
    clientName: "Maya R.",
    startedAt: "2026-06-10T15:00:00.000Z",
    hasTreatmentArea: true,
    aftercareMarked: true,
    probeLotMissing: false,
    ...over,
  };
}

function intake(over: Partial<IncompleteIntake> = {}): IncompleteIntake {
  return { clientId: "c1", clientName: "Maya R.", ...over };
}

function build(over: Partial<MissingRecordsInput> = {}) {
  return buildMissingRecordsAssistant({
    unchartedAppointments: [],
    sessions: [],
    incompleteIntakes: [],
    ...over,
  });
}

describe("buildMissingRecordsAssistant item types", () => {
  it("flags a completed appointment with no charted session", () => {
    const item = build({ unchartedAppointments: [appt()] }).items[0];
    expect(item.type).toBe("charting");
    expect(item.priority).toBe(1);
    expect(item.chip).toBe("Charting needed");
    expect(item.actionLabel).toBe("Chart appointment");
    expect(item.href).toBe("/clients/c1/sessions/new?appointment_id=ap1");
  });

  it("flags aftercare/risks not marked on a recorded session with a treatment area", () => {
    const item = build({
      sessions: [session({ aftercareMarked: false })],
    }).items[0];
    expect(item.type).toBe("aftercare");
    expect(item.priority).toBe(2);
    expect(item.chip).toBe("Aftercare not marked");
    expect(item.href).toBe("/clients/c1/sessions/s1");
  });

  it("does NOT flag aftercare when the session has no recorded treatment area", () => {
    const a = build({
      sessions: [session({ aftercareMarked: false, hasTreatmentArea: false })],
    });
    expect(a.hasItems).toBe(false);
  });

  it("flags a probe lot missing from a recorded treatment area", () => {
    const item = build({
      sessions: [session({ probeLotMissing: true })],
    }).items[0];
    expect(item.type).toBe("probe_lot");
    expect(item.priority).toBe(3);
    expect(item.chip).toBe("Probe lot missing");
    expect(item.href).toBe("/clients/c1/sessions/s1");
  });

  it("flags an incomplete (in-progress) intake", () => {
    const item = build({ incompleteIntakes: [intake()] }).items[0];
    expect(item.type).toBe("intake");
    expect(item.priority).toBe(4);
    expect(item.chip).toBe("Intake incomplete");
    expect(item.href).toBe("/clients/c1");
  });

  it("P2 a plan for the next visit cannot even reach this builder", () => {
    const built = buildMissingRecordsAssistant({
      unchartedAppointments: [],
      sessions: [session({})],
      incompleteIntakes: [],
    });
    expect(built.items).toHaveLength(0);
    expect(built.totalFound).toBe(0);

    const shape = session({}) as Record<string, unknown>;
    expect(Object.keys(shape)).not.toContain("nextVisitNote");
    expect(Object.keys(shape)).not.toContain("hasUpcomingAppointment");
  });
});

describe("priority order, dedup, and cap", () => {
  it("orders items by priority", () => {
    const a = build({
      unchartedAppointments: [appt({ appointmentId: "ap1", clientId: "c1" })],
      sessions: [
        session({ sessionId: "s2", clientId: "c2", aftercareMarked: false }),
        session({ sessionId: "s3", clientId: "c3" }),
      ],
      incompleteIntakes: [intake({ clientId: "c4" })],
    });
    expect(a.items.map((i) => i.type)).toEqual([
      "charting", // 1
      "aftercare", // 2
      "intake", // 4
    ]);
  });

  it("dedupes to one item per (client, type), keeping the most recent", () => {
    const a = build({
      sessions: [
        session({
          sessionId: "old",
          aftercareMarked: false,
          startedAt: "2026-06-01T00:00:00.000Z",
        }),
        session({
          sessionId: "new",
          aftercareMarked: false,
          startedAt: "2026-06-12T00:00:00.000Z",
        }),
      ],
    });
    const aftercare = a.items.filter((i) => i.type === "aftercare");
    expect(aftercare).toHaveLength(1);
    expect(aftercare[0].id).toBe("aftercare:new");
  });

  it("caps the displayed items and reports the total found", () => {
    const sessions = Array.from({ length: 10 }, (_, n) =>
      session({ sessionId: `s${n}`, clientId: `c${n}`, aftercareMarked: false }),
    );
    const a = build({ sessions, limit: 6 });
    expect(a.items).toHaveLength(6);
    expect(a.totalFound).toBe(10);
  });

  it("an empty input yields the calm empty state", () => {
    const a = build();
    expect(a.hasItems).toBe(false);
    expect(a.items).toEqual([]);
    expect(a.totalFound).toBe(0);
  });
});

describe("safe routes and wording", () => {
  it("every item links to an existing, safe, studio-scoped /clients route", () => {
    const a = build({
      unchartedAppointments: [appt()],
      sessions: [
        session({
          sessionId: "s2",
          clientId: "c2",
          aftercareMarked: false,
          probeLotMissing: true,
        }),
        session({
          sessionId: "s3",
          clientId: "c3",
        }),
      ],
      incompleteIntakes: [intake({ clientId: "c4" })],
    });
    const safe =
      /^\/clients\/[\w-]+(\/sessions\/[\w-]+|\/sessions\/new\?appointment_id=[\w-]+)?$/;
    for (const item of a.items) {
      expect(item.href).toMatch(safe);
      expect(item.href).not.toMatch(/https?:|token|stripe|exposure/i);
    }
  });

  it("uses recorded-history wording, never clinical advice", () => {
    const a = build({
      unchartedAppointments: [appt()],
      sessions: [
        session({ sessionId: "s2", clientId: "c2", aftercareMarked: false, probeLotMissing: true }),
        session({ sessionId: "s3", clientId: "c3" }),
      ],
      incompleteIntakes: [intake({ clientId: "c4" })],
    });
    const text = a.items.map((i) => `${i.reason} ${i.chip}`).join(" ");
    expect(text).not.toMatch(
      /recommend|\bsafe\b|\bunsafe\b|caused|diagnos|should treat|compliance score|\bperformance\b|monitor/i,
    );
  });
});

describe("safety: source pins (helper + loader file)", () => {
  const SRC = readFileSync(
    join(process.cwd(), "lib/dashboard/missing-records-assistant.ts"),
    "utf8",
  );
  const executable = SRC.split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");

  it("adds no AI / model / provider integration", () => {
    expect(SRC).not.toMatch(/anthropic|openai|gemini|@ai-sdk|\bllm\b/i);
    expect(executable).not.toMatch(/fetch\(/);
  });

  it("writes nothing (no insert/update/delete/rpc-mutation/send/charge)", () => {
    expect(executable).not.toMatch(/\.insert\(|\.update\(|\.delete\(|\.upsert\(/);
    expect(executable).not.toMatch(/sendEmail|sendSms|createPaymentIntent|capture|refund/i);
  });

  it("reads no sensitive surface in executable lines (exposure / payment / token / audit)", () => {
    expect(executable).not.toMatch(/exposure|stripe|payment|charge|token|audit/i);
  });

  it("only queries studio-scoped, RLS-backed tables (every .from is studio-filtered)", () => {
    const fromTables = [...executable.matchAll(/\.from\("([^"]+)"\)/g)].map(
      (m) => m[1],
    );
    expect(fromTables.length).toBeGreaterThan(0);
    const allowed = new Set([
      "sessions",
      "session_blocks",
      "appointments",
      "client_intake_forms",
    ]);
    for (const t of fromTables) expect(allowed.has(t)).toBe(true);
    const fromCount = fromTables.length;
    const studioFilterCount = [
      ...executable.matchAll(/\.eq\("studio_id", studioId\)/g),
    ].length;
    expect(studioFilterCount).toBe(fromCount);
    expect(executable).not.toMatch(/service.?role|admin/i);
  });
});

describe("dashboard wiring (source pins)", () => {
  const PAGE = COMPOSED_DASHBOARD;
  const LIST = readFileSync(
    join(process.cwd(), "app/(app)/dashboard/todo-list.tsx"),
    "utf8",
  );
  const MODEL = readFileSync(
    join(process.cwd(), "lib/dashboard/todo-model.ts"),
    "utf8",
  );

  it("the dashboard loads the assistant and feeds it to the ONE To-do model", () => {
    expect(PAGE).toMatch(/getMissingRecordsAssistant\(/);
    expect(PAGE).toMatch(/assistant: followUpAssistant/);
    expect(PAGE).toMatch(/<NeedsAttentionPanel\s+needs=\{v\.shown\}/);
    expect(PAGE).not.toMatch(/FollowUpAssistantCard/);
  });

  it("every assistant gap type still reaches the unified list", () => {
    for (const t of ["charting", "aftercare", "probe_lot", "intake"]) {
      expect(MODEL, `${t} is not mapped into the To-do model`).toMatch(
        new RegExp(`${t}:`),
      );
    }
  });

  it("the unified list stays link-only for ACTIONS (no form, no server action, no fetch)", () => {
    expect(LIST).not.toMatch(/<form|action=|fetch\(/);
    const rowAction = LIST.slice(LIST.indexOf("{item.action.label}") - 800, LIST.indexOf("{item.action.label}"));
    expect(rowAction).toMatch(/<PendingLink\b/);
    const buttons = LIST.match(/<button/g) ?? [];
    expect(buttons).toHaveLength(1);
    expect(LIST).toMatch(/data-testid="todo-disclosure-toggle"/);
  });
});

describe("unfinished visits (past, confirmed, charted)", () => {
  const unfinished = (over: Record<string, unknown> = {}) => ({
    appointmentId: "ap9",
    sessionId: "s9",
    clientId: "c9",
    clientName: "Rae T.",
    startedAt: "2026-06-12T15:00:00.000Z",
    ...over,
  });

  it("produces one 'Finish visit' item pointing at the session page", () => {
    const out = build({ unfinishedAppointments: [unfinished()] });
    expect(out.items).toHaveLength(1);
    expect(out.items[0]).toMatchObject({
      id: "unfinished:ap9",
      type: "unfinished",
      priority: 1,
      clientId: "c9",
      actionLabel: "Finish visit",
      chip: "Not finished",
      href: "/clients/c9/sessions/s9",
      sessionId: "s9",
      appointmentId: "ap9",
    });
  });

  it("never links to a payment, charge or completion route (it is a pointer, not an action)", () => {
    const out = build({ unfinishedAppointments: [unfinished()] });
    expect(out.items[0].href).not.toMatch(/pay|charge|complete|api|send/i);
  });

  it("omitted input leaves every existing result exactly as it was", () => {
    expect(build({}).items).toEqual([]);
    expect(build({ unchartedAppointments: [appt()] }).items.map((i) => i.type)).toEqual(["charting"]);
  });

  it("sorts with the other priority-1 gap by recency, and does not displace the others", () => {
    const out = build({
      unchartedAppointments: [appt({ appointmentId: "old", startedAt: "2026-06-01T10:00:00.000Z", clientId: "c1" })],
      unfinishedAppointments: [unfinished({ startedAt: "2026-06-12T15:00:00.000Z" })],
      sessions: [session({ aftercareMarked: false })],
    });
    expect(out.items.map((i) => i.type)).toEqual(["unfinished", "charting", "aftercare"]);
  });
});
