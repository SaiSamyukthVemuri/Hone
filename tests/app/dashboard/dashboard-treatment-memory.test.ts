import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compactSummary } from "@/lib/dashboard/today-treatment-summary";
import type { AppointmentPrepMemory } from "@/lib/sessions/appointment-prep-memory";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const MEMORY_UI = read("app/(app)/dashboard/dashboard-treatment-memory.tsx");
const codeOnly = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const MEMORY_UI_CODE = codeOnly(MEMORY_UI);
const DASH = read("app/(app)/dashboard/page.tsx");
const CARD = read("components/appointment-prep-memory-card.tsx");
const MODEL = read("lib/sessions/appointment-prep-memory.ts");

function memory(over: Partial<AppointmentPrepMemory> = {}): AppointmentPrepMemory {
  return {
    sessionId: "s-1",
    startedAt: "2026-01-10T10:00:00Z",
    modality: "electrolysis",
    areaHeadline: "Chin",
    totalMinutes: 30,
    totalHairs: 120,
    areas: [],
    notes: {
      general: [],
      forNextVisit: null,
      cautions: [],
      additional: [],
      responses: [],
      hasAny: false,
    },
    blocklessNote: null,
    supersededByEmptySession: false,
    ...over,
  };
}

describe("compact summary — missing history is absent, never a fake zero", () => {
  it("names the visit: date, modality, areas, minutes", () => {
    const s = compactSummary(memory());
    expect(s).toMatch(/2026/);
    expect(s).toContain("electrolysis");
    expect(s).toContain("Chin");
    expect(s).toContain("30 min");
  });

  it("omits minutes entirely when they were never recorded", () => {
    const s = compactSummary(memory({ totalMinutes: null }));
    expect(s).not.toMatch(/min/);
    expect(s).not.toMatch(/\b0\b/);
  });

  it("DISTINGUISHES a recorded zero from an absent value", () => {
    expect(compactSummary(memory({ totalMinutes: 0 }))).toContain("0 min");
    expect(compactSummary(memory({ totalMinutes: null }))).not.toContain("min");
  });

  it("omits an unrecorded area headline rather than inventing one", () => {
    const s = compactSummary(memory({ areaHeadline: null }));
    expect(s).not.toContain("Chin");
    expect(s).not.toMatch(/undefined|null|Not recorded/);
  });

  it("survives an unparseable date truthfully", () => {
    expect(compactSummary(memory({ startedAt: "not-a-date" }))).toContain(
      "Date not recorded",
    );
  });

  it("never emits empty separators when several fields are absent", () => {
    const s = compactSummary(
      memory({ areaHeadline: null, totalMinutes: null, modality: "" }),
    );
    expect(s).not.toMatch(/·\s*·/);
    expect(s.trim()).not.toMatch(/·\s*$/);
  });
});

describe("the disclosure is accessible and calm by default", () => {
  it("is a real button carrying aria-expanded and aria-controls", () => {
    expect(MEMORY_UI).toMatch(/type="button"/);
    expect(MEMORY_UI).toMatch(/aria-expanded=\{open\}/);
    expect(MEMORY_UI).toMatch(/aria-controls=\{regionId\}/);
    expect(MEMORY_UI).toMatch(/id=\{regionId\}/);
  });

  it("starts OPEN (practitioner feedback, 26 Nov): the last visit's details are on the card with no click; the button only hides", () => {
    expect(MEMORY_UI).toMatch(/const \[open, setOpen\] = useState\(true\)/);
    expect(MEMORY_UI).toMatch(/\{open && \(/);
  });

  it("the toggle names the client, so repeated rows are distinguishable", () => {
    expect(MEMORY_UI).toContain('aria-label={`Last visit details for ${clientName}`}');
  });

  it("the collapsed region is hidden from the accessibility tree, not just visually", () => {
    expect(MEMORY_UI).toMatch(/hidden=\{!open\}/);
  });
});

describe("expanding reuses the #517 card — it does not reimplement it", () => {
  it("mounts AppointmentPrepMemoryCard, embedded", () => {
    expect(MEMORY_UI).toMatch(
      /import \{ AppointmentPrepMemoryCard \} from "@\/components\/appointment-prep-memory-card"/,
    );
    expect(MEMORY_UI).toMatch(
      /<AppointmentPrepMemoryCard\s+clientId=\{clientId\}\s+memory=\{result\.memory\}\s+embedded\s+showFullChartLink=\{false\}\s*\/>/,
    );
  });

  it("declares no treatment model of its own", () => {
    expect(MEMORY_UI).not.toMatch(/function build[A-Z]/);
    expect(MEMORY_UI).not.toMatch(/\.from\(|supabase/);
    expect(MEMORY_UI).not.toMatch(/interface .*Memory|type AppointmentPrepMemory =/);
  });

  it("the embedded variant lowers the heading rank instead of forking the card", () => {
    expect(CARD).toMatch(/embedded \? \(\s*<h4/);
    expect(CARD).toMatch(/<h2 className="text-sm font-medium uppercase tracking-wider text-neutral-500">/);
    expect(CARD).toMatch(/embedded\s*\?\s*"flex flex-col gap-4"/);
  });
});

describe("every #517 field family is reachable from Today", () => {
  it.each([
    ["treatment areas", /data-testid="prep-areas"/, /areaHeadline/],
    ["per-area labels + laterality", /data-testid="prep-area-label"/, /areaParts/],
    ["modality", /memory\.modality/, /modality: string/],
    ["machine settings", /data-testid="prep-setup-area"/, /energyLevel/],
    ["probe and lot", /probeLine/, /"probeLine"/],
    ["observations / outcomes", /data-testid="prep-outcome-area"/, /outcomeRecorded/],
    ["skin response + tolerance", /responseLine/, /"toleranceLine"/],
    ["additional notes", /notes\.additional/, /additional: AreaNarrativeItem\[\]/],
    ["complete session notes", /notes\.general/, /general: NarrativeItem\[\]/],
    ["caution", /notes\.cautions/, /cautions: AreaNarrativeItem\[\]/],
    ["next-visit note", /notes\.forNextVisit/, /forNextVisit: NarrativeItem \| null/],
  ])("%s is rendered by the card and modelled", (_family, inCard, inModel) => {
    expect(CARD, `card must render ${_family}`).toMatch(inCard);
    expect(MODEL, `model must carry ${_family}`).toMatch(inModel);
  });

  it("the card also states when a family was NOT recorded", () => {
    expect(CARD).toMatch(/setupRecorded/);
    expect(CARD).toMatch(/outcomeRecorded/);
    expect(CARD).toMatch(/data-testid="prep-notes-empty"/);
    expect(CARD).toMatch(/data-testid="prep-no-blocks"/);
    expect(MODEL).toMatch(/blocklessNote/);
  });
});

describe("D1: the disclosure never navigates away from the Dashboard", () => {
  function rowBodyLink(): string {
    const opening = /<(\w*Link)\n\s+href=\{`\/calendar\/\$\{appt\.id\}`\}/.exec(
      DASH,
    );
    expect(opening, "the row-body calendar link must exist").not.toBeNull();
    const open = opening!.index;
    const closeTag = `</${opening![1]}>`;
    const close = DASH.indexOf(closeTag, open);
    expect(close).toBeGreaterThan(open);
    return DASH.slice(open, close + closeTag.length);
  }

  function rowBodyLinkChildren(): string {
    const span = rowBodyLink();
    const endOfOpenTag = span.indexOf(">\n");
    expect(endOfOpenTag, "the opening tag must terminate").toBeGreaterThan(-1);
    return span.slice(endOfOpenTag + 1);
  }

  it("the row body still opens the appointment — nothing was removed", () => {
    expect(rowBodyLink()).toMatch(/href=\{`\/calendar\/\$\{appt\.id\}`\}/);
  });

  it("the disclosure is OUTSIDE that link, so a click cannot bubble into it", () => {
    const link = rowBodyLink();
    expect(
      link,
      "DashboardTreatmentMemory must not be a descendant of the row-body link",
    ).not.toContain("<DashboardTreatmentMemory");
    expect(link).toContain("Open appointment for {clientLabel}");
    expect(DASH).toContain("<DashboardTreatmentMemory");
    expect(DASH.indexOf("<DashboardTreatmentMemory")).toBeGreaterThan(
      DASH.indexOf(rowBodyLink()) + rowBodyLink().length - 1,
    );
  });

  it("NO interactive element is left inside the row-body link", () => {
    const children = rowBodyLinkChildren();
    expect(children).toContain("Open appointment for {clientLabel}");
    expect(children, "no nested link").not.toMatch(/<(?:\w*Link|a)\b/);
    expect(children, "no nested button").not.toMatch(/<button\b/);
    expect(children, "no click handler inside the link body").not.toMatch(
      /onClick/,
    );

    for (const component of [
      "DashboardTreatmentMemory", // owns the disclosure <button>
      "AppointmentCheckoutCell", // owns the checkout control
      "PilotFeedbackPrompt", // mailto anchors
      "DashboardTodoList", // rows of links
      "NeedsAttentionSection", // grouped rows of links
    ]) {
      expect(
        children,
        `<${component}> renders a control and must not sit inside the row link`,
      ).not.toContain(`<${component}`);
    }
  });

  it("the toggle does not fake a fix with stopPropagation", () => {
    expect(MEMORY_UI_CODE).not.toMatch(/stopPropagation|preventDefault/);
  });

  it("the EMBEDDED card carries no full-chart navigation CTA", () => {
    expect(MEMORY_UI).toMatch(/showFullChartLink=\{false\}/);
    const cta = [...CARD.matchAll(/Open full chart/g)];
    expect(cta.length, "the card has exactly two full-chart affordances").toBe(2);
    for (const m of cta) {
      const preceding = CARD.slice(Math.max(0, m.index! - 400), m.index!);
      expect(
        preceding,
        "every full-chart link must be gated on showFullChartLink",
      ).toMatch(/\{showFullChartLink && \(/);
    }
  });

  it("the STANDALONE appointment-prep surface KEEPS its full-chart link", () => {
    expect(CARD).toMatch(/showFullChartLink = true/);
    const apptPage = read("app/(app)/calendar/[id]/page.tsx");
    expect(apptPage).toMatch(/<AppointmentPrepMemoryCard/);
    expect(apptPage).not.toMatch(/showFullChartLink/);
  });

  it("the capability is EXPLICIT, not inferred from the layout flag", () => {
    expect(CARD).toMatch(/showFullChartLink\?: boolean/);
    expect(CARD).not.toMatch(/showFullChartLink\s*=\s*!embedded/);
  });

  it("the clinical card was NOT forked to achieve any of this", () => {
    expect(DASH).not.toMatch(/DashboardPrepMemoryCard|PrepMemoryCardEmbedded/);
    expect(MEMORY_UI).toMatch(
      /import \{ AppointmentPrepMemoryCard \} from "@\/components\/appointment-prep-memory-card"/,
    );
    expect(
      existsSync(join(process.cwd(), "components/appointment-prep-memory-card.tsx")),
    ).toBe(true);
  });
});

describe("the Today row wires it correctly", () => {
  it("renders the memory only for a client who HAS history", () => {
    expect(DASH).not.toMatch(/\{workflow\?\.hasHistory && \(/);
    expect(DASH).toMatch(
      /\{\(prepSummary\.hasTreatment \|\| prepSummary\.unavailable\) && \(/,
    );
    expect(DASH).toMatch(/<DashboardTreatmentMemory/);
  });

  it("passes the memory keyed by APPOINTMENT, not by client", () => {
    expect(DASH).toMatch(/prepSummaryByAppointment\.get\(appt\.id\)/);
    expect(DASH).toMatch(/prepSummary=\{/);
  });

  it("builds one request per appointment, carrying that appointment's bounds", () => {
    expect(DASH).toMatch(/before: a\.starts_at/);
    expect(DASH).toMatch(/excludeAppointmentId: a\.id/);
    expect(DASH).toMatch(/requestKey: a\.id/);
  });

  it("looks the load up by APPOINTMENT id, never by client id", () => {
    expect(DASH).toMatch(/prepLoads\.get\(appt\.id\)/);
    expect(DASH, "a client-keyed lookup would collide").not.toMatch(
      /prepLoads\.get\(appt\.client_id\)/,
    );
  });

  it("loads the whole day in ONE batched call — no loop, no per-row await", () => {
    expect(
      (DASH.match(/loadLastChartedTreatmentsForClients\(/g) ?? []).length,
      "exactly one batched call",
    ).toBe(1);
    expect(DASH).not.toMatch(/loadLastChartedTreatmentForClient\b/);
    const fold = DASH.slice(
      DASH.indexOf("const prepSummaryByAppointment"),
      DASH.indexOf("const todayWorkflowInputs"),
    );
    expect(fold.length).toBeGreaterThan(0);
    expect(fold, "no await inside the per-appointment fold").not.toMatch(/\bawait\b/);
    expect(fold, "no query inside the per-appointment fold").not.toMatch(/supabase|\.from\(/);
  });

  it("uses the SHARED mapper rather than a second hand-written input", () => {
    expect(DASH).toMatch(/prepMemoryInputFromTreatment\(load\.treatment\)/);
    expect(read("app/(app)/calendar/[id]/page.tsx")).toMatch(
      /prepMemoryInputFromTreatment\(selected\)/,
    );
  });

  it("a failed or truncated read renders as 'could not load', never as 'new client'", () => {
    expect(MEMORY_UI).toMatch(/data-testid="dashboard-memory-unavailable"/);
    expect(MEMORY_UI).toMatch(/Previous treatment could not be loaded/);
    expect(MEMORY_UI.indexOf("if (summary.unavailable)")).toBeLessThan(
      MEMORY_UI.indexOf("if (!summary.hasTreatment) return null"),
    );
    expect(MEMORY_UI).toMatch(/result\.status === "loaded"/);
    expect(MEMORY_UI).toMatch(/result\.status === "none"/);
  });

  it("renders the immediate plan once on the roster, outside the historical treatment", () => {
    const row = DASH.slice(DASH.indexOf("function AppointmentRow("), DASH.indexOf("function AppointmentStatusPill("));
    expect(readFileSync("app/(app)/dashboard/visit-actions.tsx", "utf8").match(/data-testid="dashboard-prep-remember"/g)).toHaveLength(1);
    expect(row).toContain("{prepSummary.remember && <NextSessionReminder note={prepSummary.remember} />}");
    expect(row).not.toContain("{workflow.remember}");
    expect(MEMORY_UI_CODE).not.toMatch(/For next visit/);
  });

  it("writes nothing and touches no appointment mutation surface", () => {
    for (const src of [MEMORY_UI, read("lib/sessions/last-treatment-loader.ts")]) {
      expect(src).not.toMatch(/\.insert\(|\.update\(|\.delete\(|\.upsert\(/);
      expect(src).not.toMatch(/createAdminClient/);
    }
  });
});
