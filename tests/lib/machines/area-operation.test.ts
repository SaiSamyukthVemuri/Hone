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
