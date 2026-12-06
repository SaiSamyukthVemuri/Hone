import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

const PAGE = read("app/(app)/clients/[id]/page.tsx");
const CARD = read("components/last-visit-card.tsx");

const CARD_CODE = CARD.replace(/\/\*[\s\S]*?\*\//g, "").replace(
  /\/\/.*$/gm,
  "",
);

const OVERVIEW = PAGE.slice(
  PAGE.indexOf('{activeTab === "overview"'),
  PAGE.indexOf('{activeTab === "messages"'),
);

describe("Overview Last visit card — placement + wiring", () => {
  it("renders <LastVisitCard> on the Overview tab", () => {
    expect(OVERVIEW).toMatch(/<LastVisitCard/);
    expect(PAGE).toMatch(
      /import \{ LastVisitCard \} from "@\/components\/last-visit-card"/,
    );
  });

  it("is placed near the top: after pinned notes / allergies / skin, before the admin cards", () => {
    const skin = OVERVIEW.indexOf(">\n              Skin");
    const card = OVERVIEW.indexOf("<LastVisitCard");
    const portal = OVERVIEW.indexOf("<PortalAccessCard");
    const consent = OVERVIEW.indexOf("<ConsentSignaturesCard");
    expect(skin).toBeGreaterThan(-1);
    expect(card).toBeGreaterThan(skin);
    expect(portal).toBe(-1);
    expect(consent).toBeGreaterThan(card);
  });

  it("preserves the existing Overview order (pinned < allergies < skin < info < pricing)", () => {
    const pinned = OVERVIEW.indexOf("{pinnedNotesCard}");
    const allergies = OVERVIEW.indexOf("Allergies");
    const skin = OVERVIEW.indexOf(">\n              Skin");
    const info = OVERVIEW.indexOf("Client info");
    expect(allergies).toBeGreaterThan(pinned);
    expect(skin).toBeGreaterThan(allergies);
    expect(info).toBeGreaterThan(skin);
    expect(OVERVIEW).not.toMatch(/>\s*Pricing\s*</);
  });

  it("uses clear retrospective language, not forward-looking prep language", () => {
    expect(CARD).toMatch(/>\s*Last charted treatment\s*</);
    expect(CARD).toMatch(/What we did last time/);
    expect(CARD).not.toMatch(/Remember today/);
    expect(CARD).not.toMatch(/For next visit/);
  });
});

describe("Overview Last visit card — reuses existing summary, no parallel logic", () => {
  it("is fed the shared buildLastSessionSummary output, not a new summary", () => {
    expect(CARD).toMatch(
      /from "@\/components\/last-session-summary"/,
    );
    expect(CARD).toMatch(/<AreaSummaries summary=\{summary\}/);
    expect(CARD).toMatch(/<FromLastVisitForToday summary=\{summary\} attached/);
    expect(CARD_CODE).not.toMatch(/buildLastSessionSummary\(/);
    expect(CARD_CODE).not.toMatch(/function build[A-Z]/);
  });

  it("page passes the SINGLE-last-session summary (accuracy), not a cross-history rollup", () => {
    expect(OVERVIEW).toMatch(/summary=\{lastTreatmentSummary\}/);
    const cardTag = OVERVIEW.slice(
      OVERVIEW.indexOf("<LastVisitCard"),
      OVERVIEW.indexOf("/>", OVERVIEW.indexOf("<LastVisitCard")),
    );
    expect(cardTag).not.toMatch(/preClientWatchPlan/);
    expect(cardTag).not.toMatch(/treatmentIntelligence/);
    expect(cardTag).not.toMatch(/beforeToday/);
  });
});

describe("Overview Last visit card — content", () => {
  it("shows date, modality, performer, duration, and aftercare status", () => {
    expect(CARD).toMatch(/<FormattedDateTime iso=\{startedAt\}/);
    expect(CARD).toMatch(/\{modality\}/);
    expect(CARD).toMatch(/performerName/);
    expect(CARD).toMatch(/totalMinutes/);
    expect(CARD).toMatch(/Aftercare explained/);
    expect(CARD).toMatch(/Aftercare not marked/);
  });

  it("links to the correct session detail route via Open session", () => {
    expect(CARD).toMatch(
      /href=\{`\/clients\/\$\{clientId\}\/sessions\/\$\{sessionId\}`\}/,
    );
    expect(CARD).toMatch(/Open session/);
  });

  it("page derives duration + aftercare from already-loaded last-session data (no new query)", () => {
    expect(PAGE).toMatch(/lastTreatmentTotalMinutes/);
    expect(PAGE).toMatch(/lastTreatmentBlocks\.reduce/);
    expect(PAGE).toMatch(/lastTreatmentAftercareAt/);
    const cardTag = OVERVIEW.slice(
      OVERVIEW.indexOf("<LastVisitCard"),
      OVERVIEW.indexOf("/>", OVERVIEW.indexOf("<LastVisitCard")),
    );
    expect(cardTag).not.toMatch(/await/);
    expect(cardTag).not.toMatch(/\.from\(/);
    expect(cardTag).not.toMatch(/supabase/);
  });
});

describe("Overview Last visit card — empty + legacy safety", () => {
  it("shows a clean empty state when there is no recorded session", () => {
    expect(CARD).toMatch(/No recorded visits yet\./);
    expect(CARD).toMatch(/sessionId && startedAt \?/);
  });

  it("renders without crashing for a legacy session with no area summary", () => {
    expect(CARD).toMatch(/summary && summary\.areas\.length > 0 \?/);
    expect(CARD).toMatch(/Open the session for full treatment details\./);
    expect(CARD).toMatch(/summary && hasFromLastVisitContent\(summary\)/);
  });

  it("stays clinical-first: no session price RENDERED on the Overview card", () => {
    expect(CARD_CODE).not.toMatch(/formatPrice/);
    expect(CARD_CODE).not.toMatch(/price_paid_cents/);
    expect(CARD_CODE).not.toMatch(/Session price/);
    expect(CARD_CODE).not.toMatch(/price/i);
  });
});

describe("BeforeToday remains a separate forward-looking prep card", () => {
  it("BeforeTodayCard still renders on the Overview tab", () => {
    expect(OVERVIEW).toMatch(/<BeforeTodayCard/);
  });

  it("the Sessions-tab 'Last treatment' card is untouched", () => {
    expect(PAGE).toMatch(/>Last treatment<\/h2>/);
    expect(PAGE).toMatch(/No charted treatments yet\./);
  });
});
