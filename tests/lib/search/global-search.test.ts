import { describe, expect, it } from "vitest";
import {
  capResults,
  containsPattern,
  escapeIlike,
  orFilterValue,
  orIlike,
  sanitizeQuery,
  groupResults,
  statusForQuery,
  NAV_RESULT_CAP,
  SEARCH_RESULT_CAP,
  SEARCH_TOTAL_CAP,
  type SearchResult,
} from "@/lib/search/global-search";
function result(type: SearchResult["type"], n: number): SearchResult {
  return { id: `${type}:${n}`, type, title: `t${n}`, href: "/x" };
}
describe("pure helpers", () => {
  it("escapeIlike makes %, _, and backslash literal", () => {
    expect(escapeIlike("50%_a\\b")).toBe("50\\%\\_a\\\\b");
  });
  it("containsPattern is the query literally: punctuation is never a wildcard (HON-58)", () => {
    expect(containsPattern("Smith, Jane")).toBe("%Smith, Jane%");
    expect(containsPattern('a(b)"c')).toBe('%a(b)"c%');
    expect(containsPattern("50%_a\\b")).toBe("%50\\%\\_a\\\\b%");
  });
  it("orIlike double-quotes every .or() value, PostgREST's escaping (HON-58)", () => {
    expect(orIlike(["name", "email"], "%Smith, Jane%")).toBe('name.ilike."%Smith, Jane%",email.ilike."%Smith, Jane%"');
    expect(orFilterValue('a"b\\c')).toBe('"a\\"b\\\\c"');
    expect(orFilterValue("(x).y:z")).toBe('"(x).y:z"');
  });
  it("sanitizeQuery trims and caps length", () => {
    expect(sanitizeQuery("  chin  ")).toBe("chin");
    expect(sanitizeQuery("x".repeat(200)).length).toBe(80);
  });
  it("groupResults preserves category order, drops empty groups, caps the total", () => {
    const flat = [
      result("page", 1),
      result("client", 1),
      result("memory", 1),
      result("client", 2),
    ];
    const groups = groupResults(flat);
    expect(groups.map((g) => g.label)).toEqual([
      "Clients",
      "Treatment Memory",
      "Settings & Pages",
    ]);
    const many = Array.from({ length: 30 }, (_, i) => result("client", i));
    const total = groupResults(many).reduce((n, g) => n + g.results.length, 0);
    expect(total).toBe(SEARCH_TOTAL_CAP);
  });
});
describe("result caps", () => {
  it("data results keep the V1 budget regardless of how many nav rows match", () => {
    const flat = [
      ...Array.from({ length: 30 }, (_, i) => result("client", i)),
      ...Array.from({ length: 30 }, (_, i) => result("page", i)),
    ];
    const capped = capResults(flat);
    expect(capped.filter((r) => r.type === "client")).toHaveLength(
      SEARCH_TOTAL_CAP,
    );
    expect(capped.filter((r) => r.type === "page")).toHaveLength(
      NAV_RESULT_CAP,
    );
    expect(capped).toHaveLength(SEARCH_RESULT_CAP);
  });
  it("a settings answer survives a data-rich query (the V1 starvation bug)", () => {
    const flat = [
      ...Array.from({ length: 20 }, (_, i) => result("client", i)),
      result("page", 1),
    ];
    const capped = capResults(flat);
    expect(capped.some((r) => r.type === "page")).toBe(true);
  });
  it("data results are never displaced by navigation results", () => {
    const flat = [
      ...Array.from({ length: 4 }, (_, i) => result("page", i)),
      ...Array.from({ length: 12 }, (_, i) => result("client", i)),
    ];
    const capped = capResults(flat);
    expect(capped.filter((r) => r.type === "client")).toHaveLength(12);
  });
  it("is deterministic and idempotent", () => {
    const flat = [
      ...Array.from({ length: 20 }, (_, i) => result("client", i)),
      ...Array.from({ length: 20 }, (_, i) => result("page", i)),
    ];
    const once = capResults(flat);
    expect(capResults(flat)).toEqual(once);
    expect(capResults(once)).toEqual(once);
    expect(once.filter((r) => r.type === "page").map((r) => r.id)).toEqual(
      Array.from({ length: NAV_RESULT_CAP }, (_, i) => `page:${i}`),
    );
  });
});
describe("pure helpers (continued)", () => {
  it("statusForQuery maps status keywords and rejects noise", () => {
    expect(statusForQuery("no sh")).toBe("no_show");
    expect(statusForQuery("comp")).toBe("completed");
    expect(statusForQuery("cancel")).toBe("cancelled");
    expect(statusForQuery("x")).toBeNull();
    expect(statusForQuery("zzz")).toBeNull();
  });
});
