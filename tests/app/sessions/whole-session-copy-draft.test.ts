import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const BASE = "app/(app)/clients/[id]/sessions/[sessionId]";
const PANEL = read(`${BASE}/CopyPreviousAreasPanel.tsx`);
const ACTIONS = read(`${BASE}/whole-session-copy-actions.ts`);
const PAGE = read(`${BASE}/page.tsx`);
const CARD = read("components/copy-draft-card.tsx");

describe("preview is EPHEMERAL — building/refreshing/removing/cancelling writes nothing", () => {
  it("build uses the READ-ONLY source action + the pure builder; source is not browser-chosen", () => {
    expect(PANEL).toMatch(/getWholeSessionCopySourceAction\(\{ clientId, sessionId \}\)/);
    expect(PANEL).toMatch(/buildCopyDrafts\(res\.source\)/);
    expect(PANEL).not.toMatch(/previousSessionId/);
    expect(PANEL).toMatch(/data-testid="copy-previous-preview"/);
    expect(PANEL).toMatch(/data-testid="copy-previous-refresh"/);
  });

  it("removeDraft + cancel are pure client-state changes (no server action)", () => {
    expect(PANEL).toMatch(/function removeDraft\([\s\S]{0,120}setDrafts\(\(d\) => d\.filter/);
    expect(PANEL).toMatch(/function cancel\(\)[\s\S]{0,220}setPhase\("idle"\)/);
    const removeAndCancel = PANEL.slice(
      PANEL.indexOf("function removeDraft"),
      PANEL.indexOf("function commit"),
    );
    expect(removeAndCancel).not.toMatch(/commitWholeSessionCopyAction/);
    expect(removeAndCancel).not.toMatch(/getWholeSessionCopySourceAction/);
  });

  it("there is exactly ONE commit call site — submitCommit() — sending the narrow input + server fingerprint", () => {
    expect((PANEL.match(/commitWholeSessionCopyAction\(/g) ?? []).length).toBe(1);
    expect(PANEL).toMatch(/async function submitCommit\(env: RetryEnvelope\)/);
    expect(PANEL).toMatch(/data-testid="copy-previous-commit"/);
    expect(PANEL).toMatch(/Add these areas to today's chart/);
    expect(PANEL).toMatch(/drafts: env\.drafts\.map\(draftToCopyInput\)/);
    expect(PANEL).toMatch(/sourceSessionId: env\.sourceSessionId,/);
    expect(PANEL).toMatch(/sourceFingerprint: env\.sourceFingerprint,/);
    expect((PANEL.match(/await submitCommit\(/g) ?? []).length).toBe(2);
  });

  it("there is exactly ONE source-read call site — loadSource() — shared by both routes", () => {
    expect((PANEL.match(/getWholeSessionCopySourceAction\(/g) ?? []).length).toBe(1);
    expect(PANEL).toMatch(/async function loadSource\(\)/);
    expect((PANEL.match(/await loadSource\(\)/g) ?? []).length).toBe(2);
    const fn = PANEL.slice(
      PANEL.indexOf("async function loadSource()"),
      PANEL.indexOf("async function submitCommit("),
    );
    expect(fn).not.toMatch(/commitWholeSessionCopyAction|submitCommit/);
  });

  it("renders EDITABLE cards (CopyDraftCard) with an in-state update handler — no writes", () => {
    expect(PANEL).toMatch(/<CopyDraftCard/);
    expect(PANEL).toMatch(/function updateDraft\(next: CopyAreaDraft\)[\s\S]{0,120}setDrafts\(\(d\) => d\.map/);
    const upd = PANEL.slice(PANEL.indexOf("function updateDraft"), PANEL.indexOf("function cancel"));
    expect(upd).not.toMatch(/commitWholeSessionCopyAction|getWholeSessionCopySourceAction/);
  });

  it("the editable card reuses SHARED widgets and never edits minutes", () => {
    expect(CARD).toMatch(/from "@\/components\/multi-area-editor"/);
    expect(CARD).toMatch(/from "@\/components\/probe-picker"/);
    expect(CARD).toMatch(/from "@\/lib\/sessions\/mode-sections"/);
    expect(CARD).toMatch(/from "@\/lib\/constants"/);
    expect(CARD).not.toMatch(/\.minutes\b/);
    expect(CARD).not.toMatch(/data-testid=[^>]*minute/i);
    expect(CARD).not.toMatch(/minutes_performed/);
    expect(CARD).not.toMatch(/whole-session-copy-actions|use server|\.rpc\(/);
  });

  it("displays the source visit date so the practitioner knows which visit is copied", () => {
    expect(PANEL).toMatch(/data-testid="copy-previous-source-date"/);
    expect(PANEL).toMatch(/setSourceStartedAt\(loaded\.sourceStartedAt\)/);
    expect(PANEL).toMatch(/data-testid="copy-previous-idle-source-date"/);
  });
});

describe("server actions — read-only descriptor source; service-role RPC is the only writer; safe errors", () => {
  it("getWholeSessionCopySourceAction performs NO writes and derives the source server-side", () => {
    const fn = ACTIONS.slice(
      ACTIONS.indexOf("export async function getWholeSessionCopySourceAction"),
      ACTIONS.indexOf("export type WholeSessionCopyCommitResult"),
    );
    expect(fn).toMatch(/whole_session_copy_source_descriptor/);
    expect(fn).not.toMatch(/\.insert\(/);
    expect(fn).not.toMatch(/\.update\(/);
    expect(fn).not.toMatch(/\.delete\(/);
    expect(fn).not.toMatch(/copy_session_setup/);
    expect(fn).toMatch(/assertSessionForClient\(studio\.id, input\.clientId, input\.sessionId\)/);
    expect(ACTIONS).not.toMatch(/previousSessionId/);
    expect((fn.match(/whole_session_copy_source_descriptor/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(fn).toMatch(/being updated. Please try again/i);
  });

  it("commitWholeSessionCopyAction validates canonically, then writes ONLY via the service-role RPC", () => {
    const fn = ACTIONS.slice(ACTIONS.indexOf("export async function commitWholeSessionCopyAction"));
    expect(fn).toMatch(/normalizeWholeSessionCopy\(input\.drafts\)/);
    expect(fn).toMatch(/createAdminClient\(\)/);
    expect(fn).toMatch(/\.rpc\("copy_session_setup"/);
    expect(fn).toMatch(/p_practitioner_id: practitioner\.id/);
    expect(fn).toMatch(/p_expected_source_fingerprint: input\.sourceFingerprint/);
    expect(fn).toMatch(/if \(!input\.sourceSessionId \|\| !input\.sourceFingerprint\)/);
    expect(fn).not.toMatch(/\.from\("session_blocks"\)[\s\S]{0,60}\.insert/);
    expect(fn).toMatch(/assertSessionForClient\(studio\.id, input\.clientId, input\.sessionId\)/);
  });

  it("NEVER returns raw DB/driver text — errors are mapped to fixed safe messages (P2)", () => {
    expect(ACTIONS).not.toMatch(/error\.message/);
    expect(ACTIONS).not.toMatch(/Copy failed: \$\{/);
    expect(ACTIONS).toMatch(/function safeCommitError\(/);
    expect(ACTIONS).toMatch(/safeCommitError\(\(error as \{ code\?: string \}\)\.code\)/);
    for (const code of ["HN001", "HN002", "HN003", "HN004", "HN005", "HN006", "HN007"]) {
      expect(ACTIONS).toMatch(new RegExp(`case "${code}":`));
    }
  });

  it("the commit action is registered in the service-role allowlist", () => {
    const allow = read("tests/security/service-role-allowlist.ts");
    expect(allow).toMatch(/whole-session-copy-actions\.ts/);
  });
});

describe("wiring", () => {
  it("the session page renders the panel with clientId + sessionId + the canonical source date only", () => {
    expect(PAGE).toMatch(
      /<CopyPreviousAreasPanel\s+clientId=\{id\}\s+sessionId=\{session\.id\}\s+sourceStartedAt=\{copySourceStartedAt\}\s*\/>/,
    );
    expect(PAGE).toMatch(/import \{ CopyPreviousAreasPanel \}/);
    expect(PAGE).not.toMatch(/<CopyPreviousAreasButton/);
    expect(PAGE).toMatch(
      /copySourceStartedAt =\s*\n?\s*\(copyDescriptor as \{ source_started_at\?: string \} \| null\)\?\.source_started_at/,
    );
    expect(PAGE).not.toMatch(/previousSessionId=/);
  });

  it("the page gates the panel on the CANONICAL descriptor — not a separate previous-session query", () => {
    expect(PAGE).toMatch(/whole_session_copy_source_descriptor/);
    expect(PAGE).toMatch(/canCopyFromPrevious/);
    expect(PAGE).not.toMatch(/previousSessionAny|previousSessionHasAreas/);
  });
});

describe("copy card matches the Phase A charting contract", () => {
  it("(2) has NO galvanic intensity field/label/testid", () => {
    expect(CARD).not.toMatch(/Galvanic intensity/);
    expect(CARD).not.toMatch(/galvanicIntensityPercent/);
    expect(CARD).not.toMatch(/galv-intensity/);
  });

  it("(3C) galvanic mA uses step='0.01' and thermolysis duration uses step='0.001' (PicoBlend precision)", () => {
    expect(CARD).toMatch(/Galvanic mA[\s\S]{0,200}?step="0\.01"/);
    expect(CARD).toMatch(/Thermolysis duration \(s\)[\s\S]{0,200}?step="0\.001"/);
  });

  it("(3C) the pulse control is labeled 'Thermolysis pulse count' and sits INSIDE the thermolysis section", () => {
    expect(CARD).toMatch(/>Thermolysis pulse count</);
    expect(CARD).not.toMatch(/>Pulse count</);
    const thermo = CARD.indexOf("sections.showThermo");
    const galv = CARD.indexOf("sections.showGalv");
    const pulse = CARD.indexOf("Thermolysis pulse count");
    expect(thermo).toBeGreaterThan(-1);
    expect(galv).toBeGreaterThan(-1);
    expect(galv).toBeLessThan(thermo);
    expect(pulse).toBeGreaterThan(thermo);
    expect(CARD.slice(thermo, pulse)).not.toMatch(/Galvanic mA|Units of lye/);
  });

  it("(3C) ports the charting form's OmniBlend rule: no thermolysis duration for OmniBlend", () => {
    expect(CARD).toMatch(/const isOmniblend = s\.apilusModality === "Omniblend"/);
    expect(CARD).toMatch(/\{!isOmniblend && \(\s*<label[\s\S]{0,200}?Thermolysis duration/);
    expect(CARD).toMatch(
      /next === "Omniblend"\s*\?\s*\{ thermolysisDurationSeconds: "" \}/,
    );
  });

  it("(4/11/12) the card renders NO input bound to minutes or any outcome field", () => {
    expect(CARD).not.toMatch(
      /value=\{s\.(minutes|minutesPerformed|comments|observationChips|toleranceRating|reactionType|reactionNotes|cautionNote|cautionForNextSession|hairsTreated|numbingStatus|numbingNotes)\b/,
    );
    expect(CARD).not.toMatch(
      /patchSetup\(\{\s*(minutes|comments|observationChips|toleranceRating|reactionType|cautionNote|hairsTreated|numbingStatus)\b/,
    );
  });
});
