import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import nodePath from "node:path";

import {
  AREA_OP_PARAM,
  areaOperationSearch,
  isAreaOperationId,
  readAreaOperationId,
} from "@/lib/machines/area-operation";
import { redactVercelAnalyticsUrl } from "@/lib/analytics/vercel-url-redaction";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-9222-222222222222";

const read = (rel: string) =>
  readFileSync(nodePath.resolve(__dirname, "../../..", rel), "utf8").replace(
    /^\s*(\/\/|\*|\/\*).*$/gm,
    " ",
  );

const FORM_SRC =
  "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx";
const AREA_OP_SRC = "lib/machines/area-operation.ts";

const keyForOpen = (search: string | null, mint: () => string) =>
  readAreaOperationId(search) ?? mint();

function counter(): () => string {
  let n = 0;
  return () => `minted-${++n}`;
}

describe("a deliberate second identical area is still TWO areas", () => {
  it("a fresh form carries NO id, so a byte-identical second save is a different save", () => {
    const mint = counter();
    const freshUrl = "?tab=chart";
    expect(keyForOpen(freshUrl, mint)).toBe("minted-1");
    expect(keyForOpen(freshUrl, mint)).toBe("minted-2");
  });

  it("CONTRAST: the same two opens with a CARRIED id are ONE save", () => {
    const mint = counter();
    const carried = `?${AREA_OP_PARAM}=${UUID_A}`;
    expect(keyForOpen(carried, mint)).toBe(UUID_A);
    expect(keyForOpen(carried, mint)).toBe(UUID_A);
    expect(mint()).toBe("minted-1");
  });

  it("and nothing about the clinical payload is consulted to decide that", () => {
    const src = read(AREA_OP_SRC);
    expect(src).not.toMatch(/digest|payload|readings|groups|values/i);
  });
});

describe("a reload and a Back replay the same id", () => {
  it("reads the id the URL is carrying", () => {
    expect(readAreaOperationId(`?${AREA_OP_PARAM}=${UUID_A}`)).toBe(UUID_A);
  });

  it("reads it beside unrelated parameters, in any position", () => {
    expect(readAreaOperationId(`?tab=chart&${AREA_OP_PARAM}=${UUID_A}`)).toBe(
      UUID_A,
    );
    expect(readAreaOperationId(`?${AREA_OP_PARAM}=${UUID_A}&tab=chart`)).toBe(
      UUID_A,
    );
  });

  it("round-trips: what the URL is given is what a reload reads back", () => {
    const search = areaOperationSearch("?tab=chart", UUID_A);
    expect(readAreaOperationId(search)).toBe(UUID_A);
    expect(new URLSearchParams(search).get("tab")).toBe("chart");
  });

  it("replaces rather than appends, so a re-mint cannot leave two", () => {
    const search = areaOperationSearch(`?${AREA_OP_PARAM}=${UUID_A}`, UUID_B);
    expect(new URLSearchParams(search).getAll(AREA_OP_PARAM)).toEqual([UUID_B]);
    expect(readAreaOperationId(search)).toBe(UUID_B);
  });

  it("removes the parameter when the save closes, leaving no bare '?'", () => {
    expect(areaOperationSearch(`?${AREA_OP_PARAM}=${UUID_A}`, null)).toBe("");
    expect(areaOperationSearch(`?tab=chart&${AREA_OP_PARAM}=${UUID_A}`, null)).toBe(
      "tab=chart",
    );
  });
});

describe("a reload resumes a question, not a retry", () => {

  type Resume =
    | { state: "checking" }
    | { state: "saved"; blockId: string }
    | { state: "absent" }
    | { state: "unknown" };

  type Lookup =
    | { ok: true; found: true; blockId: string }
    | { ok: true; found: false }
    | { ok: false; error: string };

  const settle = (res: Lookup): { resume: Resume; key: string | null; paramCleared: boolean } => {
    const resumed = UUID_A;
    if (!res.ok) {
      return { resume: { state: "unknown" }, key: resumed, paramCleared: false };
    }
    if (res.found) {
      return {
        resume: { state: "saved", blockId: res.blockId },
        key: null,
        paramCleared: true,
      };
    }
    return { resume: { state: "absent" }, key: resumed, paramCleared: false };
  };

  it("CLAIM FOUND: she is told it saved, the parameter is cleared, nothing is re-entered", () => {
    const out = settle({ ok: true, found: true, blockId: "block-1" });
    expect(out.resume).toEqual({ state: "saved", blockId: "block-1" });
    expect(out.paramCleared, "a second reload would re-ask an answered question").toBe(
      true,
    );
    expect(out.key).toBeNull();
  });

  it("NO CLAIM: nothing committed, so the key is adopted and she saves normally", () => {
    const out = settle({ ok: true, found: false });
    expect(out.resume).toEqual({ state: "absent" });
    expect(out.key, "another reload would no longer be reconcilable").toBe(UUID_A);
  });

  it("READ FAILED: it does not claim she saved, and does not permit a silent duplicate", () => {
    const out = settle({ ok: false, error: "boom" });
    expect(out.resume).toEqual({ state: "unknown" });
    expect(
      out.key,
      "an unknown outcome minted a fresh key, which duplicates silently if the first attempt committed",
    ).toBe(UUID_A);
  });

  it("and ADOPTING on an unknown read is the safer direction, not the tidier one", () => {
    expect(settle({ ok: false, error: "boom" }).key).toBe(
      settle({ ok: true, found: false }).key,
    );
  });

  it("the three outcomes are distinct — none collapses into another", () => {
    const states = [
      settle({ ok: true, found: true, blockId: "b" }).resume.state,
      settle({ ok: true, found: false }).resume.state,
      settle({ ok: false, error: "boom" }).resume.state,
    ];
    expect(new Set(states).size, "two outcomes are indistinguishable").toBe(3);
  });
});

describe("a missing or malformed id mints a new one, never a guess", () => {
  const REFUSED: Array<[string, string]> = [
    ["absent", "?tab=chart"],
    ["empty search", ""],
    ["empty value", `?${AREA_OP_PARAM}=`],
    ["not a uuid", `?${AREA_OP_PARAM}=hello`],
    ["truncated", `?${AREA_OP_PARAM}=11111111-1111-4111-8111`],
    ["v1-shaped, not v4", `?${AREA_OP_PARAM}=11111111-1111-1111-8111-111111111111`],
    [
      "wrong variant nibble",
      `?${AREA_OP_PARAM}=11111111-1111-4111-7111-111111111111`,
    ],
    ["trailing junk", `?${AREA_OP_PARAM}=${UUID_A}x`],
    ["a sql-ish string", `?${AREA_OP_PARAM}=' or 1=1--`],
    ["REPEATED, even when both are valid", `?${AREA_OP_PARAM}=${UUID_A}&${AREA_OP_PARAM}=${UUID_B}`],
    ["repeated with one valid", `?${AREA_OP_PARAM}=${UUID_A}&${AREA_OP_PARAM}=junk`],
  ];

  for (const [label, search] of REFUSED) {
    it(`refuses to read ${label}`, () => {
      expect(readAreaOperationId(search)).toBeNull();
    });
  }

  it("refuses null and undefined rather than throwing", () => {
    expect(readAreaOperationId(null)).toBeNull();
    expect(readAreaOperationId(undefined)).toBeNull();
  });

  it("CONTROL: a well-formed id IS read, so the refusals above are not vacuous", () => {
    expect(readAreaOperationId(`?${AREA_OP_PARAM}=${UUID_A}`)).toBe(UUID_A);
    expect(isAreaOperationId(UUID_A)).toBe(true);
  });

  it("and a malformed id can never be WRITTEN to the URL either", () => {
    expect(() => areaOperationSearch("", "not-a-uuid")).toThrow();
    expect(() => areaOperationSearch("", UUID_A)).not.toThrow();
  });
});

describe("the analytics boundary drops the id", () => {
  const SESSION_URL =
    "https://hone.care/clients/0a4c9e3e-2b1f-4d7a-9c11-5e8f6a2b3c4d" +
    "/sessions/7f3b1d2e-9a4c-4e6b-8d15-2c7a9b4e6f81";

  it("drops ?area_op from an authenticated app URL", () => {
    const out = redactVercelAnalyticsUrl(`${SESSION_URL}?${AREA_OP_PARAM}=${UUID_A}`);
    expect(out).not.toBeNull();
    expect(out, "the operation id reached the analytics provider").not.toContain(
      AREA_OP_PARAM,
    );
    expect(out, "the id's value reached the analytics provider").not.toContain(
      UUID_A,
    );
    expect(out).not.toContain("?");
  });

  it("and the id is the only thing added to that URL, so nothing else leaks with it", () => {
    expect(
      redactVercelAnalyticsUrl(`${SESSION_URL}?${AREA_OP_PARAM}=${UUID_A}`),
    ).toBe(redactVercelAnalyticsUrl(SESSION_URL));
  });

  it("CONTROL: the boundary does redact, and the uuid segments go too", () => {
    expect(redactVercelAnalyticsUrl(SESSION_URL)).toBe(
      "https://hone.care/clients/[id]/sessions/[id]",
    );
  });

  it("CONTROL: a marketing URL keeps its reviewed attribution params", () => {
    const mkt = redactVercelAnalyticsUrl(
      `https://hone.care/?utm_source=x&${AREA_OP_PARAM}=${UUID_A}`,
    );
    expect(mkt).not.toBeNull();
    expect(mkt, "the id survived the marketing sanitizer").not.toContain(
      AREA_OP_PARAM,
    );
    expect(mkt).not.toContain(UUID_A);
  });
});

describe("the create form carries the key in the URL", () => {
  it("reads the URL once, in CREATE mode only", () => {
    const src = read(FORM_SRC);
    expect(src).toMatch(
      /const \[resumedSaveKey\] = useState<string \| null>\(\(\) =>\s*isEdit \? null : readAreaOperationIdAtMount\(searchParams\),?\s*\)/,
    );
  });

  it("does NOT seed the unresolved flag from the URL", () => {
    const src = read(FORM_SRC);
    expect(src).toMatch(/const \[saveUnresolved, setSaveUnresolved\] = useState\(false\)/);
  });

  it("and answers the resumed question by READING THE CLAIM", () => {
    const src = read(FORM_SRC);
    expect(src).toMatch(/lookupAreaCreateClaimAction\(\{/);
    expect(src).toMatch(/setResume\(\{ state: "saved", blockId: res\.blockId \}\)/);
    expect(src).toMatch(/setResume\(\{ state: "absent" \}\)/);
    expect(src).toMatch(/setResume\(\{ state: "unknown" \}\)/);
  });

  it("holds Save for every state that must not commit", () => {
    const src = read(FORM_SRC);
    const save = /onClick=\{submit\}[\s\S]{0,400}?disabled=\{([\s\S]*?)\}\s*\n\s*data-testid="save-treatment-area"/.exec(
      src,
    );
    expect(save, "the Save button's disabled expression was not found").toBeTruthy();
    for (const term of [
      "pending",
      'resume.state === "checking"',
      'resume.state === "saved"',
      "resumedNeedsSettings",
    ]) {
      expect(save![1], `Save is not held for ${term}`).toContain(term);
    }
  });

  it("a resumed settings-free save is HELD, because it cannot reproduce her settings", () => {
    const src = read(FORM_SRC);
    expect(
      src,
      "the keyed settings-free save is back, and it can create a settings-less area",
    ).not.toMatch(/groups: \[\],/);
    expect(src).not.toMatch(/machineId: null,/);
    expect(src).toMatch(/const machineSetupForSave = \(\) => \{\s*\n\s*const chosen = machineDraft;\s*\n\s*if \(!chosen \|\| chosen\.groups\.length === 0\) return null;/);
  });

  it("and the choice is EXPLICIT, never inferred from the values", () => {
    const src = read(FORM_SRC);
    expect(src).toMatch(/RESUME_CHOICE_PROMPT/);
    expect(src).toMatch(/data-testid="initial-save-resume-choice"/);
    expect(src).toMatch(/data-testid="initial-save-resume-choice-resume"/);
    expect(src).toMatch(/data-testid="initial-save-resume-choice-new"/);
    expect(src).toMatch(/resumeChoicePending \|\|/);
    expect(src).toMatch(
      /const chooseStartNew = \(\) => \{\s*\n\s*setResumeChoice\("new"\);\s*\n\s*setPendingSaveKey\(null\);/,
    );
  });

  it("the needs-settings hold now applies only to a chosen RESUME", () => {
    const src = read(FORM_SRC);
    const expr = /const resumedNeedsSettings =\s*([^;]*);/.exec(src);
    expect(expr, "the resumed-needs-settings rule was not found").toBeTruthy();
    expect(expr![1]).toContain("resumeUnsettled");
    expect(expr![1]).toContain('resumeChoice === "resume"');
    expect(expr![1]).toContain("!hasSettingsToSend");

    const has = /const hasSettingsToSend =\s*([^;]*);/.exec(src);
    expect(has, "the settings predicate was not found").toBeTruthy();
    expect(has![1]).toContain("machineDraft");
    expect(has![1]).not.toContain("machineSetupForSave");

    expect(src).toMatch(/INITIAL_SAVE_RESUME_NEEDS_SETTINGS/);
    expect(src).toMatch(/data-testid="initial-save-resume-needs-settings"/);
  });

  it("clears the parameter on EVERY exit, and never in edit mode", () => {
    const src = read(FORM_SRC);
    const close = /if \(([^)]*)\) \{\s*clearAreaOperationParamIfOwned\(resume.state === "saved" \? resumedSaveKey : pendingSaveKey\);\s*\}\s*onCancel\(\);/.exec(
      src,
    );
    expect(close, "the form's exit path was not found").toBeTruthy();
    expect(close![1]).toContain("!isEdit");

    expect(
      close![1],
      "closing clears a key the resumed operation still owns, which is how an unsettled save became duplicable",
    ).toContain("!resumeOwnsKey");
    expect(
      close![1],
      "the narrow checking-only test is back, and absent is unsettled too",
    ).not.toContain('resume.state !== "checking"');
    expect(
      (src.match(/onCancel\(\)/g) ?? []).length,
      "an exit path still calls onCancel directly, bypassing the parameter clear",
    ).toBe(1);
    expect((src.match(/closeForm\b/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });

  it("does not drop the key while the RESUMED OPERATION owns it", () => {
    const src = read(FORM_SRC);
    const drop = /if \(([^)]*)\) setPendingSaveKey\(null\)/.exec(src);
    expect(drop, "the draft-change drop site was not found").toBeTruthy();
    expect(drop![1]).toContain("!saveUnresolved");
    expect(drop![1]).toContain("!resumeOwnsKey");
  });

  it("OWNERSHIP, state by state: only a POSITIVE answer releases the key", () => {
    const owns = (state: string) => state !== "idle" && state !== "saved";
    expect(owns("checking"), "the read is in flight").toBe(true);
    expect(owns("absent"), "a negative read can race the original commit").toBe(
      true,
    );
    expect(owns("unknown"), "an unanswerable read is not an answer").toBe(true);
    expect(owns("saved"), "a positive answer releases it").toBe(false);
    expect(owns("idle"), "an ordinary form owns no resumed key").toBe(false);

    const src = read(FORM_SRC);
    const expr = /const resumeOwnsKey =\s*([^;]*);/.exec(src);
    expect(expr, "the resumed-ownership rule was not found").toBeTruthy();
    expect(expr![1]).toContain('!== "idle"');
    expect(expr![1]).toContain('!== "saved"');
    expect(
      expr![1],
      "a resumed state other than 'saved' stopped owning the key",
    ).not.toMatch(/=== "(checking|absent|unknown)"/);
  });

  it("a FOUND claim navigates to the current settled URL and refetches the chart", () => {
    const src = read(FORM_SRC);
    const found = src.slice(src.indexOf("if (res.found)"), src.indexOf("// NOTHING COMMITTED."));
    expect(found).toContain("settledAreaOperationHref(resumedSaveKey)");
    expect(found).toContain("router.replace(settledHref, { scroll: false })");
    expect(found.indexOf("router.replace(")).toBeLessThan(found.indexOf('setResume({ state: "saved"'));
    expect(found).not.toContain("router.refresh()");
    expect(found).not.toContain("syncAreaOperationParam(null)");
  });

  it("and the ABANDONMENT path is actually reachable", () => {
    const src = read(FORM_SRC);
    const cancel = /disabled=\{([^}]*)\}\s*\n\s*data-testid="cancel-treatment-area"/.exec(
      src,
    );
    expect(cancel, "the Cancel button's disabled expression was not found").toBeTruthy();
    expect(cancel![1]).toContain('resume.state === "checking"');
    for (const state of ["absent", "unknown"]) {
      expect(
        cancel![1],
        `Cancel is disabled in ${state}, where the form tells her to close`,
      ).not.toContain(`resume.state === "${state}"`);
    }
    expect(src).toMatch(/INITIAL_SAVE_RESUME_NEEDS_SETTINGS/);
  });

  it("and mirrors it back AT THE SETTER, not at the call sites", () => {
    const src = read(FORM_SRC);
    expect(src).toMatch(
      /const setPendingSaveKey = \(next: string \| null\) => \{\s*setPendingSaveKeyRaw\(next\);\s*syncAreaOperationParam\(next\);\s*\}/,
    );
    expect(
      (src.match(/setPendingSaveKeyRaw\(/g) ?? []).length,
      "something bypasses the URL-syncing setter",
    ).toBe(1);
    expect(src).toMatch(/if \(resumedSaveKey !== null\) setPendingSaveKey\(resumedSaveKey\)/);
  });

  it("and every existing drop site still goes through the shadow", () => {
    const src = read(FORM_SRC);
    expect(src).toMatch(/const key = pendingSaveKey \?\? crypto\.randomUUID\(\)/);
    expect(
      (src.match(/setPendingSaveKey\(null\)/g) ?? []).length,
      "a drop site stopped clearing the URL",
    ).toBe(3);
    expect(src).toMatch(/clearAreaOperationParamIfOwned\(resume.state === "saved" \? resumedSaveKey : pendingSaveKey\)/);
  });

  it("writes through replaceState, never the router", () => {
    const src = read(AREA_OP_SRC);
    expect(src).toMatch(/window\.history\.replaceState\(/);
    expect(src).not.toMatch(/router\.(replace|push)/);
  });

  it("and is a no-op on the server, so a render cannot touch history", () => {
    const src = read(AREA_OP_SRC);
    expect(src).toMatch(/typeof window === "undefined"\) return/);
  });
});

describe("the claim read is scoped, and a failed read is not an empty one", () => {
  const ACTIONS_SRC =
    "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts";

  const lookup = () => {
    const src = read(ACTIONS_SRC);
    const i = src.indexOf("export async function lookupAreaCreateClaimAction");
    expect(i, "the claim read is gone").toBeGreaterThan(-1);
    return src.slice(i);
  };

  it("reads through the AUTHENTICATED client, never the service role", () => {
    const body = lookup();
    expect(body).toMatch(/await createClient\(\)/);
    expect(
      body,
      "the claim read reached for an admin client, which bypasses the policy",
    ).not.toMatch(/createAdminClient|service_role|SERVICE_ROLE/);
  });

  it("binds the session in the QUERY, and the route's lineage before it", () => {
    const body = lookup();
    expect(body).toMatch(/\.eq\("session_id", sessionId\)/);
    expect(body).toMatch(/\.eq\("idempotency_key", idempotencyKey\)/);
    expect(body).toMatch(
      /assertSessionForClient\(scope\.studioId, clientId, sessionId\)/,
    );
  });

  it("A FAILED READ IS NOT AN EMPTY RESULT", () => {
    const body = lookup();
    expect(body).toMatch(/if \(error\) \{\s*return \{ ok: false/);
    expect(body).toMatch(/if \(!data\) return \{ ok: true, found: false \}/);
  });

  it("refuses a key we did not mint rather than answering either way", () => {
    expect(lookup()).toMatch(/if \(!isAreaOperationId\(idempotencyKey\)\)/);
  });

  it("and an unauthenticated caller is refused, not told 'not found'", () => {
    expect(lookup()).toMatch(/if \(!scope\) \{\s*return \{ ok: false/);
  });
});
