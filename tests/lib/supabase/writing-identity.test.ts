import { readFileSync } from "node:fs";
import nodePath from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

const { IdentityRefusalError } = await import(
  "@/lib/supabase/identity-refusal"
);

const getCurrentPractitionerWithStudio = vi.fn();

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: () =>
    getCurrentPractitionerWithStudio() as unknown,
}));

const {
  resolveWritingIdentity,
  IDENTITY_REFUSED_NO_MEMBERSHIP,
  IDENTITY_REFUSED_CHOOSE_STUDIO,
  IDENTITY_NOT_SIGNED_IN,
} = await import("@/lib/supabase/writing-identity");

const {
  outcomeFromRecordResult,
  afterOutcome,
  afterDraftChanged,
  initialSaveState,
} = await import("@/lib/machines/save-attempt");

beforeEach(() => {
  getCurrentPractitionerWithStudio.mockReset();
});

const IDENTITY = {
  practitioner: { id: "prac-1", active: true },
  studio: { id: "studio-1" },
};

describe("a controlled identity refusal is REJECTED, not unknown", () => {
  it("a removed membership", () => {
    getCurrentPractitionerWithStudio.mockImplementation(() => {
      throw new IdentityRefusalError(
        "no-active-practitioner",
        "No active practitioner found for the signed-in user.",
      );
    });
    return expect(resolveWritingIdentity()).resolves.toEqual({
      ok: false,
      code: "rejected",
      error: IDENTITY_REFUSED_NO_MEMBERSHIP,
    });
  });

  it("an invalid studio selection, with its OWN wording", () => {
    getCurrentPractitionerWithStudio.mockImplementation(() => {
      throw new IdentityRefusalError(
        "studio-choice-required",
        "Multiple active studio memberships (2) with no valid studio selection; choose a studio first.",
      );
    });
    return expect(resolveWritingIdentity()).resolves.toEqual({
      ok: false,
      code: "rejected",
      error: IDENTITY_REFUSED_CHOOSE_STUDIO,
    });
  });

  it("and BOTH messages say nothing was saved, which is the whole point", () => {
    for (const m of [
      IDENTITY_REFUSED_NO_MEMBERSHIP,
      IDENTITY_REFUSED_CHOOSE_STUDIO,
    ]) {
      expect(m, `"${m}" does not say nothing was saved`).toMatch(
        /[Nn]othing was saved/,
      );
    }
  });

  it("a FALSY identity is unauthenticated, not a crash", () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(null);
    return expect(resolveWritingIdentity()).resolves.toEqual({
      ok: false,
      code: "unauthenticated",
      error: IDENTITY_NOT_SIGNED_IN,
    });
  });

  it("and unauthenticated is NOT folded into rejected", () => {
    expect(IDENTITY_NOT_SIGNED_IN).not.toBe(IDENTITY_REFUSED_NO_MEMBERSHIP);
  });

  it("passes identity through untouched when it resolves", () => {
    getCurrentPractitionerWithStudio.mockResolvedValue(IDENTITY);
    return expect(resolveWritingIdentity()).resolves.toEqual({
      ok: true,
      value: IDENTITY,
    });
  });
});

describe("and everything else is re-thrown UNCHANGED", () => {
  it("a Next redirect signal still propagates", async () => {
    const signal = Object.assign(new Error("NEXT_REDIRECT"), {
      digest: "NEXT_REDIRECT;replace;/login;307;",
    });
    getCurrentPractitionerWithStudio.mockImplementation(() => {
      throw signal;
    });
    await expect(resolveWritingIdentity()).rejects.toBe(signal);
  });

  it("a notFound signal still propagates", async () => {
    const signal = Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), {
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    getCurrentPractitionerWithStudio.mockImplementation(() => {
      throw signal;
    });
    await expect(resolveWritingIdentity()).rejects.toBe(signal);
  });

  it("A GENUINE UNKNOWN still propagates, so the caller still holds the retry", async () => {
    const fault = new Error("connection terminated unexpectedly");
    getCurrentPractitionerWithStudio.mockImplementation(() => {
      throw fault;
    });
    await expect(resolveWritingIdentity()).rejects.toBe(fault);
  });

  it("and a LOOK-ALIKE is not honoured, because classification is by TYPE", async () => {
    const lookAlike = Object.assign(
      new Error("No active practitioner found for the signed-in user."),
      { kind: "no-active-practitioner" },
    );
    getCurrentPractitionerWithStudio.mockImplementation(() => {
      throw lookAlike;
    });
    await expect(resolveWritingIdentity()).rejects.toBe(lookAlike);
  });
});

describe("what the REVISION entry then does with it", () => {

  const settled = initialSaveState();
  const lost = afterOutcome(settled, "key-1", { kind: "unknown" });

  it("FROM A SETTLED STATE a rejected result is definitive and unfreezes", () => {
    const outcome = outcomeFromRecordResult(
      { ok: false, code: "rejected", error: IDENTITY_REFUSED_NO_MEMBERSHIP },
      1,
    );
    expect(outcome).toEqual({
      kind: "refused",
      error: IDENTITY_REFUSED_NO_MEMBERSHIP,
    });
    const next = afterOutcome(settled, "key-1", outcome);
    expect(
      next.unresolved,
      "a definitive refusal froze a draft that had nothing outstanding",
    ).toBe(false);
    expect(next.message).toBe(IDENTITY_REFUSED_NO_MEMBERSHIP);
    expect(next.key).toBe("key-1");
    expect(afterDraftChanged(next).key, "an edit could not drop a settled key").toBeNull();
  });

  it("FROM AN UNRESOLVED STATE the same result may NOT unfreeze", () => {
    expect(lost.unresolved).toBe(true);
    const next = afterOutcome(lost, "key-1", {
      kind: "refused",
      error: IDENTITY_REFUSED_NO_MEMBERSHIP,
    });
    expect(
      next.unresolved,
      "a refusal answered a question it cannot answer, so an edit can now drop the key",
    ).toBe(true);
    expect(next.key).toBe("key-1");
    expect(afterDraftChanged(next).key).toBe("key-1");
    expect(next.message).toBe(IDENTITY_REFUSED_NO_MEMBERSHIP);
  });

  it("CONTROL: an UNKNOWN result still freezes, and still holds the key", () => {
    const outcome = outcomeFromRecordResult({ ok: false, code: "unknown" }, 1);
    expect(outcome).toEqual({ kind: "unknown" });
    const next = afterOutcome(lost, "key-1", outcome);
    expect(next.unresolved).toBe(true);
    expect(next.key).toBe("key-1");
    expect(
      afterDraftChanged(next).key,
      "an unresolved attempt's key was dropped by an edit",
    ).toBe("key-1");
  });
});

describe("and BOTH sites resolve identity through the one helper", () => {
  const read = (rel: string) =>
    readFileSync(nodePath.resolve(__dirname, "../../..", rel), "utf8")
      // LINE comments before BLOCK comments: both files discuss the defect by
      // name at length, and a guard reading raw text is tripped by the prose.
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");

  const SITES = [
    "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts",
    "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
  ];

  it("each imports and calls resolveWritingIdentity", () => {
    for (const rel of SITES) {
      const code = read(rel);
      expect(code, `${rel} does not import the helper`).toMatch(
        /resolveWritingIdentity.*from "@\/lib\/supabase\/writing-identity"/s,
      );
      expect(code, `${rel} does not call the helper`).toMatch(
        /await resolveWritingIdentity\(\)/,
      );
    }
  });

  it("the INITIAL write reports unresolved: false on that path", () => {
    expect(read(SITES[0]!)).toMatch(
      /if \(!who\.ok\) \{\s*return \{ ok: false, error: who\.error, unresolved: false \};/,
    );
  });

  it("the REVISION write FORWARDS the helper's own code", () => {
    expect(read(SITES[1]!)).toMatch(
      /if \(!who\.ok\) \{\s*return \{ ok: false, code: who\.code, error: who\.error \};/,
    );
  });

  it("ANTI-VACUITY: the stripped sources are still the actions", () => {
    for (const rel of SITES) {
      const code = read(rel);
      expect(code.length, `${rel} stripped to nothing`).toBeGreaterThan(10_000);
      expect(code).toMatch(/export async function/);
    }
  });
});

describe("and the THROW SITE still raises the typed refusal", () => {
  const stripped = readFileSync(
    nodePath.resolve(__dirname, "../../..", "lib/supabase/queries.ts"),
    "utf8",
  )
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

  it("a removed membership throws IdentityRefusalError", () => {
    expect(stripped).toMatch(
      /throw new IdentityRefusalError\(\s*"no-active-practitioner",/,
    );
  });

  it("an invalid studio selection throws IdentityRefusalError", () => {
    expect(stripped).toMatch(
      /throw new IdentityRefusalError\(\s*"studio-choice-required",/,
    );
  });

  it("and NEITHER sentence is raised as a plain Error any more", () => {
    expect(
      stripped,
      "the no-membership refusal is an untyped Error again, so it cannot be classified",
    ).not.toMatch(/throw new Error\(\s*"No active practitioner/);
    expect(
      stripped,
      "the studio-choice refusal is an untyped Error again",
    ).not.toMatch(/throw new Error\(\s*[`"]Multiple active studio memberships/);
  });

  it("ANTI-VACUITY: the stripped source is still queries.ts", () => {
    expect(stripped).toMatch(
      /export async function getCurrentPractitionerWithStudio/,
    );
    expect(stripped.length).toBeGreaterThan(10_000);
  });
});
