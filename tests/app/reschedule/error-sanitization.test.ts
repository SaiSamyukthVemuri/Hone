import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ACTIONS_PATH = path.resolve(
  __dirname,
  "../../../app/reschedule/[token]/actions.ts",
);
const ACTIONS_SOURCE = readFileSync(ACTIONS_PATH, "utf8");

function countMatches(haystack: string, needle: RegExp): number {
  const m = haystack.match(needle);
  return m ? m.length : 0;
}

describe("reschedule actions do not return raw DB / RPC error text", () => {
  it("never `return { ok: false, error: <ident>.message ... }` (no plain access)", () => {
    const hits = countMatches(
      ACTIONS_SOURCE,
      /return\s*\{\s*ok:\s*false,\s*error:\s*[A-Za-z_$][A-Za-z0-9_$]*\.message/g,
    );
    expect(hits).toBe(0);
  });

  it("never `return { ok: false, error: <ident>?.message ... }` (no optional chain)", () => {
    const hits = countMatches(
      ACTIONS_SOURCE,
      /return\s*\{\s*ok:\s*false,\s*error:\s*[A-Za-z_$][A-Za-z0-9_$]*\?\.message/g,
    );
    expect(hits).toBe(0);
  });

  it("never `return { ok: false, error: lookupErr(?)?.message }`", () => {
    const hits = countMatches(
      ACTIONS_SOURCE,
      /return\s*\{\s*ok:\s*false,\s*error:\s*lookupErr\??\.message/g,
    );
    expect(hits).toBe(0);
  });

  it("never `return { ok: false, error: rpcErr(?)?.message }`", () => {
    const hits = countMatches(
      ACTIONS_SOURCE,
      /return\s*\{\s*ok:\s*false,\s*error:\s*rpcErr\??\.message/g,
    );
    expect(hits).toBe(0);
  });

  it("never `return { ok: false, error: fetchErr(?)?.message }`", () => {
    const hits = countMatches(
      ACTIONS_SOURCE,
      /return\s*\{\s*ok:\s*false,\s*error:\s*fetchErr\??\.message/g,
    );
    expect(hits).toBe(0);
  });

  it("references the generic public copy at least once", () => {
    expect(ACTIONS_SOURCE).toMatch(/PUBLIC_RESCHEDULE_GENERIC_ERROR/);
  });

  it("uses logInternal to record structured server-side errors", () => {
    expect(ACTIONS_SOURCE).toMatch(/logInternal\(/);
  });
});
