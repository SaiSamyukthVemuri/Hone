import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const BASE = "app/(app)/clients/[id]/sessions/[sessionId]";
const PANEL = read(`${BASE}/CopyPreviousAreasPanel.tsx`);
const ACTIONS = read(`${BASE}/whole-session-copy-actions.ts`);
const PAGE = read(`${BASE}/page.tsx`);
const VIEW = read(`${BASE}/session-blocks-view.tsx`);
const LANDING = read("lib/sessions/fast-chart-start.ts");
const MIGRATION = read("supabase/migrations/0157_whole_session_copy_setup.sql");

const FAST = PANEL.slice(
  PANEL.indexOf("function startFromLastSession()"),
  PANEL.indexOf("function buildPreview()"),
);

describe("(1) an eligible repeat client is offered the fast path as the PRIMARY action", () => {
  it("the idle card leads with 'Start from last session'", () => {
    expect(PANEL).toMatch(/data-testid="copy-previous-fast-start"/);
    expect(PANEL).toMatch(/Start from last session/);
    expect(FAST.length).toBeGreaterThan(0);
  });

  it("the primary CTA appears BEFORE the preview CTA in the idle card", () => {
    const idle = PANEL.slice(PANEL.indexOf('if (phase === "idle")'));
    const fastCta = idle.indexOf('data-testid="copy-previous-fast-start"');
    const previewCta = idle.indexOf('data-testid="copy-previous-preview"');
    expect(fastCta).toBeGreaterThan(-1);
    expect(previewCta).toBeGreaterThan(-1);
    expect(fastCta).toBeLessThan(previewCta);
  });

  it("(18) the cautious PREVIEW path is RETAINED, with its testids and controls intact", () => {
    expect(PANEL).toMatch(/data-testid="copy-previous-preview"/);
    expect(PANEL).toMatch(/Preview first/);
    expect(PANEL).toMatch(/data-testid="copy-previous-preview-panel"/);
    expect(PANEL).toMatch(/data-testid="copy-previous-commit"/);
    expect(PANEL).toMatch(/data-testid="copy-previous-refresh"/);
    expect(PANEL).toMatch(/data-testid="copy-previous-cancel"/);
    expect(PANEL).toMatch(/<CopyDraftCard/);
  });

  it("the gate is unchanged: the panel still renders only on an EMPTY editable electrolysis chart", () => {
    expect(PAGE).toMatch(
      /!isFinalized &&\s*\n\s*session\.modality === "electrolysis" &&\s*\n\s*blockData &&\s*\n\s*blockData\.blocks\.length === 0 &&\s*\n\s*canCopyFromPrevious/,
    );
  });
});

describe("the idle card is HYDRATION-SAFE — it renders no runtime-locale date", () => {
  it("the panel contains NO runtime-default locale formatting at all", () => {
    expect(PANEL).not.toMatch(/toLocaleDateString\(/);
    expect(PANEL).not.toMatch(/toLocaleString\(/);
    expect(PANEL).not.toMatch(/toLocaleTimeString\(/);
  });

  it("visit dates go through the shared instant renderer", () => {
    expect(PANEL).toMatch(/import \{ FormattedDateTime \} from "@\/components\/formatted-date-time"/);
    expect(PANEL).toMatch(/<FormattedDateTime iso=\{iso \?\? ""\} format="date" \/>/);
    expect((PANEL.match(/<VisitDate iso=/g) ?? []).length).toBe(2);
  });

  it("the prose interpolates no date, so the server pass has no gap in a sentence", () => {
    const idle = PANEL.slice(
      PANEL.indexOf('if (phase === "idle")'),
      PANEL.indexOf('data-testid="copy-previous-fast-start"'),
    );
    expect(idle).not.toMatch(/\$\{visit\}|\{visit\}/);
  });
});

describe("(2) the fast path uses the AUTHORITATIVE previous session — never a browser choice", () => {
  it("it reads the source through the shared loader, which uses the server descriptor", () => {
    expect(FAST).toMatch(/await loadSource\(\)/);
    expect(PANEL).toMatch(
      /async function loadSource\(\)[\s\S]{0,400}?getWholeSessionCopySourceAction\(\{ clientId, sessionId \}\)/,
    );
    expect(ACTIONS).toMatch(/whole_session_copy_source_descriptor/);
  });

  it("the panel accepts NO source session id from anywhere — not a prop, not a param", () => {
    expect(PANEL).not.toMatch(/previousSessionId/);
    expect(PANEL).not.toMatch(/sourceSessionId\?:/);
    expect(PANEL).toMatch(
      /clientId: string;\s*\n\s*sessionId: string;\s*\n[\s\S]{0,400}?sourceStartedAt\?: string \| null;/,
    );
  });

  it("it commits with the fingerprint the SERVER returned for that source", () => {
    expect(FAST).toMatch(/sourceSessionId: loaded\.sourceSessionId/);
    expect(FAST).toMatch(/sourceFingerprint: loaded\.sourceFingerprint/);
    expect(FAST).not.toMatch(/sourceFingerprint: (""|null|crypto)/);
  });
});

describe("(3/4/5/6/7/8/9) reusable setup copies; today's clinical facts are NEVER manufactured", () => {
  it("the fast path sends the SAME canonical setup-only payload as the reviewed path", () => {
    expect(FAST).toMatch(/drafts: loaded\.drafts,/);
    expect(PANEL).toMatch(/drafts: env\.drafts\.map\(draftToCopyInput\)/);
    expect((PANEL.match(/\.map\(draftToCopyInput\)/g) ?? []).length).toBe(1);
    expect(FAST).not.toMatch(/draftToCopyInput/);
  });

  it("the fast path itself names NO clinical outcome field anywhere in its body", () => {
    expect(FAST).not.toMatch(
      /minutes|minutesPerformed|hairs|hairsTreated|tolerance|reaction|observationChips|observation_chips|comments|caution|numbing|aftercare|payment/i,
    );
  });

  it("the RPC's INSERT allow-lists are the backstop — outcome columns are not writable by a copy", () => {
    const blockInsert = MIGRATION.slice(
      MIGRATION.indexOf("insert into public.session_blocks ("),
      MIGRATION.indexOf("returning id into v_block_id"),
    );
    for (const forbidden of [
      "minutes_performed",
      "tolerance_rating",
      "reaction_type",
      "reaction_notes",
      "caution_for_next_session",
      "caution_note",
      "numbing_status",
      "numbing_notes",
      "block_name",
      "block_notes",
    ]) {
      expect(blockInsert).not.toMatch(new RegExp(`\\b${forbidden}\\b`));
    }
    const entryInsert = MIGRATION.slice(
      MIGRATION.indexOf("insert into public.electrolysis_entries ("),
      MIGRATION.indexOf("end if;\n  end loop;"),
    );
    for (const forbidden of [
      "hairs_treated",
      "observation_chips",
      "comments",
      "minutes_performed",
      "probe_lot_id",
    ]) {
      expect(entryInsert).not.toMatch(new RegExp(`\\b${forbidden}\\b`));
    }
  });
});

describe("(10) source freshness is preserved — the fast path never silently copies stale setup", () => {
  it("a DEFINITIVE failure surfaces the mapped error and performs NO fallback write", () => {
    expect(FAST).toMatch(
      /if \(outcome\.kind === "failed"\) \{[\s\S]{0,400}?setError\(outcome\.error\);[\s\S]{0,80}?return;/,
    );
    expect((FAST.match(/submitCommit\(/g) ?? []).length).toBe(1);
    expect(FAST).not.toMatch(/force|ignoreFingerprint/i);
  });

  it("the stale-source SQLSTATE still maps to a truthful, non-leaky message", () => {
    expect(ACTIONS).toMatch(/case "HN005":\s*\n\s*return "The previous visit changed\./);
  });

  it("the server action still REQUIRES the source identity + fingerprint before any write", () => {
    expect(ACTIONS).toMatch(/if \(!input\.sourceSessionId \|\| !input\.sourceFingerprint\)/);
  });
});

describe("(11) double submit cannot duplicate the copied setup", () => {
  it("a synchronous ref guard makes a same-tick double-click issue at most ONE request", () => {
    expect(PANEL).toMatch(/const fastInFlightRef = useRef\(false\)/);
    expect(FAST).toMatch(/if \(fastInFlightRef\.current\) return;/);
    expect(FAST).toMatch(/fastInFlightRef\.current = true;/);
    expect(FAST).toMatch(/finally \{\s*\n\s*fastInFlightRef\.current = false;/);
  });

  it("the button is also disabled while the transition is pending", () => {
    expect(PANEL).toMatch(/const \[fastStarting, startFast\] = useTransition\(\)/);
    expect(PANEL).toMatch(
      /data-testid="copy-previous-fast-start"[\s\S]{0,200}?|disabled=\{busy\}[\s\S]{0,200}?data-testid="copy-previous-fast-start"/,
    );
    expect(PANEL).toMatch(/const busy = fastStarting \|\| loading;/);
  });

  it("an UNKNOWN outcome is modelled distinctly from a definitive failure", () => {
    expect(PANEL).toMatch(/\| \{ kind: "unknown" \}/);
    expect(PANEL).toMatch(/\| \{ kind: "failed"; error: string \}/);
    expect(PANEL).toMatch(/kind: "committed"; createdBlockIds: string\[\]/);
    expect(PANEL).toMatch(/\} catch \{[\s\S]{0,240}?return \{ kind: "unknown" \};/);
  });

  it("an unknown outcome RETAINS the request envelope instead of discarding it", () => {
    expect(PANEL).toMatch(/const pendingRetryRef = useRef<RetryEnvelope \| null>\(null\)/);
    expect(PANEL).toMatch(
      /type RetryEnvelope = \{[\s\S]{0,260}?idempotencyKey: string;\s*\n\};/,
    );
    expect(FAST).toMatch(
      /if \(outcome\.kind === "unknown"\) \{[\s\S]{0,320}?pendingRetryRef\.current = env;[\s\S]{0,120}?setAmbiguous\(true\);/,
    );
  });

  it("a retry from the ambiguous state SKIPS the source read and re-submits the envelope", () => {
    expect(FAST).toMatch(
      /let env = pendingRetryRef\.current;\s*\n\s*if \(!env\) \{\s*\n\s*const loaded = await loadSource\(\);/,
    );
    const beforeCommit = FAST.slice(0, FAST.indexOf("const outcome = await submitCommit(env)"));
    expect((beforeCommit.match(/await loadSource\(\)/g) ?? []).length).toBe(1);
    expect(FAST).toMatch(/idempotencyKey: crypto\.randomUUID\(\)/);
  });

  it("any DEFINITIVE outcome clears the envelope, so there is no retry loop", () => {
    expect(FAST).toMatch(/pendingRetryRef\.current = null;\s*\n\s*setAmbiguous\(false\);/);
    expect(FAST).not.toMatch(/setTimeout|setInterval|while \(|for \(/);
  });

  it("both success shapes land the same way, so a replay is as actionable as a first commit", () => {
    expect(PANEL).toMatch(/function landIn\(createdBlockIds: string\[\]\)/);
    expect(FAST).toMatch(/landIn\(outcome\.createdBlockIds\)/);
    expect(FAST).not.toMatch(/idempotentReplay/);
  });

  it("the misleading 'nothing to copy' route is unreachable while an outcome is unknown", () => {
    expect(PANEL).toMatch(/disabled=\{busy \|\| ambiguous\}/);
    expect(PANEL).toMatch(/disabled=\{loading \|\| committing \|\| ambiguous\}/);
  });

  it("the ambiguous copy is TRUTHFUL — it never claims nothing was written", () => {
    expect(PANEL).toMatch(
      /const AMBIGUOUS_MESSAGE =\s*\n\s*"We couldn't confirm whether the setup was added\. Try again to check safely\.";/,
    );
    expect(PANEL).toMatch(/data-testid="copy-previous-ambiguous"/);
    expect(stripComments(PANEL)).not.toMatch(/nothing was (saved|added|written)/i);
    expect(PANEL).toMatch(/"Try again to check"/);
  });

  it("the EDITABLE preview path keeps its per-build random key (its payload is not source-derived)", () => {
    expect(PANEL).toMatch(/setIdempotencyKey\(crypto\.randomUUID\(\)\)/);
    const preview = PANEL.slice(
      PANEL.indexOf("function buildPreview()"),
      PANEL.indexOf("function removeDraft("),
    );
    expect(preview).not.toMatch(/fastStartKey/);
  });

  it("it reuses the EXISTING 0157 ledger — no new persistence mechanism", () => {
    expect(MIGRATION).toMatch(
      /constraint session_copy_operations_idem_uniq unique \(target_session_id, idempotency_key\)/,
    );
    expect(PANEL).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
  });
});

describe("(13) today's chart is never destructively replaced", () => {
  it("the RPC refuses a non-empty target, and the page hides the panel once areas exist", () => {
    expect(MIGRATION).toMatch(/raise exception 'target not empty' using errcode = 'HN003'/);
    expect(PAGE).toMatch(/blockData\.blocks\.length === 0/);
    expect(ACTIONS).toMatch(/case "HN003":/);
  });

  it("the fast path calls no removal/deletion surface at all", () => {
    for (const destructive of [
      "removeSessionAreaAction",
      "deleteElectrolysisEntryAction",
      "deleteSession",
      "soft_delete",
      ".delete(",
      "truncate",
    ]) {
      expect(FAST).not.toContain(destructive);
    }
    expect(FAST).not.toMatch(/router\./);
  });
});

describe("(19) after the copy she lands in TODAY'S editor — no close/refresh/scroll/reopen", () => {
  it("the fast path routes using the ids the RPC already returned (no schema change needed)", () => {
    expect(PANEL).toMatch(/const landing = landingBlockId\(createdBlockIds\)/);
    expect(PANEL).toMatch(/router\.replace\(fastChartUrl\(clientId, sessionId, landing\)\)/);
    expect(FAST).toMatch(/landIn\(outcome\.createdBlockIds\)/);
    expect(ACTIONS).toMatch(/createdBlockIds: result\.created_block_ids \?\? \[\]/);
    expect(MIGRATION).toMatch(/'created_block_ids', to_jsonb\(v_ids\)/);
  });

  it("router.replace (not push) is used, so the copy leaves no extra history entry to back through", () => {
    const landFn = PANEL.slice(
      PANEL.indexOf("function landIn(createdBlockIds: string[])"),
      PANEL.indexOf("function startFromLastSession()"),
    );
    expect(landFn).toMatch(/router\.replace\(/);
    expect(landFn).not.toMatch(/router\.push\(/);
    expect(PANEL).not.toMatch(/router\.push\(/);
  });

  it("the page validates the landing id SERVER-side against this session's live blocks", () => {
    expect(PAGE).toMatch(/resolveAutoEditBlockId\(\s*\n?\s*query\[FAST_CHART_PARAM\]/);
    expect(PAGE).toMatch(/\.filter\(\(b\) => b\.deleted_at == null\)/);
    expect(LANDING).toMatch(/liveBlockIds\.includes\(candidate\)/);
  });

  it("the named area mounts already open, and scrolls itself into view", () => {
    expect(VIEW).toMatch(/const \[editing, setEditing\] = useState\(autoEdit\)/);
    expect(VIEW).toMatch(/sectionRef\.current\?\.scrollIntoView\(\{ block: "start" \}\)/);
    expect(VIEW).toMatch(/id=\{`area-\$\{block\.id\}`\}/);
    expect(VIEW).toMatch(/data-editing=\{editing \? "true" : "false"\}/);
  });

  it("the editor she lands in is the one-page form that owns TODAY'S facts", () => {
    expect(VIEW).toMatch(
      /\{editing \? \(\s*\n\s*<BlockSetupForm[\s\S]{0,400}?block=\{block\}[\s\S]{0,200}?firstEntry=\{entriesSorted\[0\] \?\? null\}/,
    );
  });

  it("the landing param is ONE-SHOT: consumed and cleared without a refetch", () => {
    expect(VIEW).toMatch(/url\.searchParams\.delete\(FAST_CHART_PARAM\)/);
    expect(VIEW).toMatch(/window\.history\.replaceState\(null, ""/);
    const effect = VIEW.slice(
      VIEW.indexOf("if (!autoEditBlockId || typeof window === \"undefined\") return;"),
      VIEW.indexOf("return (\n    <div className=\"flex flex-col gap-6\">"),
    );
    expect(effect).not.toMatch(/router\.|refresh\(|revalidate/);
  });
});

describe("(16/17) no new write surface, no migration", () => {
  it("the landing model is PURE — no I/O, no DB, no server action", () => {
    expect(LANDING).not.toMatch(/createClient|createAdminClient|\.rpc\(|\.from\(|use server|fetch\(/);
  });

  it("the fast path adds no direct DML and no second RPC", () => {
    expect(PANEL).not.toMatch(/\.from\(|\.insert\(|\.update\(|\.delete\(|\.rpc\(/);
    expect((ACTIONS.match(/\.rpc\("copy_session_setup"/g) ?? []).length).toBe(1);
  });

  it("the commit action is still the registered service-role caller", () => {
    const allow = read("tests/security/service-role-allowlist.ts");
    expect(allow).toMatch(/whole-session-copy-actions\.ts/);
  });

  it("0157 is untouched applied history", () => {
    expect(MIGRATION).toMatch(/create or replace function public\.copy_session_setup\(/);
    expect(MIGRATION).toMatch(/^-- 0157: whole-session/);
  });
});
